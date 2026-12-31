# US-UPLOAD-03 — Consume a staged upload once

As an import developer, I want to confirm the exact file previewed so that a retry cannot apply it twice.

**Status:** Current
**Access:** Authorized owner with the preview digest and matching scope, actor and purpose
**Entry:** `guard.consume(input)`
**Documentation:** [Guide](../docs/guide/staging.md#stage-and-consume-inside-a-transaction)
**Source:** [upload_guard.ts](../src/upload_guard.ts)
**Coverage:** [staging.spec.ts](../tests/staging.spec.ts)

## Acceptance criteria

- Supply `uploadId`, `scopeId`, `actorId` and `expectedSha256`. Use the [staged preview](US-UPLOAD-06-preview-upload.md) and its `purpose` (default `default`). Missing, expired, wrong-owner and previously claimed entries are unavailable.
- The store claims before verification. Both the recorded digest and a fresh SHA-256 of disk bytes must match. A missing blob is unavailable. A digest mismatch rejects the import.
- Outside a transaction the claim is spent even on a later failure. A mismatch attempts immediate deletion. Request another upload if needed. With Lucid, pass `trx` and propagate failure to roll back the claim. Save business changes in that transaction.
- Success returns `record` and `content`. File deletion is attempted at once or after commit when `trx.after` is available. A deletion failure is logged.

## User flow

```mermaid
flowchart TD
    A["Confirm the preview"] --> B{"Still available to this owner?"}
    B -->|No| C["Request a fresh upload"]
    B -->|Yes| D{"Bytes match the preview?"}
    D -->|No| E["Stop and roll back transactional work"]
    E --> C
    D -->|Yes| F["Apply the import and commit"]
    F -->|Rolled back| G["Retry only if the claim was restored"]
```

## Code flow

```mermaid
flowchart TD
    A["UploadGuard.consume validates ownership inputs and takes a slot"] --> B["consumeOnce claims an unexpired matching record"]
    B -->|None| C["E_STAGED_UPLOAD_UNAVAILABLE"]
    B -->|Claimed| D{"digestsMatch on stored hash?"}
    D -->|No| E["Without trx attempt deletion, then throw digest mismatch"]
    D -->|Yes| F["disk.get"]
    F -->|Missing| C
    F -->|Found| G{"Live SHA-256 matches?"}
    G -->|No| E
    G -->|Yes| H["deleteNowOrAfterCommit then return record and content"]
    H -->|Lucid commit| I["Attempt file removal"]
    H -->|Lucid rollback| J["Claim restored and file retained"]
```

**Code references:** [upload_guard.ts](../src/upload_guard.ts), [lucid_staging_store.ts](../src/staging/lucid_staging_store.ts), [memory_staging_store.ts](../src/staging/memory_staging_store.ts), [fs_staging_disk.ts](../src/staging/fs_staging_disk.ts)
