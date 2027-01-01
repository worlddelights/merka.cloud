# Merka.cloud platform

## Overview

Merka.cloud is a local-first multi-device Agent solution for managing personal and family devices. It is designed to simplify access to personal information and files no matter what device they are on, while also allowing interoperability with other merka clouds if approved.

## Technical Architecture

The core platform combines Tailnet and Bun, and supports extensions.

Use Bun for dependency management and workspace commands across the monorepo.
Keep the root `bun.lock` in sync with dependency changes. The Tauri desktop UI
is also part of the Bun workspace; Bun remains the runtime for local services
and the existing test suite.


The current runtime has three service processes: `agent-core`, `inference-service`, and `memory-service`. The approved media-search target adds a dedicated fourth child, `embedding-service`, for multimodal vector generation. Its serving runtime and packaging are still to be validated; do not assume EmbeddingGemma 2 is compatible with the existing `node-llama-cpp`/GGUF path or that a native model worker will not add another process.

### Desktop Configurator & Orchestrator (`apps/desktop`)

The Tauri 2 desktop app is the local configurator and lifecycle manager for Merka's Bun services. Use these names for its two modes:

- **Bootstrap mode:** The bundled setup and recovery UI detects the active OS user's local installation, prompts before installation or repair, and downloads and verifies Merka services and dependencies from the Internet. It remains available when the services are missing, unavailable, or incompatible.
- **Workspace mode:** The app displays UI flows served by `agent-core` and calls Merka services for cloud operations. The shell may bundle or cache resources, but the service delivers the evolving workspace. Credentials are kept by the Merka service, not the UI.

Transitions and recovery must be explicit: validate the active user's local files and service state, prompt for changes, and handle both a service that needs upgrading and a service that requires a newer desktop app. Do not equate an unreachable service with a missing installation. Closing Desktop must not stop running services; other authorized cloud devices may continue to use them. Keep service shutdown separate from closing the desktop window. Machine-wide system-service elevation is scheduled post-MVP, not part of MVP setup. Extension management is a future capability.

The desktop app is a control plane, not a replacement for `agent-core`, `inference-service`, `memory-service`, or the planned `embedding-service`. Keep service work in those processes and use a narrow, authenticated local IPC contract for lifecycle operations. Do not grant the UI general shell, filesystem, or machine-administrator access; run services with least privilege in the OS profile whose access they represent. An enrolled node or Tailnet identity does not grant a local profile access to another profile's credentials or data.

### Service Endpoint Tests

Use Bun's built-in test runner (`bun test`). Every implemented service HTTP or IPC endpoint must have endpoint-level tests that send requests/messages through the real local transport using ephemeral ports or temporary IPC endpoints and isolated fixtures. Handler unit tests alone are not sufficient. Keep required tests offline and deterministic; see [service endpoint test harnesses](docs/architecture/service-test-harnesses.md).

The native Tauri startup flow checks the active user's fixed Merka service home. If `agent-core` is missing, it prompts before downloading the matching GitHub release, verifies the published SHA-256 digest, and installs the binary. It starts `agent-core` when needed, checks readiness, authenticates over per-user IPC, and exchanges a one-use token for a Workspace session. Closing Desktop does not stop the service. Existing installations are not yet checked for upgrades, and signed update metadata, background updates, service compatibility negotiation, and extension management are not implemented. Design those operations with explicit authorization, integrity verification, clear per-profile scope, and recoverable updates before enabling them.

### Local Process Breakdown

1. **Main Agent & Network Daemon (`agent-core`)**
* **Role:** Orchestrates cluster state, tool execution, networking, and UI.
* **Executes:**
* SvelteKit C2 Dashboard served via `Bun.serve()`.
* Peer-to-Peer Yjs CRDT Sync engine over Tailscale WebSockets.
* Network identity and reachability (`tailscale whois`); cloud-local member and data authorization is enforced separately by Merka policy.
* Tool dispatcher & Scatter-Gather search aggregator.
* **Lifecycle:** MVP uses an app-managed per-user process; it runs while Merka Desktop remains active in the tray/menu bar and stops on explicit app quit or OS-user logoff. Machine-wide system-service elevation is post-MVP.

