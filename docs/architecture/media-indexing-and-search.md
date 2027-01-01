# Media Indexing and Search

**Status:** Proposed design and staged plan for a later feature; ingestion,
embeddings, search, backups, and MCP operations are not implemented. The first
implementation priority remains local **Start New** cloud creation on Windows
and macOS. See the [desktop-first setup and cloud-creation
design](desktop-first-setup.md).

## Confirmed scope and decisions

- Cover documents, OCR and images, audio, and video. Implement them in
  validated phases; do not block local cloud creation on indexing.
- Evaluate EmbeddingGemma 2 as a candidate and keep vector generation in a
  dedicated planned `embedding-service`, separate from `memory-service` and
  generative `inference-service`.
- Provide writable MCP-facing SQLite access for the orchestrator, including
  complex SQL, data updates, and schema migrations. Mutations may run
  automatically only after `agent-core` policy checks pass.
- Make `memory-service` responsible for consistent hourly database snapshots,
  retaining only the latest two valid backups.
- Include video in the roadmap. Evaluate the existing 10-second sampling
  proposal rather than treating it as a final interval.

## Goals and boundaries

Build a searchable view over documents, images, audio, video, and other
explicitly supported files on Merka devices. Keep source files in their
original locations, index only user-selected roots, and preserve the active
OS user's filesystem permissions. Search can be local or coordinated across
authorized devices; Tailnet reachability and cloud membership do not grant
permission to scan another OS user's files.

The index is derived data, not a file-sync service. Source files, local
databases, embeddings, extracted text, thumbnails, and search snippets remain
node-local by default. Cross-node search uses scatter-gather requests and
returns only results that each source node is authorized to expose. Indexes
are not synchronized through Yjs.

An embedding model answers similarity questions. It does not extract text
from documents, perform OCR, transcribe speech, or generate image/video
descriptions. Those are distinct extraction/model capabilities with separate
quality, licensing, packaging, privacy, and resource decisions.

## Planned service ownership

The planned media-search topology has four service processes on an indexing
node:

| Service | Responsibility |
| --- | --- |
| `agent-core` | Cloud policy, orchestration, MCP entry point, remote scatter-gather, and result authorization. |
| `inference-service` | Local generative inference when explicitly used for summaries, captions, or other selected extraction tasks. It does not own the search database. |
| `memory-service` | Selected-root crawling, metadata, extraction orchestration, job state, local SQLite/FTS5/`sqlite-vec` storage, query execution, backups, and local search. |
| `embedding-service` (planned) | Dedicated model runtime for generating vectors for supported modalities; candidate model is EmbeddingGemma 2. Runtime and packaging are unselected. |

`memory-service` owns the SQLite database and vector index. `agent-core`
routes authorized database operations to it over authenticated per-user IPC.
The Desktop shell does not access SQLite directly. `embedding-service`
returns vectors and model provenance; it does not crawl files or write the
database. The extra process is a planned topology change, not an existing
release artifact.

## Ingestion lifecycle

The intended pipeline is:

1. **Select roots:** The active OS user explicitly chooses files or folders.
   Report denied or unavailable paths; do not bypass OS permissions, traverse
   other user homes, or treat a Tailnet identity as file-access consent.
2. **Discover and identify:** Record path/source identity, file kind, size,
   timestamps, and a content hash as appropriate. Apply documented symlink,
   hard-link, rename, and duplicate rules before crawling beyond a selected
   root.
3. **Extract:** Dispatch to format-specific parsers or models. The roadmap
   covers document text, image metadata/OCR/visual analysis, audio metadata
   and transcription, and video metadata, frames, and possibly audio tracks.
   Exact formats, limits, and extractor selection are open.
4. **Chunk and embed:** Store provenance for extracted segments and generated
   vectors, including model revision, modality, preprocessing version, and
   dimensions. Re-index when source content or the relevant extractor/model
   contract changes.
5. **Persist locally:** `memory-service` writes metadata, extracted text,
   vector rows, job state, and indexes transactionally to the local database.
   Unsupported, locked, oversized, or corrupted files receive explicit
   status; they do not silently appear fully indexed.
