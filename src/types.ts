import type { Readable } from 'node:stream'

/** Built-in content format identifiers verified by magic bytes or full-stream fatal UTF-8 decoding. */
export type BuiltinFormat = 'csv-utf8' | 'json-utf8' | 'text-utf8' | 'pdf' | 'png' | 'jpeg' | 'webp'

/** Custom content verifier supplied when built-in magic-byte rules do not cover a format. */
export interface CustomFormatRule {
  kind: 'custom'
  label: string
  /**
   * Receives an isolated copy and returns `true` on match. Multipart intake passes at most the
   * first 64 KiB. `sniffContent()` passes a copy of all supplied bytes.
   */
  verify(sample: Uint8Array): boolean
}

/** One accepted content format rule in `UploadRules`. */
export type AllowedFormat = BuiltinFormat | CustomFormatRule

/** Per-route upload rules enforced after authentication, scope and rate limiting. */
export interface UploadRules {
  /** Expected multipart field name carrying the file part. */
  field: string
  /** Maximum file byte size. */
  maxBytes: number
  /** Accepted content formats verified against the actual file bytes. */
  allowedFormats: readonly AllowedFormat[]
  /** Optional extension allowlist (leading dots stripped, compared case-insensitively). */
  allowedExtensions?: readonly string[]
  /** Maximum number of non-file scalar fields accepted alongside the file. Defaults to `8`. */
  maxFields?: number
  /** Maximum UTF-8 byte size per scalar field value. Defaults to `4096`. */
  maxFieldBytes?: number
  /** Maximum total multipart request bytes (headers + boundaries + fields + file). */
  maxTotalBytes?: number
  /** Maximum total wall-clock milliseconds allowed to read the request body. Defaults to `30_000`. */
  readTimeoutMs?: number
  /** Maximum milliseconds allowed between incoming body chunks (Slowloris guard). Defaults to `10_000`. */
  idleTimeoutMs?: number
  /** Optional caller abort signal cancelling the multipart read. */
  signal?: AbortSignal
}

/** Minimal HTTP incoming request interface matching Node `IncomingMessage` and AdonisJS `ctx.request.request`. */
export interface MultipartRequestLike {
  headers: Record<string, string | string[] | undefined>
  body?: Readable
  readableEnded?: boolean
  destroyed?: boolean
  /** Async iterator yielding raw request body chunks when `body` is not separately provided. */
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer | string>
}

/** Minimal AdonisJS `HttpContext` shape accepted directly by `UploadGuard` methods. */
export interface HttpContextLike {
  request: {
    request: MultipartRequestLike
  }
}

/**
 * Structural transaction handle compatible with Lucid's `TransactionClientContract` without
 * requiring `@adonisjs/lucid` to be installed for non-database consumers.
 */
export interface StagingTransactionLike {
  /** Registers a post-commit or post-rollback callback (matching Lucid `trx.after`). */
  after?(event: 'commit' | 'rollback', handler: () => void | Promise<void>): unknown
}

/** Metadata shared by in-memory and temp-file upload results. */
export interface UploadMetadata {
  field: string
  /** Safe, path- and bidi-stripped basename derived from the client filename (never used as a storage path). */
  filename: string
  contentType: string | null
  detectedFormat: string
  sizeBytes: number
  sha256: string
  /** Null-prototype map of validated UTF-8 scalar form fields accompanying the file. */
  fields: Record<string, string>
}

/** Result of `uploadGuard.readSingle(...)` when reading into memory. */
export interface MemoryUploadResult extends UploadMetadata {
  content: Buffer
}

/** Handle passed to `uploadGuard.withTempFile(...)`. Unlink is attempted after the callback settles. */
export interface TempFileUploadResult extends UploadMetadata {
  readonly tmpPath: string
}

