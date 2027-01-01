# Service Endpoint Test Harnesses

**Status:** Required implementation design; the harnesses and service endpoint
tests are not implemented yet.

## Purpose

Keep fast Bun unit tests and add endpoint-level integration tests for every
HTTP or IPC endpoint implemented by Merka services. A test that calls a route
handler directly is useful for unit coverage, but does not replace a request
through the real listener or IPC transport. The root `bun test` command is the
repository's aggregate test entry point.

Current service entrypoints create a `Bun.serve()` listener on fixed ports
when their modules load. Current `agent-core`, `inference-service`, and
`memory-service` expose only `/health`; cloud creation, inference, indexing,
and search endpoints are not implemented. Tests exist for `@merka/core` and
the portal registry, but not for the three service APIs. This document
specifies the test capability to add alongside future endpoint
implementations.

## Test layers

1. **Unit tests:** Validate pure functions, schemas, policy decisions,
   serialization, model adapters, and storage helpers without starting a
   server.
2. **Endpoint tests:** Start the service through its production HTTP or IPC
   transport with isolated dependencies, send real requests/messages, and
   assert status, headers, response shape, side effects, and errors.
3. **Cross-service contract tests:** Exercise service-to-service contracts
   through local test transports or the production IPC protocol. Cover
   version/compatibility errors and process readiness without requiring
   Tailnet or external providers.
4. **Platform/system tests:** Run packaged service/desktop flows on supported
   Windows and macOS systems for OS key storage, per-user IPC, process
   lifecycle, filesystem behavior, and cloud-genesis persistence.
5. **Optional model smoke/performance tests:** Run a pinned real local model
   on selected release/nightly hardware. Keep multi-GB weights, accelerator
   drivers, and performance thresholds out of the deterministic per-PR test
   suite.

## Harness design requirements

- Separate application construction from process startup. Export a
  side-effect-free app/handler factory and a service start function; only
  launch the production listener when the module is the executable entry
  point. Importing a service in a test must not bind its production port.
- Allow tests to bind to loopback on an ephemeral port and use the returned
  server URL with `fetch`. Do not use the fixed production ports, change
  process-wide `HOST`/`PORT` variables, or reserve a guessed free port.
  Always stop the listener and await cleanup, including after failed tests.
- For IPC services, expose the same production message contract over a
  temporary per-test endpoint. Exercise the actual named-pipe or
  Unix-domain-socket adapter on its supported platform CI; do not add a
  public REST listener solely to make the service testable.
- Inject boundaries that cannot be deterministic or safe in a test:
  filesystem roots, temporary database paths, OS key stores, clock, model
  runner, Tailnet identity, portal/directory client, and other remote
  services. Fakes replace those dependencies, not the router, schema
  validation, authorization middleware, transport, or serialization under
  test.
- Give each test an isolated temporary service home, SQLite database,
  selected-source directory, and test credentials. Seed only synthetic
  fixtures; never read or modify the developer's Merka home or personal
  files. Remove temporary state after the test.
- Keep tests offline and deterministic. Fail on unexpected outbound network
  access. Do not require Tailscale, portal credentials, paid model providers,
  model downloads, or a GPU for the required suite.
- Put endpoint tests in the same service package and change as the endpoint.
  Run them via the root `bun test`; keep test fixtures and any injected fake
  adapters explicitly test-scoped.

## Required endpoint coverage

Every endpoint needs, at minimum:

- its successful request and exact response contract;
- unsupported method/path and malformed/invalid input behavior;
- authentication/authorization success and denial cases applicable to that
  route;
- relevant state conflicts, dependency failures, and safe error
  serialization;
- confirmation that the expected service-owned side effect occurred (or did
  not occur); and
- a request that checks the endpoint through the real local transport.

Mutation and long-running operation tests must additionally cover duplicate
or concurrent requests, the endpoint's defined retry semantics, uncertain
client disconnects, process restart/reconciliation, and state before versus
after durable commit. Desktop cloud creation specifically has no idempotency
key: one concurrent request commits and the others fail with
`409 CLOUD_ALREADY_EXISTS`; after an uncertain timeout, the client checks
`GET /api/cloud`. Security tests must verify that secrets, private file
contents, keys, leases, and provider credentials are not returned or logged.

