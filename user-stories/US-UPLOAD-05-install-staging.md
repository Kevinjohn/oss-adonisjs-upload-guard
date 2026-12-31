# US-UPLOAD-05 — Publish the Lucid staging migration

As an operator, I want to install staging storage once so that workers can share pending previews.

**Status:** Operator
**Access:** Host with Lucid, migration access and a writable application root
**Entry:** `node ace configure @kevinjohn/adonisjs-upload-guard` then `node ace migration:run`
**Documentation:** [Guide](../docs/guide/staging.md#publish-the-migration)
**Source:** [configure.ts](../configure.ts)
**Coverage:** [staging.spec.ts](../tests/staging.spec.ts)

## Acceptance criteria

- Configure publishes a timestamped migration unless a regular `_create_staged_uploads_table.ts` suffix match already exists. Review a matching non-file before retrying.
- A held `.upload-guard-configure.lock` refuses publication. Wait for the other command. Remove a stale empty lock directory only after confirming the publisher stopped.
- Run migrations separately and configure `LucidStagingStore` from the optional `/lucid` entry with a private `FsStagingDisk` shared by the workers.

## User flow

```mermaid
flowchart TD
    A["Run configure"] -->|Busy| B["Wait or verify a stale lock"]
    B --> A
    A -->|Migration present or published| C["Run migrations"]
    C --> D["Connect the store and private disk"]
```

## Code flow

```mermaid
flowchart TD
    A["configure attempts mkdir for lock"] -->|Busy| B["Refuse competing publication"]
    A -->|Acquired| C["publishStagedUploadsMigration calls hasStagedUploadsMigration"]
    C -->|Regular match| D["Skip publication"]
    C -->|Missing| E["makeUsingStub writes migration"]
    C -->|Non-file or error| F["Record failure"]
    D --> G["Attempt rmdir and report outcome"]
    E --> G
    F --> G
    G -->|Success| H["Host runs Lucid migrations separately"]
```

**Code references:** [configure.ts](../configure.ts), [create_staged_uploads_table.stub](../stubs/make/migration/create_staged_uploads_table.stub), [lucid_staging_store.ts](../src/staging/lucid_staging_store.ts)