6. **Reconcile:** Detect edits, moves, deletion, root removal, and loss of
   access. Mark stale content and remove derived content according to the
   agreed retention policy. Never delete or modify the source file.
7. **Pause and recover:** Support cancellation and resumable work across
   process restart. Do not claim a source is current until its latest
   observed version has completed required extraction and indexing.

The proposed video frame interval of 10 seconds is an evaluation baseline
only. Compare it with alternatives for retrieval quality, short-event recall,
storage, model latency, and indexing cost. Audio tracks, subtitles, and
timestamps require an explicit extraction policy.

## Local index and query capabilities

SQLite is the local source of truth for file metadata, extraction state, and
searchable derived data. The proposed index combines:

- **Structured metadata** for file type, source, path, size, time, extraction
  state, and other agreed filters/aggregates.
- **Full-text search** over extracted text and transcripts, with tokenizer,
  language, stemming, and snippet policy to be evaluated.
- **Vector search** via `sqlite-vec` for semantic and cross-modal similarity.
- **Exact duplicate grouping** based on a cryptographic content hash where
  the hash is available and policy permits computing it. Near-duplicate
  definitions and perceptual hashing remain open decisions.

Do not assume encrypted SQLite is compatible with the selected `sqlite-vec`
build or backup process. Validate encryption, extension loading, portability,
consistency, and restore behavior together on supported platforms before
freezing the storage design.

Search should support lexical, semantic, and structured criteria, plus
combined/hybrid retrieval. Ranking, tie-breaking, filters, pagination,
snippet behavior, result caps, and partial-result labeling remain to be
specified and measured. A result should identify its source node, path or
permitted display identity, match type, relevant excerpt or preview, and
freshness/provenance without exposing unauthorized content.

## Writable MCP operations and policy boundary

The orchestrator needs an MCP-facing interface for complex SQL reads and
writes, including DML and schema migration/DDL operations, not just fixed
read-only search tools. Writes are permitted to execute automatically when
`agent-core` policy checks pass. The inference model does not get a direct
database handle or credentials; the orchestrator is the policy-enforcing
caller of `memory-service`.

Before enabling this capability, define and test:

- Which database, profile, and operation each request targets; reject
  cross-profile and unauthorized-node access. Writes are confined to
  Merka-owned local databases and must never become general filesystem access
  or modify original source files.
- Query and mutation validation, parameter binding, execution time/row/result
  limits, cancellation, and resource quotas.
- SQLite authorizer rules for DDL and privileged operations. Prevent
  filesystem escape through `ATTACH`, extension loading, file-access
  functions, or unapproved pragmas while still supporting policy-approved
  schema changes in the target database.
- How model-generated SQL or structured operations are distinguished from
  instructions embedded in indexed documents. Indexed content and model
  output are untrusted data, never authorization.
- Transaction boundaries, integrity checks, concurrency/locking behavior,
  migration versioning and compatibility, and recovery after a partial
  failure.
- Audit events that record the caller, policy decision, operation identity,
  database/schema version, outcome, and request ID without logging secrets or
  full source contents.
- Required backup freshness and refusal behavior when policy checks,
  transaction guarantees, or required snapshots are unavailable.

The user-approved backup policy is an hourly snapshot schedule with the most
recent two valid snapshots retained, owned by `memory-service`. Use a
SQLite-consistent backup mechanism rather than copying a live database file
and WAL independently. Create snapshots atomically, validate them, preserve
the previous valid copies when a new snapshot fails, and ensure backup files
have the same privacy and key-protection boundary as the database. This
rolling local snapshot policy is not protection against device loss or
storage failure; off-device backup is not authorized by this design.

## Cross-device search

`agent-core` may send a typed search request to authorized available nodes.
Each receiving node applies its local source and user-context policy before
querying its own `memory-service`. It returns a bounded result set plus
freshness, coverage, and errors. The coordinator merges results and clearly
labels unavailable nodes and partial coverage. It must not transmit source
files, local database pages, or full indexes as a shortcut.

Define the remote result contract, query privacy, authorization, rate limits,
timeouts, cancellation, and whether snippets or previews may cross the
Tailnet. In particular, a profile association is not a content permission;
the existing cloud's device-level authorization and the active local source
selection remain separate controls.

