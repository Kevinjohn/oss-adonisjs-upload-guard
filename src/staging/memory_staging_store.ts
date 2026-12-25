import type { StagedUploadRecord, StagingStore } from '../types.ts'

/**
 * In-memory staging metadata store for unit tests and single-process ephemeral usage.
 *
 * @example
 * ```ts
 * import { MemoryStagingStore } from '@kevinjohn/adonisjs-upload-guard'
 *
 * const store = new MemoryStagingStore()
 * ```
 */
export class MemoryStagingStore implements StagingStore {
  #records = new Map<string, StagedUploadRecord>()

  /**
   * Inserts one staged upload record.
   *
   * @example
   * ```ts
   * await store.insert(record)
   * ```
   */
  async insert(record: StagedUploadRecord): Promise<void> {
    this.#records.set(record.id, { ...record })
  }

  /**
   * Atomically claims and removes one unexpired record matching `(id, scopeId, actorId, purpose)`.
   *
   * @example
   * ```ts
   * const record = await store.consumeOnce({ id, scopeId, actorId, purpose: 'default', now })
   * ```
   */
  async consumeOnce(criteria: {
    id: string
    scopeId: string
    actorId: string
    purpose: string
    now: string
  }): Promise<StagedUploadRecord | null> {
    const existing = this.#records.get(criteria.id)
    if (!existing) return null
    if (
      existing.scopeId !== criteria.scopeId ||
      existing.actorId !== criteria.actorId ||
      existing.purpose !== criteria.purpose ||
      existing.expiresAt <= criteria.now
    ) {
      return null
    }
    this.#records.delete(criteria.id)
    return existing
  }

  /**
   * Removes all records expired at or before `now` and returns their storage keys.
   *
   * @example
   * ```ts
   * const expiredKeys = await store.pruneExpired(new Date().toISOString())
   * ```
   */
  async pruneExpired(now: string): Promise<string[]> {
    const keys: string[] = []
    for (const [id, record] of this.#records.entries()) {
      if (record.expiresAt <= now) {
        this.#records.delete(id)
        keys.push(record.storageKey)
      }
    }
    return keys
  }

  /**
   * Lists all active storage keys currently tracked by this store.
   *
   * @example
   * ```ts
   * const activeKeys = await store.listActiveKeys()
   * ```
   */
  async listActiveKeys(): Promise<Set<string>> {
    return new Set([...this.#records.values()].map((record) => record.storageKey))
  }
}
