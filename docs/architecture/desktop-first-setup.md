# Desktop-first setup and shared-computer model

- **Status:** Tauri 2 and the Bootstrap and Workspace mode names are selected for the desktop prototype in `apps/desktop`. The first functional desktop cloud-creation flow is **Start New on Windows x64/ARM64 and Apple Silicon macOS**; Join Existing and Linux support are deferred. Genesis key custody, signature format, local first-node authorization, synchronous create semantics, file layout, and per-user IPC/session bootstrap are specified below. Platform adapters still require implementation and validation. Machine-wide system-service elevation is scheduled for a post-MVP release.
- **Scope:** A cross-platform desktop client and first-run experience, including computers used by multiple people.

This proposal makes desktop a first-class setup path alongside mobile. It does not replace the local services, cloud identity, or explicit enrollment requirements in the current security design.

## 1. Fit with the current design

The product goal is clear: connect personal, family, and small-business devices; retain clear identity and access boundaries; and let agents find relevant information where it lives. The repository does not yet define the operational rules needed to deliver that goal on a shared computer.

- The root README describes mobile as an Expo scaffold and the desktop app as an initial Tauri 2 scaffold; neither app has its planned profile or service lifecycle behavior yet.
- `AGENTS.md` describes a Tailnet-centered node with `agent-core`, `inference-service`, and `memory-service`; the later media-search target adds a dedicated `embedding-service`. It does not say how these processes behave when several OS accounts use the same machine.
- `security.md` permits desktop-first cloud authority creation as well as the recommended mobile-first path. The authority key is generated locally and never sent to the public discovery directory; neither path requires portal login. The desktop MVP uses per-user key files; stronger platform key protection and authority handover/recovery remain future work.

The architecture below sets the initial process-lifetime and multi-user assumptions, but platform integration and recovery are still gaps for desktop-first onboarding. In particular, a Tailnet identity or node is not a safe substitute for the person currently signed in to Windows or macOS. Merka must authenticate and authorize local people independently of network reachability.

## 2. Desktop prototype and stack

**Prototype target:** `apps/desktop`, using Tauri 2 as a thin native shell and a TypeScript UI. The scaffold establishes Tauri 2 as the desktop prototype direction; it does not settle the broader identity, authorization, packaging, or update design. The existing `@merka/core` protocol types should be reused where the desktop UI needs shared contracts.

| Candidate | Strengths for Merka | Costs and risks |
| --- | --- | --- |
| **Tauri 2** | Small native shell; Rust host can expose narrowly scoped commands; supports Windows, macOS, and Linux; can package external sidecar processes. | Uses the system WebView (WebView2, WKWebView, or WebKitGTK), so rendering and available web APIs differ. Native packaging, signing, WebView prerequisites, and Bun/native inference sidecars need prototypes on all three OSes. |
| **Electron** | Bundled Chromium gives a more consistent renderer and a mature desktop ecosystem. Main/renderer process separation can support a strong privilege boundary when configured correctly. | Bundles Chromium and Node.js, increasing runtime and distribution footprint; privileged IPC still needs careful design and a small API surface. |

Tauri is the selected first experiment for the stated efficiency goal and keeps privileged operations in a small native host. Electron remains a fallback if WebView variation or required integrations outweigh the size and runtime costs. Validate the choice with a vertical slice rather than assumptions based on framework marketing.