Use the unversioned `/api` paths for `agent-core` domain endpoints and `/health`
for its process probe. Test the established trust distinction: routine peer
RPC uses the shared key in the signed topology, while Master-bound control
plane operations require device-key proof and an applicable lease. Never
assert cryptographic device attribution from a shared-key peer request.

## Per-service requirements

### `agent-core`

Exercise the actual HTTP API on an ephemeral loopback listener. Initially
cover `/health` and `404`; add endpoint tests with each cloud, device,
session, search, or MCP route. For Start New, test offline genesis, local
first-node authorization, concurrent requests with exactly one successful
commit, subsequent `409 CLOUD_ALREADY_EXISTS`, cached `GET /api/cloud`
before/after creation and after restart, signature read-back, atomic
activation failures, and owner-only key-file permissions. Exercise the
actual per-user IPC transport for bootstrap/session exchange on supported
platform CI. Fake only unavailable Tailnet and managed-service boundaries;
retain the production router, validators, cryptographic signing/verification,
IPC adapter, file persistence, and authorization code under test. Genesis
must not require directory, secure-storage, SQLite, or model-service fakes.

### `inference-service`

Test health/readiness and each future model-management or
OpenAI-compatible endpoint through a local HTTP request. Inject a deterministic
fake model runner that yields known responses and errors without downloading
weights or invoking a GPU. Cover malformed requests, model-unavailable and
load-failure states, token/context limits, cancellation, streaming completion
and interruption, response schema, and timeouts. Keep model loading and
engine-specific adapter tests separate from HTTP contract tests. A real-model
smoke test may run in an explicitly provisioned release/nightly job against
a pinned artifact; it does not replace the fake-backed endpoint suite.

### `memory-service`

While its current temporary `/health` HTTP listener exists, test it through
the endpoint harness with an ephemeral port. The intended
`agent-core`-to-`memory-service` boundary is per-user IPC, not a public REST
API or fixed TCP port. When that transport is implemented, test the real IPC
messages, authentication/OS-user boundary, request validation, errors, and
service behavior; preserve an in-process unit suite for storage logic.

Use a temporary SQLite database and synthetic selected-root fixtures. Inject
deterministic extraction and embedding adapters for endpoint tests, while
using the real SQLite/FTS/vector storage code where available. Cover indexing
job status and failure, local metadata/full-text/vector queries, database
write-policy decisions, cancellation/restart, hourly backup scheduling,
two-snapshot retention, corruption handling, and restore. Test that root
revocation removes derived entries without deleting source files and that
queries cannot cross the authorized database/profile boundary.

### Planned `embedding-service`

As a separate fourth planned service, provide endpoint/IPC tests for model
readiness, input validation, modality handling, deterministic fake inference,
batching, cancellation, limits, errors, and returned model provenance. Test
the actual runtime adapter separately and keep large model weights out of
the default suite.

## CI and acceptance

- The required unit, endpoint, and cross-service contract suites run under
  `bun test` without external services, model downloads, or fixed-port
  collisions.
- Run platform-sensitive cloud-creation and IPC tests on the supported
  Windows and macOS targets. Test the endpoint contract on every supported
  platform where its transport is shipped.
- Keep real-model, accelerator, load, and latency checks in separately
  labeled, reproducible jobs with pinned model/runtime versions and synthetic
  inputs.
- Do not consider a service API complete until every implemented endpoint
  has both its agreed unit/contract coverage and a real-transport endpoint
  test. A health-only test does not establish cloud, inference, indexing, or
  search behavior.

## Decisions to resolve during implementation

- Select the production per-user IPC transport and specify which Windows and
  macOS CI environments can run its real-transport tests. The tests must
  follow the chosen transport rather than substitute a test-only protocol.
- Define the deterministic inference and extraction adapter seams alongside
  the service contracts; the exact interfaces should follow the selected
  runtimes and must not be inferred from a fake implementation.
- Choose the pinned model/runtime versions and execution environment for
  optional real-model smoke tests before making those jobs release gates.

## References

- [Agent-core REST API design](agent-core-rest-api.md)
- [Desktop-first setup and cloud creation](desktop-first-setup.md)
- [Local model management](local-model-management.md)
- [Media indexing and search](media-indexing-and-search.md)
