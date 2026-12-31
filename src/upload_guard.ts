import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { debug } from './debug.ts'
import {
  E_STAGED_UPLOAD_DIGEST_MISMATCH,
  E_STAGED_UPLOAD_UNAVAILABLE,
  E_UPLOAD_TOO_MANY_CONCURRENT,
} from './errors.ts'
import { parseMultipartToMemory, parseMultipartToTempFile } from './multipart_stream.ts'
import type {
  ConsumeStagedInput,
  ConsumedUploadResult,
  HttpContextLike,
  MemoryUploadResult,
  MultipartRequestLike,
  StageOwnerInput,
  StagedUploadRecord,
  StagedUploadSummary,
  StagingTransactionLike,
  TempFileUploadResult,
  UploadGuardConfig,
  UploadRules,
} from './types.ts'

const DEFAULT_MAX_CONCURRENT = 4
const DEFAULT_TTL_SECONDS = 900
const DEFAULT_ORPHAN_GRACE_MS = 60_000
const DEFAULT_PURPOSE = 'default'

// Keep the managed 32-hex namespace. The marker occupies the version nibble of
// older UUIDv4 keys, so a separate cleanup worker can distinguish the two layouts.
function stagingKey(expiresAt: Date): string {
  const expiry = Math.max(0, Math.ceil(expiresAt.getTime() / 1000))
    .toString(16)
    .padStart(12, '0')
  return `staged_${expiry}8${randomBytes(10).toString('hex').slice(1)}`
}

function orphanAgeFrom(key: string, modifiedAtMs: number): number {
  const match = /^staged_([0-9a-f]{12})8[0-9a-f]{19}$/.exec(key)
  return match ? Math.max(modifiedAtMs, Number.parseInt(match[1], 16) * 1000) : modifiedAtMs
}

function isHttpContext(input: MultipartRequestLike | HttpContextLike): input is HttpContextLike {
  return 'request' in input && typeof input.request === 'object' && input.request !== null
}

function unwrapRequest(input: MultipartRequestLike | HttpContextLike): MultipartRequestLike {
  return isHttpContext(input) ? input.request.request : input
}

function digestsMatch(left: string, right: string): boolean {
  const a = Buffer.from(left.toLowerCase(), 'utf8')
  const b = Buffer.from(right.toLowerCase(), 'utf8')
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}

function assertPositiveSafeInteger(value: number, name: string, min = 1): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new InvalidArgumentsException(`Invalid ${name}: expected a safe integer >= ${min}.`)
  }
  return value
}

function assertNonEmptyString(value: string, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidArgumentsException(`Invalid ${name}: expected a non-empty string.`)
  }
  return value.trim()
}

/**
 * Validates and returns an `UploadGuardConfig` object.
 *
 * @example
 * ```ts
 * import { defineConfig } from '@kevinjohn/adonisjs-upload-guard'
 *
 * export default defineConfig({
 *   tempDir: '/var/app/tmp/uploads',
 *   maxConcurrentUploads: 4,
 * })
 * ```
 */
export function defineConfig<TTransaction extends StagingTransactionLike = StagingTransactionLike>(
  config: UploadGuardConfig<TTransaction>
): UploadGuardConfig<TTransaction> {
  if (typeof config.tempDir !== 'string' || config.tempDir.trim().length === 0) {
    throw new InvalidArgumentsException('UploadGuard config.tempDir must be a non-empty path.')
  }
  const maxConcurrent = config.maxConcurrentUploads ?? DEFAULT_MAX_CONCURRENT
  assertPositiveSafeInteger(maxConcurrent, 'config.maxConcurrentUploads', 1)

  if (config.staging) {
    if (config.staging.defaultTtlSeconds !== undefined) {
      assertPositiveSafeInteger(
        config.staging.defaultTtlSeconds,
        'config.staging.defaultTtlSeconds',
        1
      )
    }
    if (config.staging.orphanGraceMs !== undefined) {
      assertPositiveSafeInteger(config.staging.orphanGraceMs, 'config.staging.orphanGraceMs', 0)
    }
  }
  return config
}

