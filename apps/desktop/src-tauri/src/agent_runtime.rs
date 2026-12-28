use crate::agent_install;
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, State};

const SERVICE_URL: &str = "http://127.0.0.1:13338";
const IPC_ATTEMPTS: usize = 20;
const MAX_IPC_RESPONSE_BYTES: u64 = 4096;

#[derive(Default)]
pub struct AgentRuntimeState {
    child: Mutex<Option<Child>>,
    starting: AtomicBool,
    bootstrap_token: Mutex<Option<String>>,
}

struct StartGuard<'a>(&'a AtomicBool);

impl Drop for StartGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn start_agent_core(
    app: AppHandle,
    state: State<'_, AgentRuntimeState>,
) -> Result<(), String> {
    if state
        .starting
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("agent-core startup is already in progress.".into());
    }
    let _guard = StartGuard(&state.starting);
    *state
        .bootstrap_token
        .lock()
        .map_err(|_| "The Workspace bootstrap token state is unavailable.".to_owned())? = None;

    if !agent_install::agent_core_is_installed(app.clone())? {
        return Err("agent-core is not installed for this user.".into());
    }
    let merka_home = agent_install::merka_home_for_app(&app)?;
    if !service_is_ready().await {
        if local_service_port_is_in_use() {
            return Err(unverified_service_error());
        }
        discard_exited_child(&state.child)?;
        if child_has_exited(&state.child)? {
            let services_directory = merka_home.join("services");
            let log_directory = services_directory.join("logs");
            fs::create_dir_all(&log_directory)
                .map_err(|error| format!("Could not create the agent log folder: {error}"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&log_directory, fs::Permissions::from_mode(0o700))
                    .map_err(|error| format!("Could not secure the agent log folder: {error}"))?;
            }
            let log_path = log_directory.join("agent-core.log");
            let log = open_private_log(&log_path)?;
            let stderr = log
                .try_clone()
                .map_err(|error| format!("Could not open the agent log: {error}"))?;

            let mut command = Command::new(agent_install::agent_core_path_for_app(&app)?);
            command
                .current_dir(&services_directory)
                .env("MERKA_HOME", &merka_home)
                .env("HOST", "127.0.0.1")
                .env("PORT", "13338")
                .stdin(Stdio::null())
                .stdout(Stdio::from(log))
                .stderr(Stdio::from(stderr));
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }

            let child = command
                .spawn()
                .map_err(|error| format!("Could not start agent-core: {error}"))?;
            *lock_child(&state.child)? = Some(child);
        }

        let mut ready = false;
        for _ in 0..60 {
            if service_is_ready().await {
                ready = true;
                break;
            }
            if child_has_exited(&state.child)? {
                if local_service_port_is_in_use() {
                    return Err(unverified_service_error());
                }
                return Err(
                    "agent-core stopped before becoming ready. Check its local log.".into(),
                );
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        if !ready {
            let _ = terminate_child(&state.child);
            return Err("agent-core did not become ready within 15 seconds.".into());
        }
    }

    let response = request_service_ipc(&app)
        .await
        .map_err(|error| format!("{} {error}", unverified_service_error()))?;
    let token = response
        .get("token")
        .and_then(Value::as_str)
        .filter(|token| is_valid_secret(token))
        .ok_or_else(|| {
            "A process is listening on Merka's local port, but it did not provide an authenticated Workspace bootstrap token.".to_owned()
        })?
        .to_owned();
    *state
        .bootstrap_token
        .lock()
        .map_err(|_| "The Workspace bootstrap token state is unavailable.".to_owned())? =
        Some(token);
    Ok(())
}

#[tauri::command]
pub fn workspace_bootstrap_token(state: State<'_, AgentRuntimeState>) -> Result<String, String> {
    state
        .bootstrap_token
        .lock()
        .map_err(|_| "The Workspace bootstrap token state is unavailable.".to_owned())?
        .take()
        .ok_or_else(|| "No unused Workspace bootstrap token is available.".to_owned())
}

#[tauri::command]
pub async fn exit_application(app: AppHandle) -> Result<(), String> {
    app.exit(0);
    Ok(())
}

async fn service_is_ready() -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(1))
        .build()
    else {
        return false;
    };
    client
        .get(format!("{SERVICE_URL}/health"))
        .send()
        .await
        .is_ok_and(|response| response.status().is_success())
}

