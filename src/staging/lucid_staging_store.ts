import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { Database } from '@adonisjs/lucid/database'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { StagedUploadRecord, StagingStore } from '../types.ts'

const SAFE_TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const PRUNE_BATCH_SIZE = 500

function normalizeIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString()
  }
  return String(value)
}

function hydrateRecord(row: Record<string, unknown>): StagedUploadRecord {
  return {
    id: String(row.id),
    scopeId: String(row.scope_id),
    actorId: String(row.actor_id),
    purpose: String(row.purpose),
    storageKey: String(row.storage_key),
    filename: String(row.filename),
    detectedFormat: String(row.detected_format),
    sizeBytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    expiresAt: normalizeIsoTimestamp(row.expires_at),
    createdAt: normalizeIsoTimestamp(row.created_at),
  }
}

/**
 * Lucid-backed staging store supporting both SQLite (3.35+) and PostgreSQL 16.
 * Imported from `@kevinjohn/adonisjs-upload-guard/lucid` so non-Lucid consumers do not require
 * `@adonisjs/lucid`.
 *
 * Uses a single atomic `DELETE ... RETURNING *` statement on the authoritative write client so
 * concurrent `consumeOnce()` calls allow at most one caller to claim a staged upload.
 *
 * @example
 * ```ts
 * import db from '@adonisjs/lucid/services/db'
 * import { LucidStagingStore } from '@kevinjohn/adonisjs-upload-guard/lucid'
 *
 * const store = new LucidStagingStore(db)
 * ```
 */
export class LucidStagingStore implements StagingStore<TransactionClientContract> {
  #db: Database
  #table: string
  #connectionName?: string

  constructor(db: Database, options: { table?: string; connectionName?: string } | string = {}) {
    const resolvedTable =
      typeof options === 'string' ? options : (options.table ?? 'staged_uploads')
    if (!SAFE_TABLE_NAME.test(resolvedTable)) {
      throw new InvalidArgumentsException(
        `Invalid LucidStagingStore table name "${resolvedTable}": expected an alphanumeric SQL identifier.`
      )
    }
    this.#db = db
    this.#table = resolvedTable
    this.#connectionName = typeof options === 'string' ? undefined : options.connectionName
  }

  #writeClient(trx?: TransactionClientContract): QueryClientContract | TransactionClientContract {
    if (trx) return trx
    return this.#db.connection(this.#connectionName, { mode: 'write' })
  }

  /**
   * Inserts one staged upload metadata row.
   *
   * @example
   * ```ts
   * await store.insert(record, trx)
   * ```
   */
  async insert(record: StagedUploadRecord, trx?: TransactionClientContract): Promise<void> {
    await this.#writeClient(trx).table(this.#table).insert({
      id: record.id,
      scope_id: record.scopeId,
      actor_id: record.actorId,
      purpose: record.purpose,
      storage_key: record.storageKey,
      filename: record.filename,
      detected_format: record.detectedFormat,
      size_bytes: record.sizeBytes,
      sha256: record.sha256,
      expires_at: record.expiresAt,
      created_at: record.createdAt,
    })
  }

  /**
   * Atomically claims and deletes one unexpired record matching `(id, scopeId, actorId, purpose)`.
   *
   * @example
   * ```ts
   * const claimed = await store.consumeOnce({ id, scopeId, actorId, purpose, now }, trx)
   * ```
   */
  async consumeOnce(
    criteria: { id: string; scopeId: string; actorId: string; purpose: string; now: string },
    trx?: TransactionClientContract
  ): Promise<StagedUploadRecord | null> {
    const client = this.#writeClient(trx)
    // Single atomic DELETE ... RETURNING * works natively on both SQLite 3.35+ and PostgreSQL 16.
    // Using rawQuery bypasses Knex's better-sqlite3 builder dropping `.returning('*')` on deletes.
    const result: unknown = await client.rawQuery(
      `DELETE FROM "${this.#table}" WHERE "id" = ? AND "scope_id" = ? AND "actor_id" = ? AND "purpose" = ? AND "expires_at" > ? RETURNING *`,
      [criteria.id, criteria.scopeId, criteria.actorId, criteria.purpose, criteria.now]
    )
    const rows = Array.isArray(result)
      ? (result as Array<Record<string, unknown>>)
      : typeof result === 'object' &&
          result !== null &&
          'rows' in result &&
          Array.isArray((result as { rows: unknown }).rows)
        ? (result as { rows: Array<Record<string, unknown>> }).rows
        : []

    if (rows.length !== 1) return null
    return hydrateRecord(rows[0])
  }

  /**
   * Deletes expired metadata rows in bounded batches (500 rows per batch) and returns their
   * storage keys for disk cleanup.
   *
   * @example
   * ```ts
   * const expiredKeys = await store.pruneExpired(new Date().toISOString())
   * ```
   */
  async pruneExpired(now: string, trx?: TransactionClientContract): Promise<string[]> {
    const client = this.#writeClient(trx)
    const expiredKeys: string[] = []

    while (true) {
      const batch = (await client
        .from(this.#table)
        .where('expires_at', '<=', now)
        .select('id', 'storage_key')
        .limit(PRUNE_BATCH_SIZE)) as Array<{ id: unknown; storage_key: unknown }>

      if (batch.length === 0) break

      const ids = batch.map((row) => String(row.id))
      await client.from(this.#table).whereIn('id', ids).delete()
      for (const row of batch) {
        expiredKeys.push(String(row.storage_key))
      }

      if (batch.length < PRUNE_BATCH_SIZE) break
    }

    return expiredKeys
  }

  /**
   * Lists all active storage keys tracked in the database table using the authoritative write client.
   *
   * @example
   * ```ts
   * const activeKeys = await store.listActiveKeys()
   * ```
   */
  async listActiveKeys(trx?: TransactionClientContract): Promise<Set<string>> {
    const rows = (await this.#writeClient(trx).from(this.#table).select('storage_key')) as Array<{
      storage_key: unknown
    }>
    return new Set(rows.map((row) => String(row.storage_key)))
  }
}