/**
 * Verifies that AdonisJS's global `@adonisjs/bodyparser` multipart `autoProcess` is disabled so
 * unauthenticated requests can never buffer files to `/tmp` before route middleware runs.
 * Throws `RuntimeException` when `autoProcess !== false`.
 *
 * @example
 * ```ts
 * import bodyParserConfig from '#config/bodyparser'
 * import { assertBodyParserSafe } from '@kevinjohn/adonisjs-upload-guard'
 *
 * assertBodyParserSafe(bodyParserConfig)
 * ```
 */
export function assertBodyParserSafe(bodyParserConfig: {
  multipart?: { autoProcess?: boolean | readonly string[] }
}): void {
  if (bodyParserConfig.multipart?.autoProcess !== false) {
    throw new RuntimeException(
      'Set bodyparser.multipart.autoProcess = false when using UploadGuard so files are never buffered before authentication.'
    )
  }
}

/**
 * Post-auth bounded multipart intake guard with concurrency control, full-stream UTF-8 &
 * magic-byte verification, private temporary files and optional digest-bound
 * single-use private staging.
 *
 * @example
 * ```ts
 * import { UploadGuard } from '@kevinjohn/adonisjs-upload-guard'
 *
 * const uploadGuard = new UploadGuard({ tempDir: '/var/app/tmp/uploads' })
 * const upload = await uploadGuard.readSingle(ctx, {
 *   field: 'file',
 *   maxBytes: 2 * 1024 * 1024,
 *   allowedFormats: ['csv-utf8'],
 *   allowedExtensions: ['csv'],
 * })
 * ```
 */
export class UploadGuard<TTransaction extends StagingTransactionLike = StagingTransactionLike> {
  #config: UploadGuardConfig<TTransaction>
  #maxConcurrent: number
  #inFlight = 0
  #now: () => Date

  constructor(config: UploadGuardConfig<TTransaction>) {
    this.#config = defineConfig(config)
    this.#maxConcurrent = config.maxConcurrentUploads ?? DEFAULT_MAX_CONCURRENT
    this.#now = config.now ?? (() => new Date())
  }

