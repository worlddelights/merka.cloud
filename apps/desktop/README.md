# Merka Desktop

The Tauri 2 desktop configurator has two modes:

- **Bootstrap mode** uses bundled setup UI to check the active OS user's local agent installation and, with confirmation, download and integrity-check `agent-core` when it is missing.
- **Workspace mode** authenticates with the local `agent-core` and exchanges a one-use token for its service-delivered UI. Cloud operations and credentials belong to Merka services, not the desktop renderer.

The native startup flow installs `agent-core` on first use, starts or reconnects to it, verifies it over per-user IPC, and exchanges a one-use token for a Workspace session. An unreachable or unauthenticated local service is reported as a startup problem, not treated as a missing installation. Closing Desktop does not stop the service. Existing installations are not yet checked for upgrades; service-version compatibility, signed update metadata, and extension management are not implemented. The shell does not replace `agent-core` or provide the UI with general shell or filesystem access. See the [desktop-first setup design](../../docs/architecture/desktop-first-setup.md) for the shared-computer security and onboarding model.

In the native Tauri app, `src/main.ts` first checks for
`%USERPROFILE%\merka\services\bin\agent-core.exe` on Windows or
`~/merka/services/bin/agent-core` on macOS. If it is absent, a startup gate
asks before downloading the latest matching GitHub Release asset into that
fixed location. Releases are discovered from the official
`worlddelights/merka.cloud` GitHub repository. The installer shows download
and install progress, checks GitHub's published SHA-256 digest, and records the
installed version under `services/installed.json`. Declining exits the app. If
the binary already exists, startup does not check for a newer release. On
Workspace startup, Desktop launches the installed binary if needed, waits for
HTTP readiness, authenticates through the saved IPC key, and submits the
one-use bootstrap token to `http://127.0.0.1:13338/api/session/exchange`.
First-time installation is supported on Windows x64/ARM64 and Apple Silicon
macOS (not Intel macOS). Service output is written to
`~/merka/services/logs/agent-core.log` on macOS.

The browser-based Bootstrap preview skips native installation detection and
starts directly at the Dashboard. Its Dashboard and Getting Started screens
remain previews; service status is unknown, and cloud creation and joining are
unavailable. Native Workspace mode is served by `agent-core` after the
authenticated session exchange; the browser preview does not exercise that
flow.

For the approved cross-platform visual and accessibility direction, see the [style guide](../../docs/design/style-guide.md).
The [initial screens specification](../../docs/desktop/initial-screens.md) describes the MVP flow. Future model recommendations and local inference are service responsibilities, described in [local model management](../../docs/architecture/local-model-management.md); they are not implemented in the desktop preview.

The implemented first cloud-creation flow is **Start New** in the
service-delivered Workspace on Windows x64/ARM64 and Apple Silicon macOS;
**Join Existing** is deferred. Local genesis completes offline, and directory
publication is not part of this flow. See the
[desktop-first setup and cloud-creation design](../../docs/architecture/desktop-first-setup.md).

For VS Code debugging instructions for Desktop and the other project
components, see [Debugging Merka.cloud](../../docs/Debugging.md).

## Development

From the repository root:

```sh
bun install
bun run dev:desktop
```

Building a native app bundle requires Bun, Rust, and the platform-specific prerequisites in the [Tauri guide](https://v2.tauri.app/start/prerequisites/):

```sh
bun run build:desktop
```

The desktop bundle icons are generated from `app-icon.svg` using
`bun run --filter @merka/desktop tauri icon app-icon.svg`.

## CI release packages

The [package and release workflow](../../.github/workflows/release.yml) builds
Windows x64/ARM64 and Apple Silicon macOS Tauri installers, plus standalone
`agent-core`, `inference-service`, and `memory-service` executables for Windows
x64/ARM64 and macOS ARM64. A push to `main` creates a SemVer prerelease; a
matching `vX.Y.Z` tag creates a stable release. Keep all four component
versions in the current release set aligned as described in
[ADR 0002](../../docs/decisions/0002-release-artifacts.md). The planned
`embedding-service` is not yet a release artifact.

These are unsigned local-testing packages. The first-install gate is
interactive and checks the agent asset against GitHub's HTTPS release API
digest; this digest is not a publisher signature. Background updates and
unattended installation remain disabled until signed release metadata and a
verifier exist. `agent-core` does not yet supervise or update the other
services. Do not treat checksums or build attestations as authorization to
auto-update packages.

### Cross-platform validation

Apple Silicon macOS builds and the local agent integration path have been
checked on the current development host. The interactive Tauri first-run flow
has not yet been manually exercised here. Clean-install validation is still
required on each release target: Windows x64/ARM64 and Apple Silicon macOS.
From a fresh checkout, run:

```sh
bun install --frozen-lockfile
bun run --filter @merka/desktop tauri --version
bun run --filter @merka/desktop build:ui
bun run dev:desktop
```

Confirm the Tauri CLI is available, the UI build completes, and the native
first-start and Workspace flows work on that OS. The browser-based Bootstrap
preview does not exercise native installation, IPC authentication, or session
exchange. If Bun blocks a required dependency lifecycle script, trust only
the specific dependency that requires it and repeat the clean-install checks.
