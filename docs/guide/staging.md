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
  // Persist inside trx. Disk cleanup is attempted after commit.
})
```

The store claims the unexpired record for the upload, scope, actor and purpose before the
guard checks the stored digest and the file bytes against `expectedSha256`. Let errors propagate
out of the Lucid transaction to restore the claim on rollback. On success the guard schedules
file deletion after commit. Without a transaction, verification can fail after the claim is
spent. Request another upload in that case. The memory store cannot roll back a claim.

If you pass a transaction to `stage()` itself, the guard registers a file deletion attempt
on rollback when the transaction supports `after('rollback')`. Wait for staging to commit
before confirming the preview in another worker.

## Scheduled cleanup

Schedule `await uploadGuard.pruneExpired()`. The store removes expired metadata first.
The guard attempts to delete each corresponding file. If deletion fails, a later orphan sweep
can retry. Enable `NODE_DEBUG=kevinjohn:upload-guard` to see these errors. `expiredRemoved` counts expired records returned
by the store. `orphansRemoved` counts successful orphan file deletions.

A file can briefly have no visible record while an upload is being staged or claimed. For new
keys the orphan grace period starts at the later of the modification time and the encoded expiry.
The guard rounds the expiry up to a whole second when it creates the key.

Older keys retain the previous file-age rule. Upgrade cleanup workers before relying on
this protection and let existing previews finish before running an orphan sweep.