/** Metadata persisted for one short-lived staged upload. */
export interface StagedUploadRecord {
  id: string
  scopeId: string
  actorId: string
  purpose: string
  storageKey: string
  filename: string
  detectedFormat: string
  sizeBytes: number
  sha256: string
  expiresAt: string
  createdAt: string
}

/** Private object storage backend for short-lived staged uploads. */
export interface StagingDisk {
  /** Stores bytes under an opaque server-generated key. */
  put(key: string, data: Uint8Array): Promise<void>
  /** Reads stored bytes for `key`, or returns `null` when absent. */
  get(key: string): Promise<Buffer | null>
  /** Deletes `key` if present; returns `true` when an object was actually removed, `false` when already absent. */
  delete(key: string): Promise<boolean>
  /** Lists managed staged keys and their last-modified epoch milliseconds for orphan sweeping. */
  listEntries(): Promise<Array<{ key: string; modifiedAtMs: number }>>
}

/** Persistence store for single-use staged upload metadata (in-memory or Lucid SQLite/PostgreSQL). */
export interface StagingStore<
  TTransaction extends StagingTransactionLike = StagingTransactionLike,
> {
  /** Persists a new staged upload record. */
  insert(record: StagedUploadRecord, trx?: TTransaction): Promise<void>
  /**
   * Atomically claims and deletes one unexpired record matching `(id, scopeId, actorId, purpose)`.
   * Returns `null` when absent, expired, already consumed or owned by another actor/scope/purpose.
   */
  consumeOnce(
    criteria: { id: string; scopeId: string; actorId: string; purpose: string; now: string },
    trx?: TTransaction
  ): Promise<StagedUploadRecord | null>
  /** Deletes expired records and returns their storage keys so the sweeper can unlink them. */
  pruneExpired(now: string, trx?: TTransaction): Promise<string[]>
  /** Lists all currently active storage keys so the sweeper can detect orphaned files on disk. */
  listActiveKeys(trx?: TTransaction): Promise<Set<string>>
}

/** Owner and purpose binding for staging a short-lived upload. */
export interface StageOwnerInput<
  TTransaction extends StagingTransactionLike = StagingTransactionLike,
> {
  scopeId: string
  actorId: string
  /** Optional route/workflow purpose binding (defaults to `'default'`). */
  purpose?: string
  ttlSeconds?: number
  trx?: TTransaction
}

/** Result returned to the caller after staging an upload (includes `content` for dry-run preview). */
export interface StagedUploadSummary extends UploadMetadata {
  uploadId: string
  purpose: string
  expiresAt: string
  /** Verified upload bytes returned for immediate dry-run preview without consuming the staged record. */
  content: Buffer
}

/** Criteria for atomically consuming a staged upload. */
export interface ConsumeStagedInput<
  TTransaction extends StagingTransactionLike = StagingTransactionLike,
> {
  uploadId: string
  scopeId: string
  actorId: string
  /** Must match the `purpose` passed to `stage()` (defaults to `'default'`). */
  purpose?: string
  expectedSha256: string
  trx?: TTransaction
}

/** Result of consuming a staged upload once. */
export interface ConsumedUploadResult {
  record: StagedUploadRecord
  content: Buffer
}

/** Top-level configuration for `UploadGuard`. */
export interface UploadGuardConfig<
  TTransaction extends StagingTransactionLike = StagingTransactionLike,
> {
  /** Private directory used for short-lived upload temp files (created and enforced with mode `0o700`). */
  tempDir: string
  /** Maximum concurrent uploads allowed by this guard instance. Defaults to `4`. */
  maxConcurrentUploads?: number
  /** Optional two-step private staging backend. */
  staging?: {
    store: StagingStore<TTransaction>
    disk: StagingDisk
    defaultTtlSeconds?: number
    /** Grace window (ms) before an unreferenced disk file is swept as an orphan. Defaults to 60_000. */
    orphanGraceMs?: number
  }
  /** Optional clock override for deterministic tests. */
  now?: () => Date
}
