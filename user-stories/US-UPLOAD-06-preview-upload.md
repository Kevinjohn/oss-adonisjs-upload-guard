# US-UPLOAD-06 — Stage a file for preview

As an import developer, I want to show a preview so that the owner can decide whether to confirm it.

**Status:** Current
**Access:** Authorized request and configured staging disk and store
**Entry:** `guard.stage(input, rules, owner)`
**Documentation:** [Guide](../docs/guide/staging.md#stage-and-consume-inside-a-transaction)
**Source:** [upload_guard.ts](../src/upload_guard.ts)
**Coverage:** [staging.spec.ts](../tests/staging.spec.ts)

## Acceptance criteria

- Apply the [intake rules](REFERENCE.md#intake-rules). Supply nonblank `scopeId` and `actorId`. Optional `purpose` defaults to `default`. Positive `ttlSeconds` overrides `staging.defaultTtlSeconds` (900 seconds by default).
- Preview the returned `content` without consuming the record. Retain the `uploadId`, `sha256`, purpose and expiry for [confirmation](US-UPLOAD-03-confirm-upload.md). Abandoned previews expire.
- On insert failure the guard attempts disk cleanup. With an optional Lucid `trx`, rollback cleanup requires its `after` hook. Wait for commit before another worker confirms.

## User flow

```mermaid
flowchart TD
    A["Choose a file for preview"] --> B{"Accepted and staged?"}
    B -->|No| C["Correct the file or retry storage"]
    B -->|Yes| D["Review the returned preview"]
    D -->|Confirm| E["Submit the ID and digest"]
    D -->|Cancel| F["Leave the upload to expire"]
```

## Code flow

```mermaid
flowchart TD
    A["stage checks staging, owner, TTL and capacity"] --> B["parseMultipartToMemory"]
    B -->|Invalid| C["Reject before storage"]
    B -->|Valid| D["stagingKey then disk.put"]
    D -->|Stored| E["store.insert with optional trx"]
    E -->|Failure| F["Attempt disk.delete and surface errors"]
    E -->|Success| G["Register rollback cleanup if supported"]
    G --> H["Return metadata, ID, expiry and preview bytes"]
```

**Code references:** [upload_guard.ts](../src/upload_guard.ts), [lucid_staging_store.ts](../src/staging/lucid_staging_store.ts), [memory_staging_store.ts](../src/staging/memory_staging_store.ts), [fs_staging_disk.ts](../src/staging/fs_staging_disk.ts), [multipart_stream.ts](../src/multipart_stream.ts)
