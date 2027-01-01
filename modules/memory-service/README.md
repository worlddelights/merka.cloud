# Memory Service

An isolated Bun process planned to own selected-root crawling, metadata and extraction orchestration, local SQLite/FTS5/`sqlite-vec` indexing and search, and consistent hourly database backups retaining the latest two valid snapshots. Vector generation belongs to the separately planned `embedding-service`; parsing, OCR, image analysis, and transcription are separate extraction capabilities.

The initial process temporarily exposes only the shared `/health` response on `127.0.0.1:3002`; indexing, storage, backups, and search are not implemented. The intended agent-core-to-memory-service communication is per-user IPC rather than a fixed TCP port; its cross-platform transport is not yet designed. See the [media indexing and search architecture](../../docs/architecture/media-indexing-and-search.md).

Test the temporary health endpoint through an ephemeral local HTTP listener. When per-user IPC replaces it, test every request/message through the actual IPC transport using isolated databases and source fixtures. See the [service endpoint test requirements](../../docs/architecture/service-test-harnesses.md).