async fn request_service_ipc(app: &AppHandle) -> Result<Value, String> {
    let services_directory = services_directory(app)?;
    let state_path = services_directory.join("state.json");
    let state_bytes = fs::read(&state_path)
        .map_err(|error| format!("Could not read Merka IPC configuration: {error}"))?;
    if state_bytes.len() > 65_536 {
        return Err("The Merka IPC configuration is too large.".into());
    }
    let state: Value = serde_json::from_slice(&state_bytes)
        .map_err(|error| format!("The Merka IPC configuration is invalid: {error}"))?;
    if state.get("format").and_then(Value::as_str) != Some("merka.services-state.v1") {
        return Err("The Merka IPC configuration has an unsupported format.".into());
    }
    let ipc = state
        .get("ipc")
        .ok_or_else(|| "The Merka IPC key has not been initialized.".to_owned())?;
    if ipc.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("The Merka IPC key version is unsupported.".into());
    }
    let key = ipc
        .get("key")
        .and_then(Value::as_str)
        .filter(|key| is_valid_secret(key))
        .ok_or_else(|| "The saved Merka IPC key is invalid.".to_owned())?;
    let endpoint_id = ipc
        .get("endpointId")
        .and_then(Value::as_str)
        .filter(|value| {
            value.len() == 36
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        })
        .ok_or_else(|| "The saved Merka IPC endpoint is invalid.".to_owned())?;
    let message = serde_json::to_vec(&json!({
        "type": "workspace.bootstrap",
        "version": 1,
        "key": key
    }))
    .map_err(|error| format!("Could not encode an IPC request: {error}"))?;
    let endpoint = ipc_endpoint_path(&services_directory, endpoint_id);
    let mut latest_error = "agent-core IPC endpoint is unavailable.".to_owned();
    for _ in 0..IPC_ATTEMPTS {
        match send_ipc_request(&endpoint, &message) {
            Ok(response) => {
                return serde_json::from_str(&response).map_err(|error| {
                    format!("agent-core returned an invalid IPC response: {error}")
                });
            }
            Err(error) => latest_error = format!("Could not connect to agent-core IPC: {error}"),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(latest_error)
}

fn services_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(agent_install::merka_home_for_app(app)?.join("services"))
}

fn is_valid_secret(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn local_service_port_is_in_use() -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], 13338));
    TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok()
}

fn unverified_service_error() -> String {
    "Merka's local port 13338 is in use, but the service could not be authenticated for this OS user. It may belong to another user or application.".to_owned()
}

fn ipc_endpoint_path(services_directory: &Path, endpoint_id: &str) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        PathBuf::from(format!(r"\\.\pipe\merka-agent-{endpoint_id}"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        services_directory.join(format!("merka-agent-{endpoint_id}.sock"))
    }
}

#[cfg(unix)]
fn send_ipc_request(endpoint: &Path, message: &[u8]) -> io::Result<String> {
    use std::os::unix::net::UnixStream;
    let mut stream = UnixStream::connect(endpoint)?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    stream.write_all(message)?;
    stream.write_all(b"\n")?;
    stream.flush()?;
    read_ipc_response(stream)
}

#[cfg(windows)]
fn send_ipc_request(endpoint: &Path, message: &[u8]) -> io::Result<String> {
    let mut stream = OpenOptions::new().read(true).write(true).open(endpoint)?;
    stream.write_all(message)?;
    stream.write_all(b"\n")?;
    stream.flush()?;
    read_ipc_response(stream)
}

fn read_ipc_response(stream: impl Read) -> io::Result<String> {
    let mut response = String::new();
    BufReader::new(stream)
        .take(MAX_IPC_RESPONSE_BYTES)
        .read_line(&mut response)?;
    if response.is_empty() || response.len() as u64 >= MAX_IPC_RESPONSE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "IPC response is empty or too large",
        ));
    }
    Ok(response.trim().to_owned())
}

fn open_private_log(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.create(true).append(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(path)
        .map_err(|error| format!("Could not open the agent log: {error}"))
}

fn lock_child(child: &Mutex<Option<Child>>) -> Result<MutexGuard<'_, Option<Child>>, String> {
    child
        .lock()
        .map_err(|_| "The agent process state is unavailable.".to_owned())
}

fn discard_exited_child(child: &Mutex<Option<Child>>) -> Result<(), String> {
    let mut child = lock_child(child)?;
    if let Some(process) = child.as_mut() {
        match process.try_wait() {
            Ok(Some(_)) => *child = None,
            Ok(None) => {}
            Err(error) => return Err(format!("Could not inspect agent-core process: {error}")),
        }
    }
    Ok(())
}

fn child_has_exited(child: &Mutex<Option<Child>>) -> Result<bool, String> {
    let mut child = lock_child(child)?;
    let Some(process) = child.as_mut() else {
        return Ok(true);
    };
    match process.try_wait() {
        Ok(Some(_)) => {
            *child = None;
            Ok(true)
        }
        Ok(None) => Ok(false),
        Err(error) => Err(format!("Could not inspect agent-core process: {error}")),
    }
}

fn terminate_child(child: &Mutex<Option<Child>>) -> Result<(), String> {
    let mut child = lock_child(child)?;
    let Some(mut process) = child.take() else {
        return Ok(());
    };
    if process
        .try_wait()
        .map_err(|error| format!("Could not inspect agent-core process: {error}"))?
        .is_none()
    {
        process
            .kill()
            .map_err(|error| format!("Could not stop agent-core: {error}"))?;
    }
    process
        .wait()
        .map_err(|error| format!("Could not wait for agent-core to stop: {error}"))?;
    Ok(())
}