2. **Inference Engine Sub-Process (`inference-service`)**
* **Role:** Dedicated local LLM execution.
* **Executes:** `node-llama-cpp` wrapper listening on local port `13339` or a future OS IPC endpoint using an OpenAI-compatible endpoint.
* **Why Separate?** Isolates native C++ memory allocation and GPU/CPU thread pools from the main JS event loop. If inference crashes or OOMs, `agent-core` detects the process exit and may restart it. External inference is disabled by default (monthly cap $0); it requires Desktop Settings configuration, an API key, explicit automatic-fallback opt-in, and request and monthly usage limits. Only confirmed local unavailability before any response is emitted may trigger one fallback; interrupted or partially streamed requests are never silently replayed externally.

3. **Background Indexer & Memory Process (`memory-service`)**
* **Role:** Local file crawling, extraction orchestration, durable index/search storage, and database backups.
* **Executes:** Disk walking, metadata extraction, text chunking, and local `bun:sqlite` storage using FTS5 and `sqlite-vec`. It delegates vector generation to the planned `embedding-service`.
* **Why Separate?** Prevents heavy disk I/O and query work from causing micro-stutters in the SvelteKit dashboard or delaying network packet processing in `agent-core`.

4. **Multimodal Embedding Process (`embedding-service`, planned)**
* **Role:** Isolated execution of an embedding model for supported text, image, audio, and video inputs.
* **Executes:** Evaluates Google EmbeddingGemma 2 as a candidate and returns vectors to `memory-service`. Document parsing, OCR, image descriptions, and speech-to-text remain distinct extraction capabilities.
* **Why Separate?** Isolates model weights and runtime dependencies from filesystem crawling and generative inference. Its runtime, packaging, and any native worker process must be validated.

### Architectural Layers Summary

| Layer | Tech Stack | Execution Model (Local Node) | Mesh Scope (Tailscale) |
| --- | --- | --- | --- |
| **Networking & Identity** | Tailscale + Native Bun WS | Embedded in `agent-core` | Direct P2P encrypted mesh between all nodes; zero-trust identity via `tailscale whois`. |
| **State Synchronization** | Yjs CRDT over Bun WebSockets | Embedded in `agent-core` | Masterless distributed state map; mathematically merges config, active tasks, and event logs across all nodes. |
| **User Interface (C2)** | SvelteKit (Svelte 5) | Embedded in `agent-core` (`Bun.serve()`) | Fixed node port `13338`; access only through the configured, authorized local or Merka cloud interface. |
| **Local Inference** | `node-llama-cpp` (CUDA / Metal) | **Isolated Bun process** (`localhost` IPC) | Hardware-accelerated local LLM inference; explicitly configured external fallback is managed and limited by `agent-core`. |
| **Multimodal Embeddings** | EmbeddingGemma 2 candidate; runtime to validate | **Dedicated `embedding-service` child** (planned) | Generates node-local vectors; `memory-service` persists and queries them. |
| **Short-Term Memory** | Yjs CRDT Scratchpad | In-memory within `agent-core` | Replicated across all mesh nodes in real time. |
| **Long-Term Vector Memory** | `bun:sqlite` + `sqlite-vec` | Owned by `memory-service`, queried by `agent-core` over per-user IPC | **CQRS Pattern:** Events synced via CRDT; vectors materialized locally into SQLite. Queries use Scatter-Gather. |
| **Filesystem Indexing** | Local crawler + `sqlite-vec` | **`memory-service` child process, reached over per-user IPC** | Default indexing runs in the active user's context; cross-device search is executed via WebSocket Scatter-Gather RPC. |

### Process Topology

The target topology is one per-user `agent-core`, with the inference and memory subprocesses isolated from the desktop UI. The approved media-search target adds `embedding-service` as a fourth service process after desktop cloud creation is complete. The current Tauri startup path starts `agent-core`; closing Desktop must not stop it. Machine-wide system-service elevation is scheduled post-MVP.

`agent-core` uses fixed node port `13338`, and `inference-service` uses fixed node port `13339`. `memory-service` is a child process communicating with `agent-core` over per-user IPC, not a fixed TCP port. Keep these ports stable for mesh discovery; when another OS-user session already owns the Merka port, Desktop warns and does not silently choose another port or start a competing agent. Dynamic per-user port discovery is deferred.

## Security Architecture
