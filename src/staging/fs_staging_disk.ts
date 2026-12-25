import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { E_STAGED_UPLOAD_INVALID_KEY } from '../errors.ts'
import type { StagingDisk } from '../types.ts'

// Strictly namespace-isolated managed staging keys so orphan sweeps never touch unrelated files.
const MANAGED_STORAGE_KEY = /^staged_[0-9a-f]{32}$/

function assertManagedKey(key: string): void {
  if (!MANAGED_STORAGE_KEY.test(key)) {
    throw new E_STAGED_UPLOAD_INVALID_KEY()
  }
}

/**
 * Private filesystem disk for short-lived staged uploads. Creates and enforces mode `0o700` on
 * `rootDir`, writes every staged object with mode `0o600`, refuses symlinks via `O_NOFOLLOW` and
 * `lstat()`, and restricts all operations and orphan sweeps to managed `staged_<hex>` keys.
 *
 * @example
 * ```ts
 * import { FsStagingDisk } from '@kevinjohn/adonisjs-upload-guard'
 *
 * const disk = new FsStagingDisk('/var/app/storage/staged-uploads')
 * ```
 */
export class FsStagingDisk implements StagingDisk {
  #rootDir: string

  constructor(rootDir: string) {
    if (typeof rootDir !== 'string' || rootDir.trim().length === 0) {
      throw new InvalidArgumentsException('FsStagingDisk requires a non-empty rootDir path.')
    }
    this.#rootDir = rootDir
  }

  /**
   * Writes `data` exclusively under a managed `key` with mode `0o600`.
   *
   * @example
   * ```ts
   * await disk.put('staged_0123456789abcdef0123456789abcdef', Buffer.from('a,b\n1,2\n'))
   * ```
   */
  async put(key: string, data: Uint8Array): Promise<void> {
    assertManagedKey(key)
    await mkdir(this.#rootDir, { recursive: true, mode: 0o700 })
    await chmod(this.#rootDir, 0o700)
    const filePath = join(this.#rootDir, key)
    const handle = await open(filePath, 'wx', 0o600)
    let writeFailed = false
    let writeError: unknown
    try {
      await handle.writeFile(data)
    } catch (error) {
      writeFailed = true
      writeError = error
    } finally {
      await handle.close()
    }
    if (writeFailed) {
      await unlink(filePath).catch(() => {})
      throw writeError
    }
  }

  /**
   * Reads stored bytes for a managed `key` without following symlinks; returns `null` when absent.
   *
   * @example
   * ```ts
   * const bytes = await disk.get('staged_0123456789abcdef0123456789abcdef')
   * ```
   */
  async get(key: string): Promise<Buffer | null> {
    assertManagedKey(key)
    const filePath = join(this.#rootDir, key)
    const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    let handle
    try {
      handle = await open(filePath, openFlags)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw error
    }
    try {
      const info = await handle.stat()
      if (!info.isFile()) return null
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  }

  /**
   * Removes `key` if present; returns `true` if a file was deleted or `false` if already absent.
   *
   * @example
   * ```ts
   * const deleted = await disk.delete('staged_0123456789abcdef0123456789abcdef')
   * ```
   */
  async delete(key: string): Promise<boolean> {
    assertManagedKey(key)
    try {
      await unlink(join(this.#rootDir, key))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  /**
   * Lists managed regular staged files (`staged_<32 hex>`) with their last-modified timestamps.
   * Ignores symlinks and any unrelated files inside `rootDir`.
   *
   * @example
   * ```ts
   * const entries = await disk.listEntries()
   * ```
   */
  async listEntries(): Promise<Array<{ key: string; modifiedAtMs: number }>> {
    let names: string[]
    try {
      names = await readdir(this.#rootDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const entries: Array<{ key: string; modifiedAtMs: number }> = []
    for (const name of names) {
      if (!MANAGED_STORAGE_KEY.test(name)) continue
      try {
        const info = await lstat(join(this.#rootDir, name))
        if (info.isFile() && !info.isSymbolicLink()) {
          entries.push({ key: name, modifiedAtMs: info.mtimeMs })
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return entries
  }
}