## EmbeddingGemma 2 evaluation

Google describes EmbeddingGemma 2 as a multimodal embedding model; it is a
candidate, not a production commitment. No general EmbeddingGemma 3 release
was found in the Google release sources reviewed as of December 26, 2026. The
biomedical specialist model based on v2 does not establish a general v3.
Recheck official sources during implementation.

Evaluate the model against actual Merka use cases, including text-to-text and
cross-modal search, language coverage, retrieval quality, indexing throughput,
query latency, memory/accelerator use, offline operation, model size,
Windows/macOS support, license, and model/package integrity. The current
`node-llama-cpp`/GGUF generative baseline does not establish compatibility.
Select and package an embedding runtime only after a representative prototype.

The dedicated `embedding-service` should isolate embedding runtime and model
dependencies from `inference-service` and crawling/database work. Specify
authenticated IPC, batching, backpressure, cancellation, readiness, model
revision reporting, and restart behavior. Verify whether its runtime is
contained in the service process or requires a supervised native worker; do
not assume the four-service topology means only four operating-system
processes.

## Implementation plan

This is a separate feature after local desktop Start New is complete; its
milestones must not be folded into cloud genesis or become a prerequisite for
creating a cloud.

### 0. Finalize contracts and safety decisions

Specify selected-root consent and revocation, supported formats/limits,
source identity and deletion behavior, extraction status/provenance,
database ownership/schema, automatic MCP policy checks, audit fields, and
backup/restore details. Decide which SQL operations are allowed automatically
and how failures, uncertain results, and migrations recover. Keep model
weights, parsers, OCR/ASR, and cloud-query data flows distinct.

**Exit condition:** A reviewed contract defines the source-to-result lifecycle,
security boundary, database schema/versioning, MCP operation policy, and
backup/restore behavior before the persistent index format is frozen.

### 1. Build local ingestion and the searchable metadata/text foundation

- Implement explicit root selection and the active OS user's file-access
  boundary. Do not scan other OS-user homes or modify originals.
- Add file discovery, metadata, source identity, hashes as appropriate,
  extraction/job status, incremental reconciliation, cancellation, restart
  recovery, and clear unsupported/inaccessible states.
- Start with document/text extraction and local SQLite structured/FTS5
  search; keep model-based extraction optional and separate.
- Implement `memory-service`-owned hourly, consistent SQLite snapshots,
  retaining only the most recent two valid backups. Validate atomic writes,
  encryption/key compatibility, corruption detection, restore, retention, and
  behavior when snapshot creation fails.

**Exit condition:** A selected corpus supports incremental document/text
indexing and local lexical/metadata queries. Edits, deletes, access loss,
restart, and cancellation are reflected without changing source files; a
tested backup restores the supported index state.

### 2. Add modality-specific extraction

Implement and validate:

1. Expand document parsing beyond the baseline text extraction to the agreed
   document formats.
2. Image metadata, OCR, and any selected visual-description capability.
3. Audio metadata and speech transcription.
4. Video metadata and frame extraction; separately decide whether audio
   tracks, subtitles, and timestamps are indexed.

Keep unsupported formats, extractor failures, partial results, and stale
content explicit. Extracted text and visual/audio descriptions are not
embeddings; each capability has its own model/runtime and privacy review.

**Exit condition:** Results identify the extractor and source version and
accurately report full, partial, failed, or unsupported extraction. The
10-second video-frame proposal has been tested against retrieval quality,
short-event recall, storage, throughput, latency, and cost before a cadence is
selected.

### 3. Evaluate and package vector generation

- Benchmark EmbeddingGemma 2 and suitable alternatives on representative
  Merka documents/images/audio/video, retrieval tasks, language coverage,
  offline packaging, license, memory, throughput, and query latency.
- Select a runtime only after validating Windows/macOS distribution and
  compatibility; the current `node-llama-cpp`/GGUF generative path does not
  establish embedding support.
- Implement the dedicated `embedding-service` only after a runtime is chosen.
  Define authenticated IPC, batching/backpressure, cancellation, readiness,
  model revision reporting, resource limits, and failure/restart behavior.
