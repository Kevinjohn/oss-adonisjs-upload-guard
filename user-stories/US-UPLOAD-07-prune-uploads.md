# US-UPLOAD-07 — Reclaim expired and abandoned uploads

As an operator, I want to schedule cleanup so that old files do not accumulate or interrupt live previews.

**Status:** Operator
**Access:** Worker sharing the staging disk and store
**Entry:** Schedule `guard.pruneExpired()`
**Documentation:** [Guide](../docs/guide/staging.md#scheduled-cleanup)
**Source:** [upload_guard.ts](../src/upload_guard.ts)
**Coverage:** [staging.spec.ts](../tests/staging.spec.ts)

## Acceptance criteria

- The store removes expired records first. Lucid repeats batches of 500. The guard attempts to remove the referenced files immediately.
- For unreferenced new keys, `orphanGraceMs` (default 60,000, zero allowed) starts from the later of modification time and encoded expiry rounded up to seconds. Legacy keys use modification time. Upgrade cleanup workers first and let legacy previews finish before sweeping.
- `expiredRemoved` counts returned expired keys. `orphansRemoved` counts successful orphan deletions. Individual deletion errors are logged for later recovery. Store or listing failures can stop the run after earlier removals.

## User flow

```mermaid
flowchart TD
    A["Start scheduled cleanup"] --> B["Remove expired entries"]
    B --> C["Keep referenced files and previews within their lifetime or grace"]
    C --> D["Review removal counts and retry file cleanup as needed"]
    B -->|Store failure| E["Check partial cleanup and retry after recovery"]
    C -->|Listing failure| E
```

## Code flow

```mermaid
flowchart TD
    A["UploadGuard.pruneExpired captures now"] --> B["store.pruneExpired"]
    B -->|Failure| X["Reject without undoing earlier removals"]
    B -->|Expired keys| H["Try disk.delete per key and log individual failures"]
    B -->|No expired keys| C
    H --> C["disk.listEntries then store.listActiveKeys"]
    C -->|Either listing fails| X
    C --> J{"Another disk entry?"}
    J -->|Yes| D{"Unreferenced and orphanAgeFrom at or before cutoff?"}
    D -->|No| E["Keep file"]
    D -->|Yes| F["Attempt disk.delete and count true results"]
    J -->|No| G["Return expiredRemoved and orphansRemoved"]
    E --> J
    F -->|Deleted or absent| J
    F -->|Error| I["Log and continue scanning"]
    I --> J
```

**Code references:** [upload_guard.ts](../src/upload_guard.ts), [lucid_staging_store.ts](../src/staging/lucid_staging_store.ts), [memory_staging_store.ts](../src/staging/memory_staging_store.ts), [fs_staging_disk.ts](../src/staging/fs_staging_disk.ts)
