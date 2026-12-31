# Decision gaps

[Transaction cleanup](../DECISIONS.md#upload-guard-architecture-decisions) depends on a transaction-aware store and the caller's commit or rollback hooks. The [memory store](../src/staging/memory_staging_store.ts) is for one process and cannot roll back a claim. A cleanup attempt can fail. The [scheduled sweep](../docs/guide/staging.md#scheduled-cleanup) is the recovery path for remaining managed files. No separate product decision is pending for these boundaries.