The desktop shell is a local configurator and lifecycle manager, not a second implementation of `agent-core`. It is installed in the platform's normal application location, separately from the active OS user's Bun components in `~/merka/` (or `%USERPROFILE%\merka\` on Windows); see the [file layout](file-layout.md). On first setup, Bootstrap checks the fixed per-user agent path before showing the Dashboard. If absent, it prompts before downloading the latest matching Windows or macOS `agent-core` release asset; declining exits. The interactive bootstrap verifies the downloaded bytes against the SHA-256 digest returned by GitHub's release API and records the installed version. This is host-provided integrity metadata, not a publisher signature; unattended updates remain disabled until signed release metadata and a verifier are implemented. The shell manages its own and `agent-core`'s lifecycle; `agent-core` manages its subprocesses and will own background version reconciliation for approved services and extensions. Extension management is a future capability and needs its own trust and permission model. Keep orchestration, indexing, and inference in their existing processes. The UI must not receive general filesystem or shell access; native commands should be narrow, validated operations. Lifecycle operations need an authenticated local IPC contract (for example, per-OS-user named pipes or Unix-domain sockets with OS permissions). Loopback-only binding alone must not be treated as authentication for that contract. The initial package set and release contract are recorded in [ADR 0002](../decisions/0002-release-artifacts.md).

### Desktop modes and transitions

- **Bootstrap mode** is bundled with the Tauri app and can start without Merka services. Initial installation and repair are expected to use the Internet to download Merka services and dependencies separately from the app. When offline or a download fails, show the limitation and allow retry without claiming completion. Verify the origin and integrity of downloaded artifacts, prompt before changes, and preserve a recoverable previous installation where one exists if an update fails.
- **Workspace mode** displays complete UI flows served by the active user's `agent-core`, not only calls to fixed REST APIs. Service credentials and cloud operations remain in Merka services. The desktop bundle may contain shell/recovery assets; workspace assets can be cached, but bundled assets and service-served content do not automatically share an origin or cache. Define versioning and offline behavior before relying on cached workspace content.
- **On launch and recovery**, check the active user's service files and registration, running state, topology version and device-lease status; do not infer installation from reachability alone. Distinguish missing, stopped, unavailable, damaged, incompatible and stale-topology states, and prompt the user before install, start, repair or update. After `OLD_TOPOLOGY`, first request the current signed topology from a peer if the one-hour refresh window is active and the shared peer key is unchanged; this exception is for topology refresh only. Otherwise contact the Master directly. If the lease has expired and Master recovery is required but unavailable, retry hourly for up to 72 hours; the expired lease permits only a signed request for the current topology and renewal of that device's lease. Show the remaining grace time, latest attempt and recovery instructions whenever the local device UI is accessed. If recovery does not succeed by the deadline, the service self-detaches and removes only Merka-managed data for that cloud. Lease expiry alone does not stop peer communication under a topology that peers still accept; original user files and other clouds' data remain untouched. Explain the grace period and self-detach during enrollment.
- **Compatibility** is negotiated between the shell and service. If the service is too old, offer its update; if the service requires a newer shell, explicitly prompt for a desktop app upgrade. Until compatible, remain in or return to Bootstrap mode with a useful recovery path; never silently downgrade either component.
- **Default service lifetime:** Desktop starts one `agent-core` in that OS user's context. `agent-core` starts and supervises that user's `inference-service` and `memory-service`; memory-service communicates with its parent over per-user IPC rather than a fixed TCP port. Closing Desktop does not stop the services, so other authorized devices may continue to use the cloud. A locked screen does not end the login session, so work may continue while the device is awake; OS sleep may pause it. Starting Desktop at user login is an optional user-controlled setting.
- **Indexing engine:** The later media-search target covers documents, OCR and images, audio, and video. `memory-service` owns selected-root crawling, extraction orchestration, local SQLite/FTS5/`sqlite-vec` persistence, and backups; a dedicated `embedding-service` is planned for vector generation. Embeddings do not replace document parsing, OCR, image descriptions, or speech-to-text. The existing 10-second video-frame interval is a proposal to evaluate, not a settled quality or cost choice. See the separate [media indexing and search design](media-indexing-and-search.md).
- **Post-MVP system-service mode:** Machine-wide service installation and elevation are scheduled for a post-MVP release and are not part of MVP setup. When designed, installation or removal will require explicit user choice and OS administrative approval. The service will replace, rather than run alongside, the per-user `agent-core`; Desktop will connect to the machine service. It may continue after logout, but is a separate, higher-privilege threat model. Admin approval to install the service is not consent to index every user's files: each user must explicitly authorize their own selected roots in Desktop. Persist that authorization as a service-owned, access-controlled local configuration record, not a retained user logon token. Device-wide shared roots require a separate explicit scope. User consent does not bypass OS access controls, EFS or user-protected encryption keys, or macOS TCC; report inaccessible sources and never attempt to take ownership or bypass protection. A privileged service must run verified binaries and read protected configuration from machine-protected locations, not execute user-writable files from a Merka home. Windows service identity/ACLs and macOS daemon/TCC permissions need separate design and validation.
- **Fixed service ports and concurrent sessions:** Keep `agent-core` on TCP port `13338` and `inference-service` on `13339` on every node for stable mesh discovery and routing. Do not silently select alternate ports or require frequent cloud-state republication in this iteration. Only one agent runtime may own these node ports at a time. If Windows multi-user sessions or macOS Fast User Switching leave another user's Merka agent running, a second Desktop instance must detect the occupied Merka port and warn that the previous user's session is still active; it must not start a competing agent or terminate the existing process. If the port belongs to another process or its owner cannot be verified, report that the port is unavailable rather than assuming it is Merka. Dynamic per-user endpoints and the associated discovery/state synchronization are deferred for a future iteration. Network exposure of the fixed ports remains subject to the authentication and interface-binding requirements below.
- **Node and service status:** The Workspace dashboard shows the Yjs-replicated device timestamp with the three-minute freshness threshold, while distinguishing this device's local mesh isolation and individual service readiness. Cloud-wide searches must identify unavailable nodes or capabilities and report partial results. See [device status tracking](device-status-tracking.md).

The intended default local model treats the Tauri UI and its app-managed `agent-core` for the same OS-user context as cooperating components. The service retains the topology, shared peer API key, device key and lease and serves the Workspace UI over its configured interface; a short-lived browser/WebView session credential is distinct from those credentials. The shared peer key and device key must never be exposed to the UI. Loopback reachability alone does not establish which OS user or process made a request, so the per-user boundary and local lifecycle operations use narrow authenticated IPC. App or web content must not acquire general native privileges.

The current scaffold starts only the bundled Bootstrap preview (`src/main.ts` and `src/bootstrap.ts` in `apps/desktop`). The preview cannot detect installation state, install or repair services, create or join clouds, or open Workspace. Its dashboard is not the future service-delivered Workspace dashboard.

### Local models

Workspace will offer service-delivered model selection and management. `agent-core` will evaluate a Merka-curated static website catalog against local hardware, coordinate approved downloads and route inference to the isolated local `inference-service`. Model weights stay in the active OS user's service home; the Tauri shell does not manage or execute them. An installed verified model should remain usable offline, while new downloads require connectivity or another verified acquisition path. External-provider use must be explicitly configured in Desktop Settings, including its API key, automatic-fallback opt-in, monthly spending cap and per-request token limit; the default cap is $0. The UI must explain what data may leave the cloud and show when an external provider handles a request. `agent-core` owns the provider credential and enforces routing and limits. See [local model management](local-model-management.md) for the complete policy.

### Hybrid identity and Workspace session

- **Device and person are distinct.** The Master-signed topology and shared peer API key authorize routine cloud peer traffic; individual devices are intentionally not distinguishable on that path. A device key and authority-signed lease authenticate its requests to the Master, including topology retrieval and OS-profile association requests. A Master-approved association maps the OS-user context to a Merka profile; this selects local context without adding cloud-side profile permissions. Retain the existing Tailnet and `tailscale whois` checks for pairing and renewal in [security architecture](security.md) §3.
- **Local handoff.** The Tauri app and its paired Merka service use a per-user IPC key generated once on first run and persisted in `~/merka/services/state.json` (or `%USERPROFILE%\merka\services\state.json`). On macOS, Unix file and directory modes enforce the per-user boundary; on Windows, Desktop relies on the normal access controls for the active OS user's profile and does not modify ACLs. The key is stable across independently upgraded app and service binaries; it is not generated per build. The Tauri app orchestrates service updates and verifies publisher-signed release metadata independently of this IPC key. The handoff selects the Merka profile already associated by the Master with the active OS-user profile; no extra profile authorization or login is required. The native component then requests a short-lived Workspace session. The renderer never receives the IPC key, device key, or authority key; bootstrap credentials are one-time, short-lived, and not placed in URLs or logs. An official Merka CLI must be explicitly authorized for IPC access. This deployment key is not a defense against compromise of the same OS user.
- **No ordinary extra login.** A person already using an authorized OS account does not need an additional Merka PIN or password for ordinary local Workspace use. Apple, Windows and Google device authentication or passkeys may support sensitive approvals; Linux has local OS identities without an online provider and can use supported OS authentication. A separate Merka-managed password is only an optional fallback if a distinct login is needed, with its recovery and protection designed first. Do not make a vendor account a prerequisite.
- **Browser protection.** Require an authorized session, validate expected hosts and origins, protect state-changing requests against CSRF, restrict CORS, check WebSocket origins, avoid state-changing GETs, and mitigate DNS rebinding, untrusted navigation and XSS. These checks complement rather than replace local OS-user authentication. An untrusted website must not obtain a session merely by navigating to the local service.
- **Limits and remote access.** OS-protected IPC separates different OS users but does not reliably distinguish a rogue process running as the same user. A remote device or browser requires its own authorized device and user context; it cannot inherit a local OS session simply because it can reach the service. Define remote session establishment separately. Closing the Tauri app must not terminate the underlying services.

These are design requirements and candidates, not implemented authentication. See [security architecture](security.md) §7.1 for browser threats, session requirements and residual risks.

Before treating the stack as production-ready, prototype installation and upgrades, sidecar startup/shutdown, service recovery after UI exit, file-picker grants, local IPC authorization, and inference packaging on Windows, macOS, and Linux. GPU-enabled inference may have different support and distribution requirements from the desktop shell.

## 3. Identity and data boundaries on a shared computer

Keep these concepts distinct; they are related, but they are not interchangeable:

| Concept | Meaning |
| --- | --- |
| **Node** | The enrolled computer and its device key. Multiple local people may use one node. |
| **OS account/session** | The operating-system security principal whose filesystem permissions and login session apply to a process. |
| **Cloud-local member profile** | A Merka identity/context record associated with an OS account through a UUID/API-like identifier generated under that user's Merka home. It has no cloud-side roles or permission grants. |
| **Agent process** | A process operating within the active OS-user context and that user's filesystem permissions. |
| **Data space** | Local user data or content deliberately selected for cloud-wide operations; access is not partitioned by Merka-profile grants. |

For the family desktop example, family members can use one enrolled node without each having to create a Tailnet or portal account. Each person's OS-user profile is associated with a Merka profile after Master approval. All profiles on an enrolled node have the same cloud-level access; the association selects local context and does not grant or restrict cloud services or data.

Start with these safety rules:

- **Default mode:** Run the file-reading agent under the active OS user's account. Index that user's explicitly selected files and explicitly selected shared/device-wide locations that the account can access. Do not scan other OS-user profile directories by default.
- **Post-MVP system-service mode:** If introduced after MVP, run only after an explicit Desktop choice and administrative installation. Require each OS user to approve the exact roots from that user's Desktop session; keep durable grants in service-owned, ACL-protected local configuration without storing user logon tokens. A separate device-level choice is required for shared/system-wide roots. The service must not treat system-level access or installer elevation as user consent.
- Keep private agent memory, chat history, indexes, and local association data in OS-user-private storage. Do not reuse a local session token or database across OS users.
- Treat source selection as an explicit choice about which files may be indexed or used by cloud-wide operations; do not model per-profile membership or action grants.
- Apply source permissions to derived material too. Embeddings, thumbnails, summaries, and search snippets must not reveal content to an OS user or process that cannot read the source.
- Preserve OS access controls as a lower bound. Merka services cannot make a process read files the OS account cannot access.
- Make the associated profile visible in the UI and record profile, OS-user context, node, and action in security-relevant audit events.

One node-level network identity may serve several local profiles. Device membership gives the node cloud-level access; the OS profile association only selects local context and does not confer Owner authority. Conversely, a local OS login alone must not silently enroll a person into a cloud.

## 4. Desktop-first setup flow and Start New design

The first complete cloud-creation flow is intentionally narrower than the
full desktop setup: Start New on Windows and macOS. Local genesis may finish
without Tailnet or Internet access. Portal registration, Tailnet connection,
source selection, indexing, and model availability are separate outcomes or
later setup; none is a cloud-genesis prerequisite. Initial installation may
still require downloading service packages unless they are already installed
or cached.

1. **Start in the active OS account.** Explain that the computer is a node and this OS account is the initial local session. Do not scan every account's home directory.
2. **Start New first; Join Existing later.** The first complete desktop flow targets Windows and macOS; Linux support is deferred. Join Existing remains a later implementation phase and requires its own verified invitation/pairing flow; a directory record alone never grants membership.
   - **Start New:** The user enters a cloud ID as a DNS label. Establish this device as the initial Cloud Authority (Master), generate separate Ed25519 authority/device keys locally, create signed cloud genesis/topology and initialize this device as the first node. Local genesis completes offline. Signed genesis binds the chosen cloud ID to the authority key and authorizes the initial local device; a standard Tailnet-bound lease is created only after a verified Tailnet identity exists.
   - A one-device cloud does not require a recovery quorum. Warn that if its sole authority device/key is lost before a recovery path exists, the cloud is unrecoverable and must be recreated.
   - Start New is shown in the service-delivered Workspace, not the bundled Bootstrap preview. Directory publication and its UI/action are out of scope; the created cloud is local and `not_registered`.
   - Store Base64-encoded PKCS#8 private keys in owner-only per-user files. This is plaintext key custody; do not show a malware warning. Document the same-user process exposure internally.
   - **Join Existing (later phase):** Pair through a verified cloud invitation and device-key possession flow, verify the expected Tailnet identity in the same session, and obtain an authority-issued lease and signed topology. Cloud registration/publication is not a substitute for this verification. This path is not part of the first functional desktop release.
3. **Enroll the computer.** For a new cloud, establish the first node as part of the defined genesis bootstrap; for an existing cloud, bind a node key to the cloud and configure Tailnet connectivity. For additional devices, retain the device-key possession challenge and exact authorized Tailnet identity verification required by `security.md` §3. Tailnet setup is not a requirement that every local family member authenticate separately.
4. **Map people to local profiles.** Generate a unique temporary UUID/API-like identifier in each OS user's Merka home. Have a root mobile or desktop authority capture it on the selected Merka profile. The association is explicit and revocable. Never auto-enroll based on OS account name or network presence.
5. **Choose content sources.** Let the active OS user select local folders for detailed Merka indexing and explicitly identify shared/device-wide folders where the user has access. The default per-user agent does not scan other OS-user profiles. If a post-MVP system-service mode is introduced, each user separately authorizes their own roots, and shared/device-wide roots have their own explicit scope. These source choices do not create cloud-side profile permissions; preserve the applicable OS access controls and source privacy for derived data.
6. **Choose local capabilities.** Explain indexing, local inference, remote inference, sync, and their data-flow boundaries before enabling them. Explain the 72-hour stale-topology recovery grace and self-detach behavior when that recovery feature is implemented. Cloud genesis creates no SQLite database and does not show a malware warning for file-based signing keys. Once services are available, offer a hardware-aware model recommendation and show source, license, resource estimates and required download approval; defer model selection if necessary.
7. **Verify and audit.** Show enrolled nodes, Master-approved OS-profile associations, active services, and recent security actions. Support changing or removing an association without revoking the whole computer's node identity.

Steps for source selection, indexing, and optional capabilities are later
setup work; they are not prerequisites to the first local Start New/genesis
milestone. The separate [media indexing and search design](media-indexing-and-search.md)
defines the later feature.

### Start New implementation design

#### Scope and ownership

- Ship the first complete flow on Windows x64/ARM64 and Apple Silicon macOS.
  Defer Join Existing and Linux cloud creation; do not expose a nonfunctional
  join action as if enrollment worked.
- Bootstrap installs and verifies `agent-core` and starts it under the active
  OS user's identity. The first-start gate currently installs the binary but
  does not launch or supervise it, so process start, readiness, compatibility,
  restart, and stop behavior are implementation prerequisites.
- The current `agent-core` only exposes `/health`; the proposed cloud routes
  are not implemented. The REST resource and workflow proposals are in the
  [agent-core API design](agent-core-rest-api.md).
- Tauri owns presentation, user consent, and narrow authenticated local IPC.
  `agent-core` owns cloud identity, authority operations, validation, durable
  cloud state, and directory-registration state. The renderer must not hold
  authority/device private keys, write authoritative cloud files, or receive
  general filesystem/shell access.
- The cloud-genesis operation must not depend on inference, extraction,
  embeddings, model downloads, or media-index readiness. `agent-core` is the
  local service prerequisite; failures in optional services must not be
  reported as a failed or successful genesis without checking the actual
  cloud state.

#### Create operation and durable state

The native shell establishes an authorized service session over per-user
IPC, then submits user intent to `agent-core`. The request accepts only the
user-selected DNS-label `cloudId`; it must not accept authority/device
private keys, a lease, or signed topology. `POST /api/cloud` is synchronous
and returns only after the service has committed and re-read verified state.
`GET /api/cloud` serves a fast in-memory summary loaded from verified disk
state at service startup and updated only after successful commit.

1. Reject creation with `409 CLOUD_ALREADY_EXISTS` whenever a cloud is
   already configured. Do not accept or interpret an idempotency key; after
   an uncertain timeout the client queries `GET /api/cloud` instead of
   retrying `POST`.
2. Validate the user-entered `cloudId` as a DNS label: 8-63 lowercase ASCII
   letters, digits, or hyphens, with no leading or trailing hyphen. The UI
   shows specific validation feedback before submit, and `agent-core`
   independently enforces the same rule. The user-selected value is the only
   cloud ID and can serve as a future `<cloudId>.merka.cloud` subdomain. It
   is not itself proof of authority or globally unique while creation is
   local. Generate distinct Ed25519 Cloud Authority and initial-device
   keypairs locally in `agent-core`; signed genesis binds the selected name
   to the authority public key. Keep private keys out of the renderer, logs,
   topology, and directory payload.
3. Encode genesis and version-1 topology as canonical CBOR and sign each
   using COSE_Sign1 with EdDSA. Genesis binds the selected `cloudId`, the
   authority public key, and the first device public key. This signed genesis
   locally authorizes the initial device; no Tailnet identity is invented
   when offline.
4. Store signed genesis/topology in `cloud.json` and `topology.json` JSON
   envelopes and Base64-encoded PKCS#8 private keys in `owner.key` and
   `node.key`, following [file-layout.md](file-layout.md). Restrict
   directories and files to the active OS user. Base64 is encoding, not
   encryption; this MVP does not show a malware warning. `agent-core` creates
   no SQLite database during genesis.
5. Once a verified Tailnet node identity exists, the authority may issue the
   first device's standard 30-day COSE/CWT lease bound to that identity. If
   genesis is offline or Tailnet identity is unavailable, local genesis
   still completes and the lease remains unissued until Tailnet setup.
6. Stage and validate the full cloud directory before atomically activating
   it on the same volume. Re-read and verify persisted signatures before
   returning success. Directory publication and its UI/action are out of
   scope; the created cloud is local and `not_registered`.

#### Version-1 records and API

The cloud ID is the user-entered DNS label described above. The device ID is
`urn:merka:device:` followed by lowercase hex SHA-256 of
`UTF8("merka.device.id.v1") || rawEd25519DevicePublicKey`. The authority
public key, not the cloud ID string, is the cryptographic signing identity;
genesis binds the user-selected cloud ID to that key.

The canonical-CBOR genesis payload contains `type:
"merka.cloud.genesis.v1"`, `version: 1`, `cloudId`, `createdAt` (Unix
seconds), `authorityPublicKey` (32-byte string), `initialDeviceId`, and
`initialDevicePublicKey` (32-byte string). The canonical-CBOR topology
payload contains `type: "merka.cloud.topology.v1"`, `version: 1`, `cloudId`,
`topologyVersion: 1`, `issuedAt` (Unix seconds), `authorityKeyId` (the
`cloudId`), `peerApiKey` (random 32-byte string), and `devices` with the
initial device ID and public key. Neither record includes Tailnet identity.

COSE_Sign1 uses the canonical protected header `{1: -8, 4: UTF8(cloudId)}`,
an empty unprotected map and external AAD, and the canonical-CBOR payload.
The signed COSE object is wrapped in a JSON envelope with `format:
"merka.cloud.cose.v1"`, the versioned `recordType`, and an unpadded Base64URL
`coseSign1`. Genesis and topology are verified against the authority key
committed by genesis and checked against the locally stored private key
before activation and on service restart.

The creator's local OS-profile association is created as part of genesis.
Generate independent random UUIDs for the local OS-profile ID and
cloud-local profile ID; do not derive identity or authorization from the OS
username. The separate canonical-CBOR association payload contains `type:
"merka.profile-association.v1"`, `version: 1`, `cloudId`, `revision: 1`,
`profileId`, `osProfileId`, `usernameHint`, and `associatedAt` (Unix
seconds). Sign it with the authority key and store it at
`profile-associations/<os-profile-id>.json` using the same COSE/JSON envelope
as genesis and topology. Include the OS-provided username only as the signed
matching hint. Username similarity may suggest a match on a later device,
but never creates an association without authority confirmation. This hint
is available to enrolled devices receiving the signed association.

`POST /api/cloud` accepts only the user-selected `cloudId` and no credentials.
It independently validates the DNS-label rule and returns `201` only after
durable commit and signature read-back. If a cloud already exists, return
`409 CLOUD_ALREADY_EXISTS`, regardless of request key. `GET /api/cloud`
returns `200` with a minimal summary from the startup-verified cache. It
contains only configured state/reason, observation time, cloud ID and signed
creation time, authority membership, and `directoryRegistration:
"not_registered"`. After an uncertain create timeout, the client reads this
summary instead of retrying.

The authenticated IPC bootstrap token is one-use and expires after 60
seconds. The Workspace session cookie is HttpOnly, SameSite=Strict, and
expires after 30 minutes. The bootstrap token is not placed in URLs or logs.

**Deferred directory compatibility:** The existing portal verifier currently
requires a 43-character RFC 7638 JWK thumbprint as `cloudId`; it will reject
the user-selected DNS label used by this MVP. Portal publication is out of
scope, so the portal contract is unchanged. A future directory integration
must migrate that contract before registration is enabled.

#### Independent network and recovery states

- **Directory:** Directory publication and its UI/action are out of scope
  for this implementation. A newly created cloud is local and
  `not_registered`; later work may add optional authority-signed publication
  without changing genesis identity.
- **Tailnet:** Connectivity and peer reachability are observed separately.
  No Tailnet connection is required to create the local cloud or first node.
  Verified Tailnet identity is still required for later device pairing and
  lease operations.
- **Recovery:** A one-device cloud is valid without a recovery quorum. Tell
  the user that losing its only authority device/key before a recovery path
  is configured makes that cloud unrecoverable; they must create a new cloud
  and re-enroll devices. Do not block genesis on recovery setup or imply that
  a directory record, local database backup, or ordinary file backup restores
  the authority key. Multi-device quorum recovery is a later capability.

#### Required states and failure behavior

Keep cloud genesis distinct from process health, Tailnet, and directory
registration. At minimum the service/UI contract must distinguish:

- no configured cloud;
- locally configured cloud with verified `cloudId`;
- service stopped, unavailable, incompatible, or damaged;
- Tailnet disconnected or unknown;
- directory status fixed at `not_registered` because publication is deferred;
- creation failed before commit versus cloud durably committed.

Never show a healthy cloud from process reachability alone. On a failure
before durable commit, surface the error and recover/clean staged artifacts
without exposing partial cloud state. After commit, retain the cloud
independently of Tailnet availability. Do not silently retry uncertain
mutations, discard a persisted authority, or claim rollback after the cloud is
durable.

#### Build order and acceptance

1. Implement authenticated desktop-to-service IPC and per-user
   `agent-core` start/readiness/restart/stop on Windows and macOS.
2. Implement synchronous service-owned `POST /api/cloud`, atomic file
   activation, and signature verification. `GET /api/cloud` serves the
   in-memory cache, populated from verified disk state at startup and updated
   only after durable commit.
3. Wire the Bootstrap/Workspace transition and service-delivered Start New
   UI to verified service state. Show the sole-authority-loss warning before
   user consent; keep local creation available offline once the service is
   installed. Do not include directory publication or its UI.
4. Test fresh install, offline genesis, unavailable Tailnet identity,
   repeated/concurrent create requests, process restart at each transaction
   boundary, already-configured state, corrupt/incompatible service,
   restrictive key-file permissions, and file write failures on every
   supported Windows/macOS target.
   Exercise every implemented HTTP/IPC contract through its real local
   transport with isolated fixtures, as specified in
   [service endpoint test harnesses](service-test-harnesses.md).

**Completion condition:** On supported Windows x64/ARM64 or Apple Silicon
macOS with a compatible local `agent-core`, the user can create exactly one
durable local cloud and first-node identity while offline, restart
Desktop/services without changing the cloud ID, and see verified local cloud
state independently from service health and Tailnet identity availability.
Directory registration remains `not_registered` and is not attempted. No
media-indexing or model dependency is required.

The exact Owner-key bootstrap matters on every platform: the cloud authority key is generated locally and never sent to the directory. The desktop MVP stores it in an owner-only file; stronger custody and authority handover remain future work. A one-device cloud has no recovery path; loss of its sole authority requires a new cloud. Multi-device quorum recovery is a separate capability for clouds that configure recovery devices. Directory registration is optional and separate from that bootstrap, and its UI/action is deferred; see [security architecture](security.md) §2.2.

## 5. Decisions and remaining questions

1. ~~Is a local Merka profile always tied to an OS account, or can multiple people switch profiles within one OS account?~~ **Settled:** Separate OS accounts receive separate temporary UUID/API-like identifiers captured on their Merka profiles. In-account profile switching is deferred.
2. ~~How can an Owner invite a child or family member who has no Tailnet identity, and what credential identifies that profile locally?~~ **Settled:** A root authority associates the OS user's UUID/API-like identifier with a Merka profile. The identifier is not a security credential; the signed topology and shared peer API key authorize routine cloud traffic, while the OS-protected local context enforces the user boundary.
3. **Initial lifecycle assumption selected:** Per-user Desktop starts and owns one `agent-core` by default. Machine-wide system-service elevation is deferred to a post-MVP release; any such mode would require explicit admin installation and replace the per-user runtime. Its privileged service design, per-user consent storage, and OS-specific registration remain to be designed.
4. **Directory registration deferred:** Cloud creation is independent from directory publication. The desktop MVP does not include registration UI or network requests; an unregistered cloud remains locally usable.
5. ~~Which desktop cloud-creation path comes first?~~ **Settled:** Start New on Windows x64/ARM64 and Apple Silicon macOS; defer Join Existing and Linux.
6. ~~Can local genesis complete offline, and is recovery a prerequisite?~~ **Settled:** Genesis may complete without Tailnet or directory connectivity and without a recovery quorum. If the sole authority is lost before a recovery path is configured, recreate the cloud.
7. What is the shared-data model: selected folders, Merka-managed libraries, or both? How are membership changes and offline revocation enforced?
8. How will desktop authority keys be protected beyond the MVP per-user files, and how will multi-device recovery and authority handover work?
9. Implement and validate the specified per-user IPC, one-time Workspace session bootstrap, platform peer identity, and process supervision on Windows/macOS. Specify remote browser sessions separately.
10. Does the proposed Tauri shell meet UI consistency, accessibility, packaging, update, and native-inference requirements?

The per-user lifecycle and fixed ports are the current baseline. Dynamic per-user ports and discovery are deferred. System-service elevation is post-MVP and must not be included in MVP setup; its platform-specific privilege, consent, update, and recovery design must be validated before a later release.

## References

- [Tauri 2 WebView versions](https://v2.tauri.app/reference/webview-versions/)
- [Tauri 2 capabilities and permissions](https://v2.tauri.app/security/capabilities/)
- [Tauri 2 sidecars](https://v2.tauri.app/develop/sidecar/)
- [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)
- [Tailscale identity](https://tailscale.com/kb/1206/identity/)