  async #withConcurrencySlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.#inFlight >= this.#maxConcurrent) {
      debug('rejecting upload because %d/%d slots are busy', this.#inFlight, this.#maxConcurrent)
      throw new E_UPLOAD_TOO_MANY_CONCURRENT()
    }
    this.#inFlight += 1
    try {
      return await task()
    } finally {
      this.#inFlight -= 1
    }
  }

  /**
   * Reads and verifies a single uploaded file into memory after auth and rate limiting.
   *
   * @example
   * ```ts
   * const upload = await uploadGuard.readSingle(ctx, {
   *   field: 'file',
   *   maxBytes: 1024 * 1024,
   *   allowedFormats: ['csv-utf8'],
   * })
   * ```
   */
  async readSingle(
    input: MultipartRequestLike | HttpContextLike,
    rules: UploadRules
  ): Promise<MemoryUploadResult> {
    return this.#withConcurrencySlot(() => parseMultipartToMemory(unwrapRequest(input), rules))
  }

  /**
   * Streams and verifies a single uploaded file directly to a private `0o600` temp file without
   * buffering the body in RAM, runs `callback` with the handle, and attempts to unlink the temp
   * file when `callback` settles or throws. Cleanup errors are surfaced. If the callback also
   * failed, both errors are reported in an `AggregateError`.
   *
   * @example
   * ```ts
   * const rows = await uploadGuard.withTempFile(ctx, rules, async (upload) => {
   *   return processFile(upload.tmpPath)
   * })
   * ```
   */
  async withTempFile<T>(
    input: MultipartRequestLike | HttpContextLike,
    rules: UploadRules,
    callback: (upload: TempFileUploadResult) => Promise<T>
  ): Promise<T> {
    return this.#withConcurrencySlot(async () => {
      const upload = await parseMultipartToTempFile(
        unwrapRequest(input),
        rules,
        this.#config.tempDir
      )
      // Capture tmpPath privately so callback mutations cannot redirect unlink().
      const privateTmpPath = upload.tmpPath
      const frozenUpload = Object.freeze({ ...upload, tmpPath: privateTmpPath })
      let workError: unknown
      let workFailed = false
      let result!: T
      try {
        result = await callback(frozenUpload)
      } catch (error) {
        workError = error
        workFailed = true
      }

      let cleanupError: unknown
      try {
        await unlink(privateTmpPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          cleanupError = error
          debug('temp file unlink failed for %s: %s', privateTmpPath, String(error))
        }
      }

      if (workFailed && cleanupError) {
        throw new AggregateError(
          [workError, cleanupError],
          'Upload callback failed and temporary file cleanup also failed.'
        )
      }
      if (workFailed) throw workError
      if (cleanupError) throw cleanupError
      return result
    })
  }

  /**
   * Validates a single uploaded file, writes it to the private staging disk and records its
   * digest- and purpose-bound metadata in the staging store. Returns the verified `content`
   * buffer alongside `uploadId` and `sha256` so callers can run a dry-run preview immediately.
   *
   * If `owner.trx` supports `after('rollback')`, the guard registers a callback that attempts
   * to delete the staged file on rollback. A failed deletion can leave an orphan for pruning.
   *
   * @example
   * ```ts
   * const staged = await uploadGuard.stage(ctx, rules, {
   *   scopeId: org.id,
   *   actorId: user.id,
   *   purpose: 'agency-import',
   * })
   * ```
   */
  async stage(
    input: MultipartRequestLike | HttpContextLike,
    rules: UploadRules,
    owner: StageOwnerInput<TTransaction>
  ): Promise<StagedUploadSummary> {
    const staging = this.#config.staging
    if (!staging) {
      throw new RuntimeException('UploadGuard staging is not configured.')
    }
    const scopeId = assertNonEmptyString(owner.scopeId, 'owner.scopeId')
    const actorId = assertNonEmptyString(owner.actorId, 'owner.actorId')
    const purpose = assertNonEmptyString(owner.purpose ?? DEFAULT_PURPOSE, 'owner.purpose')
    const ttlSeconds = assertPositiveSafeInteger(
      owner.ttlSeconds ?? staging.defaultTtlSeconds ?? DEFAULT_TTL_SECONDS,
      'owner.ttlSeconds',
      1
    )

    return this.#withConcurrencySlot(async () => {
      const upload = await parseMultipartToMemory(unwrapRequest(input), rules)
      const createdDate = this.#now()
      const expiry = new Date(createdDate.getTime() + ttlSeconds * 1000)
      const expiresAt = expiry.toISOString()
      const uploadId = randomUUID()
      const storageKey = stagingKey(expiry)

      const record: StagedUploadRecord = {
        id: uploadId,
        scopeId,
        actorId,
        purpose,
        storageKey,
        filename: upload.filename,
        detectedFormat: upload.detectedFormat,
        sizeBytes: upload.sizeBytes,
        sha256: upload.sha256,
        expiresAt,
        createdAt: createdDate.toISOString(),
      }

      await staging.disk.put(storageKey, upload.content)
      try {
        await staging.store.insert(record, owner.trx)
      } catch (error) {
        let cleanupError: unknown
        try {
          await staging.disk.delete(storageKey)
        } catch (deleteError) {
          cleanupError = deleteError
          debug('staged blob rollback delete failed for %s: %s', storageKey, String(deleteError))
        }
        if (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'Staged upload insert failed and disk cleanup also failed.'
          )
        }
        throw error
      }

      if (owner.trx?.after) {
        owner.trx.after('rollback', async () => {
          try {
            await staging.disk.delete(storageKey)
          } catch (deleteError) {
            debug(
              'post-rollback staged blob cleanup failed for %s: %s',
              storageKey,
              String(deleteError)
            )
          }
        })
      }

      return {
        uploadId,
        purpose,
        expiresAt,
        field: upload.field,
        filename: upload.filename,
        contentType: upload.contentType,
        detectedFormat: upload.detectedFormat,
        sizeBytes: upload.sizeBytes,
        sha256: upload.sha256,
        fields: upload.fields,
        content: upload.content,
      }
    })
  }

  /**
   * Claims an unexpired record matching `uploadId`, `scopeId`, `actorId` and `purpose` once,
   * then checks both the stored digest and the live file against `expectedSha256`.
   * Without a transaction the claim is spent even if verification fails.
   *
   * With `LucidStagingStore`, pass `input.trx` and propagate failures to roll back the claim.
   * The memory store cannot restore a claim on rollback. After successful verification the
   * guard attempts file deletion after commit if `trx.after` is available, or immediately
   * otherwise. It returns the verified content and record.
   *
   * @example
   * ```ts
   * const { content, record } = await uploadGuard.consume({
   *   uploadId,
   *   scopeId: org.id,
   *   actorId: user.id,
   *   purpose: 'agency-import',
   *   expectedSha256,
   *   trx,
   * })
   * ```
   */
  async consume(input: ConsumeStagedInput<TTransaction>): Promise<ConsumedUploadResult> {
    const staging = this.#config.staging
    if (!staging) {
      throw new RuntimeException('UploadGuard staging is not configured.')
    }
    const scopeId = assertNonEmptyString(input.scopeId, 'input.scopeId')
    const actorId = assertNonEmptyString(input.actorId, 'input.actorId')
    const purpose = assertNonEmptyString(input.purpose ?? DEFAULT_PURPOSE, 'input.purpose')

    return this.#withConcurrencySlot(async () => {
      const record = await staging.store.consumeOnce(
        {
          id: input.uploadId,
          scopeId,
          actorId,
          purpose,
          now: this.#now().toISOString(),
        },
        input.trx
      )
      if (!record) {
        throw new E_STAGED_UPLOAD_UNAVAILABLE()
      }

      const deleteNowOrAfterCommit = async () => {
        if (input.trx?.after) {
          input.trx.after('commit', async () => {
            try {
              await staging.disk.delete(record.storageKey)
            } catch (deleteError) {
              debug(
                'post-commit staged blob cleanup failed for %s: %s',
                record.storageKey,
                String(deleteError)
              )
            }
          })
          return
        }
        try {
          await staging.disk.delete(record.storageKey)
        } catch (deleteError) {
          debug('staged blob cleanup failed for %s: %s', record.storageKey, String(deleteError))
        }
      }

      if (!digestsMatch(record.sha256, input.expectedSha256)) {
        if (!input.trx) {
          await deleteNowOrAfterCommit()
        }
        throw new E_STAGED_UPLOAD_DIGEST_MISMATCH()
      }

      const content = await staging.disk.get(record.storageKey)
      if (!content) {
        throw new E_STAGED_UPLOAD_UNAVAILABLE()
      }
      const liveDigest = createHash('sha256').update(content).digest('hex')
      if (!digestsMatch(liveDigest, input.expectedSha256)) {
        if (!input.trx) {
          await deleteNowOrAfterCommit()
        }
        throw new E_STAGED_UPLOAD_DIGEST_MISMATCH()
      }

      await deleteNowOrAfterCommit()
      return { record, content }
    })
  }

  /**
   * Removes expired metadata rows, attempts to delete their files, and sweeps expired or
   * orphaned files from the staging disk. Deletion errors go to the debug log. Later sweeps can
   * retry once files qualify as orphans. `expiredRemoved` counts returned rows
   * while `orphansRemoved` counts successful orphan deletions.
   * For new uploads, the orphan grace period starts no earlier than the upload expiry.
   * This protects pending inserts and single-use claims while the file is still live.
   *
   * @example
   * ```ts
   * const stats = await uploadGuard.pruneExpired()
   * ```
   */
  async pruneExpired(): Promise<{ expiredRemoved: number; orphansRemoved: number }> {
    const staging = this.#config.staging
    if (!staging) {
      throw new RuntimeException('UploadGuard staging is not configured.')
    }
    const nowDate = this.#now()
    const expiredKeys = await staging.store.pruneExpired(nowDate.toISOString())
    for (const key of expiredKeys) {
      try {
        await staging.disk.delete(key)
      } catch (error) {
        debug('expired staged blob cleanup failed for %s: %s', key, String(error))
      }
    }

    const diskEntries = await staging.disk.listEntries()
    const activeKeys = await staging.store.listActiveKeys()
    const graceMs = staging.orphanGraceMs ?? DEFAULT_ORPHAN_GRACE_MS
    const cutoffMs = nowDate.getTime() - graceMs
    let orphansRemoved = 0
    for (const entry of diskEntries) {
      if (!activeKeys.has(entry.key) && orphanAgeFrom(entry.key, entry.modifiedAtMs) <= cutoffMs) {
        try {
          const removed = await staging.disk.delete(entry.key)
          if (removed) orphansRemoved += 1
        } catch (error) {
          debug('orphan staged blob cleanup failed for %s: %s', entry.key, String(error))
        }
      }
    }
    return { expiredRemoved: expiredKeys.length, orphansRemoved }
  }
}