- Add `sqlite-vec` integration and record model/preprocessing provenance.
  Define re-embedding and index migration behavior before model updates.

**Exit condition:** The chosen model/runtime produces reproducible vectors
offline on supported hardware with measured quality/resource bounds and a
tested model-version/re-index path.

### 4. Complete local hybrid search and writable MCP

- Combine structured SQLite filters/aggregations, FTS5 lexical retrieval,
  semantic vector retrieval, and exact duplicate grouping by content hash.
  Measure hybrid ranking and define result provenance, snippets, pagination,
  and limits.
- Provide MCP database operations for the orchestrator that support complex
  SQL reads and writes, DML, and schema migration/DDL; do not limit this
  interface to fixed read-only search tools.
- Execute writes/migrations automatically only after `agent-core` policy
  checks pass. Keep the inference LLM behind the orchestrator; it must not
  hold a database handle or bypass policy.
- Validate SQL authorizer rules, scope confinement, parameter binding,
  transactions, resource limits, audit logging, migration validation, and
  backup freshness. Deny filesystem escape or unapproved privileged
  operations while permitting policy-approved changes to the Merka database.

**Exit condition:** Local search covers structured, lexical, semantic, and
exact-match use cases. Writes are auditable, bounded to Merka-owned database
state, and recoverable from a failed operation or migration.

### 5. Add cross-device search and Workspace UX

Route authorized, bounded search requests through `agent-core` scatter-gather.
Each node enforces its local source permissions and queries its own
`memory-service`; do not transmit whole indexes or source files. Define what
snippets/previews may cross the Tailnet, and accurately label unavailable
nodes, stale sources, and partial coverage. Add progress, cancellation,
source/result provenance, stale-index indicators, and controls to remove
selected roots and their derived data.

**Exit condition:** A user can find and inspect authorized results across
selected nodes and modalities, understand why each item matched, see partial
coverage and extraction failures, and remove indexed content without
affecting original files.

Every `memory-service` HTTP endpoint while HTTP remains part of the
implementation, and every message in the intended per-user IPC contract, must
have endpoint-level tests through its real local transport. Use isolated
SQLite/source fixtures and deterministic fake extractors/embedders for the
required suite; verify indexing, query, policy, backup/restore, cancellation,
and failure behavior. Do not add a fixed-port or public REST surface just for
testing. See [service endpoint test harnesses](service-test-harnesses.md).

## Remaining design questions

1. Which exact document, image, audio, and video formats and maximum
   sizes/durations belong in each release?
2. Which parser, OCR, ASR, and vision components meet quality, licensing,
   integrity, platform packaging, offline-use, and resource requirements?
3. Which operating systems are supported for the indexing feature after the
   initial Windows/macOS cloud-creation milestone?
4. What schema, FTS tokenizer/language behavior, vector dimensions,
   quantization, model preprocessing, and re-embedding strategy are required?
5. Which SQL/DML/DDL operations may pass policy automatically; how are
   destructive changes, migration compatibility, snapshot freshness, and
   policy failures handled?
6. Where are the two retained snapshots stored, how are encryption keys
   protected and restored, and how does the service report a corrupt or
   missing backup? Hourly cadence and two retained valid snapshots are
   selected; off-device backup is not.
7. How are hybrid ranking, near-duplicates, snippets, pagination, result
   confidence, and partial results defined?
8. Which query terms, excerpts, metadata, or previews may be sent to other
   nodes, and what is the remote query privacy/authorization contract?
9. What video sampling interval and audio-track/subtitle policy provide
   useful recall within acceptable indexing cost?

## References

- [Google: EmbeddingGemma 2](https://blog.google/innovation-and-ai/technology/developers-tools/embeddinggemma-2/)
- [Google Developers: EmbeddingGemma 2 guide](https://developers.googleblog.com/en/embeddinggemma-2-the-developer-guide/)
- [Gemma release history](https://github.com/google-gemma/docs/blob/main/docs/models/releases.md)
- [EmbeddingGemma Biomed model card](https://developers.google.cn/health-ai-developer-foundations/embeddinggemma-biomed/model-card)
