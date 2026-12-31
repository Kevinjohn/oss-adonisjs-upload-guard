# Private staging

For two-step preview-and-confirm workflows, configure `staging` with `FsStagingDisk` and either
`MemoryStagingStore` (tests / single-process) or `LucidStagingStore` from
`@kevinjohn/adonisjs-upload-guard/lucid` (SQLite 3.35+ and PostgreSQL 16).

## Publish the migration

```sh
node ace configure @kevinjohn/adonisjs-upload-guard
node ace migration:run
```

## Stage and consume inside a transaction

```ts
import db from '@adonisjs/lucid/services/db'
import { FsStagingDisk, UploadGuard } from '@kevinjohn/adonisjs-upload-guard'
import { LucidStagingStore } from '@kevinjohn/adonisjs-upload-guard/lucid'

const uploadGuard = new UploadGuard({
  tempDir: '/var/app/tmp/uploads',
  staging: {
    store: new LucidStagingStore(db),
    disk: new FsStagingDisk('/var/app/storage/staged-uploads'),
    defaultTtlSeconds: 900,
  },
})

const staged = await uploadGuard.stage(ctx, csvRules, {
  scopeId: org.id,
  actorId: user.id,
  purpose: 'clients-import',
})
// Preview directly from staged.content without consuming the staged upload.

await db.transaction(async (trx) => {
  const { content } = await uploadGuard.consume({
    uploadId: staged.uploadId,
    scopeId: org.id,
    actorId: user.id,
    purpose: 'clients-import',
    expectedSha256: staged.sha256,
    trx,
  })
  // Persist inside trx; disk cleanup runs automatically after commit.
})
```

## Scheduled cleanup

Call `await uploadGuard.pruneExpired()` from a scheduled job. Expired records and their
files are removed together. A file can briefly have no visible record while an upload is
being staged or claimed. For newly staged files, orphan cleanup waits until the upload
lifetime and then the configured grace period have elapsed. Successful consumption and
rollback still remove their files directly.

Older keys retain the previous file-age rule. Upgrade cleanup workers before relying on
this protection and let existing previews finish before running an orphan sweep.
