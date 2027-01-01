mod agent_install;
mod agent_runtime;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(agent_install::InstallState::default())
        .manage(agent_runtime::AgentRuntimeState::default())
        .invoke_handler(tauri::generate_handler![
            agent_install::agent_core_is_installed,
            agent_install::latest_agent_core_release,
            agent_install::install_agent_core,
            agent_runtime::start_agent_core,
            agent_runtime::workspace_bootstrap_token,
            agent_runtime::exit_application,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Merka Desktop application");
}
