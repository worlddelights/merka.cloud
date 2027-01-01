# Debugging Merka.cloud in VS Code

This guide covers the current desktop app, Bun services, shared core module,
Cloudflare Worker portal, and Expo mobile scaffold. Open the repository root in
VS Code so the workspace scripts and `.vscode` launch settings resolve
correctly.

## Supported development platforms

| Component | macOS | Windows |
| --- | --- | --- |
| Tauri Desktop | Apple Silicon only | x64 and ARM64 |
| Bun services, shared core, and portal | Yes | Yes |
| Mobile app | iOS and Android | Android only; iOS builds require macOS/Xcode |

Use Bun and the stable Rust toolchain from the repository root. Tauri also
requires the platform prerequisites in the [official Tauri guide](https://v2.tauri.app/start/prerequisites/):

- **macOS:** Xcode Command Line Tools and Rust for `aarch64-apple-darwin`.
- **Windows:** Visual Studio C++ Build Tools, the WebView2 Runtime, and Rust
  with the MSVC toolchain for the target architecture.
- **Android mobile builds:** Android Studio/SDK and an Android emulator or
  device on either OS. iOS builds require Xcode and an iOS simulator/device.

Install the recommended VS Code extensions when prompted:

- **CodeLLDB** (`vadimcn.vscode-lldb`) runs the checked-in Tauri Rust launch
  configuration on macOS and Windows.
- **rust-analyzer** (`rust-lang.rust-analyzer`) provides Rust navigation and
  diagnostics; it is not a debugger.

On Windows, Tauri also documents the Visual Studio Windows debugger through
**C/C++** (`ms-vscode.cpptools`) as an alternative. It is not needed for the
checked-in CodeLLDB configuration. Bun's VS Code extension
(`oven.bun-vscode`) is optional; Bun currently describes its debugger
integration as experimental/buggy. Expo's **Expo Tools**
(`expo.vscode-expo-tools`) is optional; its VS Code debugger integration is
also experimental.

## Repository setup and tests

Run these from the repository root:

```sh
bun install --frozen-lockfile
bun test
```

`bun test` is the aggregate unit and endpoint test command. To focus on a
specific area:

```sh
bun test modules/agent-core/src/app.test.ts
bun test modules/agent-core/src/ipc-server.test.ts
bun test modules/core/src/index.test.ts
bun test apps/portal/src/registry.test.ts
cargo test --manifest-path=apps/desktop/src-tauri/Cargo.toml
```

## Desktop: Tauri, Rust, and WebView

The repository includes `.vscode/launch.json` with **Merka Desktop (Rust)**.
It uses CodeLLDB and Cargo to build and launch the native app.

1. Start the frontend dev server in a VS Code terminal:

   ```sh
   bun run --filter @merka/desktop dev:ui
   ```

2. Wait for Vite at `http://127.0.0.1:1420/`.
3. In **Run and Debug**, select **Merka Desktop (Rust)** and press **F5**.
4. Put Rust breakpoints under `apps/desktop/src-tauri/src/`. Useful entry
   points are `agent_install.rs` for release discovery/download/integrity
   checks, and `agent_runtime.rs` for starting the service and authenticating
   IPC.

This launch configuration runs Cargo directly, not the Tauri CLI, so start
Vite separately. Frontend edits hot-reload; restart the debug session after
Rust changes. For the normal Tauri CLI workflow without Rust breakpoints, run
`bun run dev:desktop` from the root instead.

Use the WebView inspector for frontend breakpoints, console output, and network
requests:

- **macOS:** right-click and choose **Inspect Element**, or press
  **Command-Option-I**.
- **Windows:** right-click and choose **Inspect Element**, or press
  **Ctrl-Shift-I**.

The native first-run path can download `agent-core` and create persistent data
in the active user's Merka home: `~/merka` on macOS or
`%USERPROFILE%\merka` on Windows. Cloud creation is persistent; use a
deliberate test cloud ID and a test OS account if you need an isolated profile.
Closing Desktop does not stop the service.

## Bun services

The current services are Bun processes. Their root development scripts are:

| Service | Start command | Default local endpoint | Current scope |
| --- | --- | --- | --- |
| `agent-core` | `bun run dev:agent-core` | `http://127.0.0.1:13338` | Workspace session, cloud state/genesis, and per-user IPC |
| `inference-service` | `bun run dev:inference` | `http://127.0.0.1:13339` | `/health` only; model loading and inference API are deferred |
| `memory-service` | `bun run dev:memory` | `http://127.0.0.1:3002` | Temporary `/health` listener only; indexing/search are deferred |

To debug TypeScript in a service, open a VS Code terminal at the repository
root and run Bun with its inspector. Bun prints a debugger URL; open the
printed `debug.bun.sh` URL in a browser and set breakpoints in the source.
`--inspect` uses Bun's WebKit Inspector protocol; the default inspector port is
6499. The optional `oven.bun-vscode` extension also provides **Bun: Debug
File** in VS Code, but Bun currently describes that integration as
experimental/buggy. For these services, use the inspector workflow below
because it supports the required environment variables and watch mode.

For a safe source-debug run of `agent-core`, use a temporary home and an
unused port so it does not touch the real cloud or collide with Desktop.

**macOS shell:**

```sh
export MERKA_HOME="$(mktemp -d)/merka-agent-debug"
export PORT=13383
bun --inspect --watch modules/agent-core/src/index.ts
```

**Windows PowerShell:**

```powershell
$env:MERKA_HOME = Join-Path $env:TEMP ("merka-agent-debug-" + [guid]::NewGuid())
$env:PORT = "13383"
bun --inspect --watch modules/agent-core/src/index.ts
```

To inspect the health endpoint:

```sh
curl --fail http://127.0.0.1:13383/health
```

In Windows PowerShell, use:

```powershell
Invoke-RestMethod http://127.0.0.1:13383/health
```

If port 13383 is occupied, choose another unused port and update the request
URL.

For `inference-service` or `memory-service`, run the corresponding source file
with the same `bun --inspect --watch` options, for example:

```sh
bun --inspect --watch modules/inference-service/src/index.ts
bun --inspect --watch modules/memory-service/src/index.ts
```

Those processes use their default ports unless `PORT` is set. Check the
service's startup output and `/health`; do not assume model execution or media
indexing is implemented. The desktop-installed `agent-core` is a standalone
binary, so Rust breakpoints do not step through its TypeScript source.

Useful `agent-core` breakpoints are in:

- `modules/agent-core/src/app.ts` — session exchange and Workspace HTTP routes.
- `modules/agent-core/src/cloud-store.ts` and `genesis.ts` — local cloud
  persistence and cryptographic genesis.
- `modules/agent-core/src/sessions.ts` and `ipc-server.ts` — session and
  authenticated bootstrap IPC.

Desktop writes service stdout/stderr to
`~/merka/services/logs/agent-core.log` on macOS and
`%USERPROFILE%\merka\services\logs\agent-core.log` on Windows. The
`services/state.json` file contains the IPC key; never print, paste, or share
its contents. `/health` is only a readiness probe and does not authenticate a
process; Desktop separately authenticates the per-user IPC endpoint.

## Shared core contracts

`modules/core` has no standalone server. Set breakpoints in its source while
running its tests or a service that imports it. Run
`bun test modules/core/src/index.test.ts` for the focused contract tests.

## Portal: Cloudflare Worker

For local portal endpoint debugging, apply the D1 migration locally from
`apps/portal/`:

```sh
bunx wrangler d1 migrations apply merka-portal --local
```

In VS Code, open **JavaScript Debug Terminal** from the Command Palette, then
run `bun run dev:portal` from the repository root. Wrangler serves the local
Worker at `http://127.0.0.1:8787` by default. Set breakpoints in
`apps/portal/src/index.ts` or `registry.ts`, then send requests to the local
Worker. Do not use Wrangler's `--remote` mode for routine debugging; it can
use real remote resources. The `registry.test.ts` suite tests signature
validation without a running Worker.

## Mobile: Expo / React Native

Start Expo from the repository root:

```sh
bun run dev:mobile
```

Use an installed Expo development build on an emulator/device; this app
includes the native `llama.rn` module and is not an Expo Go-only app. Android
development builds can run on macOS or Windows. iOS builds and the iOS
Simulator require macOS/Xcode. The package scripts are
`bun run --filter @merka/mobile android` and, on macOS only,
`bun run --filter @merka/mobile ios`.

With the app running, press **J** in the Expo terminal to open React Native
DevTools (Hermes JavaScript breakpoints, console, network, and component
inspection). The developer menu opens with **M** in the Expo terminal. Expo
Tools provides optional VS Code integration, but the current mobile app is a
scaffold: device enrollment, mesh/sync, model acquisition, and inference are
not implemented.

## Current limits

- The media-indexing design is not a completed feature. `memory-service`
  currently exposes only its temporary health endpoint; no crawler, database,
  search, or embedding flow is available to debug.
- `inference-service` currently exposes only health. Model loading and the
  OpenAI-compatible API are deferred.
- The planned `embedding-service` has no implementation or debug target yet.
- Required endpoint-level tests for future service endpoints are specified in
  [Service endpoint test harnesses](architecture/service-test-harnesses.md).

## References

- [Desktop-first setup and cloud creation](architecture/desktop-first-setup.md)
- [Media indexing and search](architecture/media-indexing-and-search.md)
- [Service endpoint test harnesses](architecture/service-test-harnesses.md)
- [Tauri VS Code debugging](https://v2.tauri.app/develop/debug/vscode/)
- [Bun debugging](https://bun.sh/docs/runtime/debugger)
- [Cloudflare Worker breakpoints](https://developers.cloudflare.com/workers/observability/dev-tools/breakpoints/)
- [Expo debugging tools](https://docs.expo.dev/debugging/tools/)
