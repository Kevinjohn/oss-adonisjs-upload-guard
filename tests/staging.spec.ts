import { randomUUID } from 'node:crypto'
import { mkdir, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import {
  E_STAGED_UPLOAD_DIGEST_MISMATCH,
  E_STAGED_UPLOAD_INVALID_KEY,
  E_STAGED_UPLOAD_UNAVAILABLE,
  FsStagingDisk,
  MemoryStagingStore,
  UploadGuard,
  configure,
  type UploadRules,
} from '../index.ts'
import { LucidStagingStore } from '../src/staging/lucid_staging_store.ts'
import { createTestDatabase, makeMultipartRequest } from './helpers.ts'

const csvRules: UploadRules = {
  field: 'file',
  maxBytes: 1024 * 1024,
  allowedFormats: ['csv-utf8'],
  allowedExtensions: ['csv'],
}

test.group('Staging: Memory, FsStagingDisk, Lucid SQLite/PG & configure', () => {
  test('two-step stage returns content for preview, binds scope/actor/purpose/digest and enforces single use', async ({
    assert,
    fs,
  }) => {
    let now = new Date('2026-12-25T12:00:00.000Z')
    const disk = new FsStagingDisk(join(fs.basePath, 'staged'))
    const store = new MemoryStagingStore()
    const guard = new UploadGuard({
      tempDir: join(fs.basePath, 'tmp'),
      now: () => now,
      staging: { store, disk, defaultTtlSeconds: 600, orphanGraceMs: 60_000 },
    })

    const csv = 'name,email\nAda,ada@example.com\n'
    const staged = await guard.stage(
      makeMultipartRequest([{ name: 'file', filename: 'clients.csv', body: csv }]),
      csvRules,
      { scopeId: 'org-1', actorId: 'user-1', purpose: 'agency-import' }
    )

    assert.equal(staged.purpose, 'agency-import')
    assert.equal(staged.content.toString('utf8'), csv)

    // Wrong purpose, wrong actor, wrong scope all return uniform 404.
    for (const bad of [
      { scopeId: 'org-1', actorId: 'user-1', purpose: 'avatar-upload' },
      { scopeId: 'org-1', actorId: 'user-2', purpose: 'agency-import' },
      { scopeId: 'org-2', actorId: 'user-1', purpose: 'agency-import' },
    ]) {
      await assert.rejects(
        () => guard.consume({ uploadId: staged.uploadId, expectedSha256: staged.sha256, ...bad }),
        E_STAGED_UPLOAD_UNAVAILABLE
      )
    }

    // Valid consume succeeds once and removes the blob.
    const consumed = await guard.consume({
      uploadId: staged.uploadId,
      scopeId: 'org-1',
      actorId: 'user-1',
      purpose: 'agency-import',
      expectedSha256: staged.sha256,
    })
    assert.equal(consumed.content.toString('utf8'), csv)
    assert.isNull(await disk.get(consumed.record.storageKey))

    // Replay returns 404.
    await assert.rejects(
      () =>
        guard.consume({
          uploadId: staged.uploadId,
          scopeId: 'org-1',
          actorId: 'user-1',
          purpose: 'agency-import',
          expectedSha256: staged.sha256,
        }),
      E_STAGED_UPLOAD_UNAVAILABLE
    )

    // Digest mismatch returns 409 and removes blob when non-transactional.
    const staged2 = await guard.stage(
      makeMultipartRequest([{ name: 'file', filename: 'clients.csv', body: csv }]),
      csvRules,
      { scopeId: 'org-1', actorId: 'user-1' }
    )
    await assert.rejects(
      () =>
        guard.consume({
          uploadId: staged2.uploadId,
          scopeId: 'org-1',
          actorId: 'user-1',
          expectedSha256: '0'.repeat(64),
        }),
      E_STAGED_UPLOAD_DIGEST_MISMATCH
    )
    assert.deepEqual(await disk.listEntries(), [])

    // Expiry boundary: expiresAt === now is expired and pruned.
    const staged3 = await guard.stage(
      makeMultipartRequest([{ name: 'file', filename: 'clients.csv', body: csv }]),
      csvRules,
      { scopeId: 'org-1', actorId: 'user-1', ttlSeconds: 60 }
    )
    now = new Date('2026-12-25T12:01:00.000Z')
    const stats = await guard.pruneExpired()
    assert.equal(stats.expiredRemoved, 1)
    assert.equal(stats.orphansRemoved, 0)
    await assert.rejects(
      () =>
        guard.consume({
          uploadId: staged3.uploadId,
          scopeId: 'org-1',
          actorId: 'user-1',
          expectedSha256: staged3.sha256,
        }),
      E_STAGED_UPLOAD_UNAVAILABLE
    )
  })

  test('FsStagingDisk isolates managed keys, refuses symlinks and never sweeps unrelated files', async ({
    assert,
    fs,
  }) => {
    const stagedDir = join(fs.basePath, 'staged')
    const disk = new FsStagingDisk(stagedDir)
    assert.throws(() => new FsStagingDisk('  '), InvalidArgumentsException)

    // Rejects invalid/unmanaged storage keys.
    await assert.rejects(
      () => disk.put('arbitrary_name', Buffer.from('x')),
      E_STAGED_UPLOAD_INVALID_KEY
    )
    await assert.rejects(() => disk.get('../secret'), E_STAGED_UPLOAD_INVALID_KEY)
    await assert.rejects(() => disk.delete('not_managed'), E_STAGED_UPLOAD_INVALID_KEY)

    const validKey = `staged_${randomUUID().replaceAll('-', '')}`
    const orphanKey = `staged_${randomUUID().replaceAll('-', '')}`
    await disk.put(validKey, Buffer.from('hello'))
    await disk.put(orphanKey, Buffer.from('orphan'))

    // Verify 0o700 dir and 0o600 file permissions.
    const dirStat = await stat(stagedDir)
    const fileStat = await stat(join(stagedDir, validKey))
    assert.equal(dirStat.mode & 0o777, 0o700)
    assert.equal(fileStat.mode & 0o777, 0o600)

    // Place an unrelated user file AND a symlink with a managed name in stagedDir.
    const unrelatedPath = join(stagedDir, 'important_backup.txt')
    await writeFile(unrelatedPath, 'do not delete me', 'utf8')
    const symlinkKey = `staged_${randomUUID().replaceAll('-', '')}`
    await symlink(unrelatedPath, join(stagedDir, symlinkKey))

    // get() refuses symlinks via O_NOFOLLOW (ELOOP).
    await assert.rejects(() => disk.get(symlinkKey))

    // Backdate orphanKey past grace window and run pruneExpired.
    const oldTime = new Date(Date.now() - 120_000)
    await utimes(join(stagedDir, orphanKey), oldTime, oldTime)

    const store = new MemoryStagingStore()
    await store.insert({
      id: randomUUID(),
      scopeId: 'org-1',
      actorId: 'user-1',
      purpose: 'default',
      storageKey: validKey,
      filename: 'a.csv',
      detectedFormat: 'csv-utf8',
      sizeBytes: 5,
      sha256: 'a'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    })

    const guard = new UploadGuard({
      tempDir: join(fs.basePath, 'tmp'),
      staging: { store, disk, orphanGraceMs: 60_000 },
    })
    const swept = await guard.pruneExpired()
    assert.equal(swept.orphansRemoved, 1)

    // Unrelated file is untouched, symlink was NOT followed/deleted, validKey remains, orphanKey is gone.
    assert.isNotNull(await stat(unrelatedPath))
    assert.isNotNull(await disk.get(validKey))
    assert.isNull(await disk.get(orphanKey))
    assert.isFalse(await disk.delete(orphanKey))
    assert.isTrue(await disk.delete(validKey))
  })

  test('scheduled cleanup preserves a preview while confirmation reads the file', async ({
    assert,
    fs,
  }) => {
    const { db, cleanup } = await createTestDatabase()
    try {
      const root = join(fs.basePath, 'preview')
      const tempDir = join(fs.basePath, 'tmp')
      let time = Date.now()
      const now = () => new Date(time)
      const sweeper = new UploadGuard({
        tempDir,
        now,
        staging: { store: new LucidStagingStore(db), disk: new FsStagingDisk(root) },
      })
      class PreviewDisk extends FsStagingDisk {
        override async get(key: string) {
          // A separate maintenance worker runs between the single-use claim and the read.
          await sweeper.pruneExpired()
          return super.get(key)
        }
      }
      const guard = new UploadGuard({
        tempDir,
        now,
        staging: { store: new LucidStagingStore(db), disk: new PreviewDisk(root) },
      })
      const owner = { scopeId: 'company', actorId: 'staff' }
      const csv = 'name\nAda\n'
      const preview = await guard.stage(
        makeMultipartRequest([{ name: 'file', filename: 'clients.csv', body: csv }]),
        csvRules,
        owner
      )
      time += 120_000
      const input = { ...owner, uploadId: preview.uploadId, expectedSha256: preview.sha256 }
      const result = await guard.consume(input)
      assert.equal(result.content.toString(), csv)
      await assert.rejects(() => guard.consume(input), E_STAGED_UPLOAD_UNAVAILABLE)
      assert.deepEqual(await new FsStagingDisk(root).listEntries(), [])
    } finally {
      await cleanup()
    }
  })

  test('a pending insert survives cleanup and an abandoned file is eventually swept', async ({
    assert,
    fs,
  }) => {
    const disk = new FsStagingDisk(join(fs.basePath, 'pending'))
    const store = new MemoryStagingStore()
    let time = Date.now()
    const config = {
      tempDir: join(fs.basePath, 'tmp'),
      now: () => new Date(time),
      staging: { store, disk },
    }
    const guard = new UploadGuard(config)
    const sweeper = new UploadGuard(config)
    const insert = store.insert.bind(store)
    store.insert = async (record) => {
      time += 65_000
      const stats = await sweeper.pruneExpired()
      assert.equal(stats.orphansRemoved, 0)
      await insert(record)
    }
    const owner = { scopeId: 'company', actorId: 'staff', purpose: 'import' }
    const preview = await guard.stage(
      makeMultipartRequest([{ name: 'file', filename: 'clients.csv', body: 'name\nAda\n' }]),
      csvRules,
      { ...owner, ttlSeconds: 120 }
    )
    // Simulate a worker stopping after the claim and before file deletion.
    await store.consumeOnce({ ...owner, id: preview.uploadId, now: config.now().toISOString() })
    time += 120_000
    assert.deepEqual(await sweeper.pruneExpired(), { expiredRemoved: 0, orphansRemoved: 1 })
    assert.deepEqual(await disk.listEntries(), [])
  })

  test('LucidStagingStore preserves row & disk blob on trx rollback and removes both on commit', async ({
    assert,
    fs,
  }) => {
    const { db, cleanup } = await createTestDatabase()
    try {
      const store = new LucidStagingStore(db)
      const disk = new FsStagingDisk(join(fs.basePath, 'lucid-staged'))
      const now = new Date('2026-12-25T12:00:00.000Z')
      const guard = new UploadGuard({
        tempDir: join(fs.basePath, 'tmp'),
        now: () => now,
        staging: { store, disk },
      })

      assert.throws(() => new LucidStagingStore(db, 'bad;table'), InvalidArgumentsException)

      // 1. Stage inside a transaction that ROLLS BACK -> both DB row and disk blob are cleaned up!
      await assert.rejects(async () => {
        await db.transaction(async (trx) => {
          await guard.stage(
            makeMultipartRequest([{ name: 'file', filename: 'rolled.csv', body: 'a\n1\n' }]),
            csvRules,
            { scopeId: 'org-1', actorId: 'user-1', trx }
          )
          throw new Error('Abort stage trx')
        })
      }, 'Abort stage trx')
      assert.deepEqual(await disk.listEntries(), [])
      const remainingKeys = await store.listActiveKeys()
      assert.equal(remainingKeys.size, 0)

      // 2. Stage normally, then consume inside a transaction that ROLLS BACK -> BOTH DB row AND disk blob survive!
      const staged = await guard.stage(
        makeMultipartRequest([{ name: 'file', filename: 'retry.csv', body: 'name\nAda\n' }]),
        csvRules,
        { scopeId: 'org-1', actorId: 'user-1', purpose: 'import' }
      )

      await assert.rejects(async () => {
        await db.transaction(async (trx) => {
          const consumed = await guard.consume({
            uploadId: staged.uploadId,
            scopeId: 'org-1',
            actorId: 'user-1',
            purpose: 'import',
            expectedSha256: staged.sha256,
            trx,
          })
          assert.equal(consumed.content.toString('utf8'), 'name\nAda\n')
          throw new Error('Downstream insert failed')
        })
      }, 'Downstream insert failed')

      // Retry consume in a committing transaction -> SUCCEEDS and deletes blob AFTER commit!
      let consumedKey = ''
      await db.transaction(async (trx) => {
        const consumed = await guard.consume({
          uploadId: staged.uploadId,
          scopeId: 'org-1',
          actorId: 'user-1',
          purpose: 'import',
          expectedSha256: staged.sha256,
          trx,
        })
        consumedKey = consumed.record.storageKey
        assert.equal(consumed.content.toString('utf8'), 'name\nAda\n')
        // While trx is still uncommitted, the disk blob has NOT been deleted yet!
        assert.isNotNull(await disk.get(consumedKey))
      })
      // Once committed, the post-commit hook deleted the disk blob!
      assert.isNull(await disk.get(consumedKey))
      const afterCommitKeys = await store.listActiveKeys()
      assert.equal(afterCommitKeys.size, 0)
    } finally {
      await cleanup()
    }
  })

  test('LucidStagingStore handles concurrent consumeOnce and batches >500 expired rows cleanly', async ({
    assert,
  }) => {
    const { db, cleanup } = await createTestDatabase()
    try {
      const store = new LucidStagingStore(db)
      const id = randomUUID()
      await store.insert({
        id,
        scopeId: 'org-1',
        actorId: 'user-1',
        purpose: 'race',
        storageKey: `staged_${randomUUID().replaceAll('-', '')}`,
        filename: 'race.csv',
        detectedFormat: 'csv-utf8',
        sizeBytes: 4,
        sha256: 'b'.repeat(64),
        expiresAt: '2026-12-25T13:00:00.000Z',
        createdAt: '2026-12-25T12:00:00.000Z',
      })

      const [a, b] = await Promise.all([
        store.consumeOnce({
          id,
          scopeId: 'org-1',
          actorId: 'user-1',
          purpose: 'race',
          now: '2026-12-25T12:30:00.000Z',
        }),
        store.consumeOnce({
          id,
          scopeId: 'org-1',
          actorId: 'user-1',
          purpose: 'race',
          now: '2026-12-25T12:30:00.000Z',
        }),
      ])
      assert.equal([a, b].filter(Boolean).length, 1)

      // Insert 550 expired rows (> PRUNE_BATCH_SIZE=500) and prune in batches without hitting bind limits.
      for (let i = 0; i < 550; i++) {
        await store.insert({
          id: randomUUID(),
          scopeId: 'org-1',
          actorId: 'user-1',
          purpose: 'batch',
          storageKey: `staged_${randomUUID().replaceAll('-', '')}`,
          filename: `f${i}.csv`,
          detectedFormat: 'csv-utf8',
          sizeBytes: 1,
          sha256: 'c'.repeat(64),
          expiresAt: '2026-12-25T11:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
        })
      }
      const pruned = await store.pruneExpired('2026-12-25T12:00:00.000Z')
      assert.equal(pruned.length, 550)
      const remainingKeys = await store.listActiveKeys()
      assert.equal(remainingKeys.size, 0)
    } finally {
      await cleanup()
    }
  })

  test('throws RuntimeException when staging methods are called without staging configured', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })
    await assert.rejects(
      () =>
        guard.stage(
          makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }]),
          csvRules,
          { scopeId: 'org', actorId: 'user' }
        ),
      RuntimeException
    )
    await assert.rejects(
      () =>
        guard.consume({
          uploadId: 'id',
          scopeId: 'org',
          actorId: 'user',
          expectedSha256: '0'.repeat(64),
        }),
      RuntimeException
    )
    await assert.rejects(() => guard.pruneExpired(), RuntimeException)
  })

  test('configure publishes the staged_uploads migration once and guards against concurrent locks', async ({
    assert,
    fs,
  }) => {
    await fs.mkdir('database/migrations')
    const migrationsPath = join(fs.basePath, 'database/migrations')
    const infos: string[] = []
    let publishedFiles = 0

    const mockCommand = {
      app: {
        migrationsPath: () => migrationsPath,
        makePath: (...parts: string[]) => join(fs.basePath, ...parts),
      },
      logger: {
        info(msg: string) {
          infos.push(msg)
        },
      },
      async createCodemods() {
        return {
          async makeUsingStub(
            _root: string,
            _stub: string,
            data: { migration: { filename: string } }
          ) {
            publishedFiles += 1
            await writeFile(
              join(migrationsPath, data.migration.filename),
              'export default class {}'
            )
          },
        }
      },
    }

    await configure(mockCommand as never)
    assert.equal(publishedFiles, 1)
    const migrationFiles = await readdir(migrationsPath)
    assert.equal(migrationFiles.length, 1)

    // Second run is idempotent and skips publishing.
    await configure(mockCommand as never)
    assert.equal(publishedFiles, 1)
    assert.include(infos[0], 'already exists')

    // Lock contention raises RuntimeException.
    await mkdir(join(fs.basePath, '.upload-guard-configure.lock'))
    await assert.rejects(() => configure(mockCommand as never), RuntimeException)

    // Non-existent migrations directory works cleanly (handles ENOENT), and non-file matching suffix fails.
    const freshRoot = join(fs.basePath, 'fresh-app')
    await mkdir(freshRoot, { recursive: true })
    const freshMigrations = join(freshRoot, 'database', 'migrations')
    await configure({
      app: {
        migrationsPath: () => freshMigrations,
        makePath: (...parts: string[]) => join(freshRoot, ...parts),
      },
      logger: { info() {} },
      async createCodemods() {
        return {
          async makeUsingStub() {
            await mkdir(freshMigrations, { recursive: true })
            await mkdir(join(freshMigrations, '123_create_staged_uploads_table.ts'))
          },
        }
      },
    } as never)
    await assert.rejects(
      () =>
        configure({
          app: {
            migrationsPath: () => freshMigrations,
            makePath: (...parts: string[]) => join(freshRoot, ...parts),
          },
          logger: { info() {} },
          async createCodemods() {
            return { async makeUsingStub() {} }
          },
        } as never),
      RuntimeException
    )
  })

  test('handles stage insert rollback, missing/tampered staged blobs and invalid owner inputs', async ({
    assert,
    fs,
  }) => {
    const disk = new FsStagingDisk(join(fs.basePath, 'edge-staged'))
    // Missing rootDir returns empty listEntries cleanly.
    assert.deepEqual(await disk.listEntries(), [])

    const store = new MemoryStagingStore()
    const failingStore = {
      async insert() {
        throw new Error('DB insert down')
      },
      consumeOnce: store.consumeOnce.bind(store),
      pruneExpired: store.pruneExpired.bind(store),
      listActiveKeys: store.listActiveKeys.bind(store),
    }

    const failingGuard = new UploadGuard({
      tempDir: join(fs.basePath, 'tmp'),
      staging: { store: failingStore, disk },
    })

    // Insert failure cleans up disk blob and rethrows original error.
    await assert.rejects(
      () =>
        failingGuard.stage(
          makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }]),
          csvRules,
          { scopeId: 'org', actorId: 'user' }
        ),
      'DB insert down'
    )
    assert.deepEqual(await disk.listEntries(), [])

    // When both insert AND rollback disk delete fail, surfaces AggregateError (PKG-49).
    const brokenDiskGuard = new UploadGuard({
      tempDir: join(fs.basePath, 'tmp'),
      staging: {
        store: failingStore,
        disk: {
          async put() {},
          async get() {
            return null
          },
          async delete() {
            throw new Error('Disk unreachable')
          },
          async listEntries() {
            return [{ key: `staged_${randomUUID().replaceAll('-', '')}`, modifiedAtMs: 0 }]
          },
        },
      },
    })
    await assert.rejects(
      () =>
        brokenDiskGuard.stage(
          makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }]),
          csvRules,
          { scopeId: 'org', actorId: 'user' }
        ),
      AggregateError
    )
    // pruneExpired logs and continues when disk.delete throws on orphan/expired blobs.
    const sweptWithDiskFailure = await brokenDiskGuard.pruneExpired()
    assert.equal(sweptWithDiskFailure.orphansRemoved, 0)

    // Blank scopeId throws InvalidArgumentsException.
    await assert.rejects(
      () =>
        failingGuard.stage(
          makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }]),
          csvRules,
          { scopeId: '   ', actorId: 'user' }
        ),
      InvalidArgumentsException
    )

    // Missing disk blob on consume returns 404; tampered disk blob returns 409.
    const guard = new UploadGuard({
      tempDir: join(fs.basePath, 'tmp'),
      staging: { store, disk },
    })
    const stagedMissing = await guard.stage(
      makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }]),
      csvRules,
      { scopeId: 'org', actorId: 'user' }
    )
    const [missingEntry] = await disk.listEntries()
    await disk.delete(missingEntry.key)
    await assert.rejects(
      () =>
        guard.consume({
          uploadId: stagedMissing.uploadId,
          scopeId: 'org',
          actorId: 'user',
          expectedSha256: stagedMissing.sha256,
        }),
      E_STAGED_UPLOAD_UNAVAILABLE
    )

    const stagedTampered = await guard.stage(
      makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }]),
      csvRules,
      { scopeId: 'org', actorId: 'user' }
    )
    const [tamperedEntry] = await disk.listEntries()
    await writeFile(join(fs.basePath, 'edge-staged', tamperedEntry.key), 'TAMPERED', 'utf8')
    await assert.rejects(
      () =>
        guard.consume({
          uploadId: stagedTampered.uploadId,
          scopeId: 'org',
          actorId: 'user',
          expectedSha256: stagedTampered.sha256,
        }),
      E_STAGED_UPLOAD_DIGEST_MISMATCH
    )
  })
})
