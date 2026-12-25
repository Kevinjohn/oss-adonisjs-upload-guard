import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { AppFactory } from '@adonisjs/core/factories/app'
import { Emitter } from '@adonisjs/core/events'
import { LoggerFactory } from '@adonisjs/core/factories/logger'
import { Database } from '@adonisjs/lucid/database'
import type { MultipartRequestLike } from '../index.ts'

export interface MultipartPartInput {
  name: string
  filename?: string
  filenameStar?: string
  contentType?: string
  extraHeaders?: string[]
  body: string | Buffer
}

/** Builds a raw RFC 7578 multipart payload and matching `Content-Type` header. */
export function buildMultipartPayload(
  parts: readonly MultipartPartInput[],
  options: { boundary?: string; trailing?: string; preamble?: string } = {}
): { boundary: string; contentType: string; body: Buffer } {
  const boundary = options.boundary ?? `----UploadGuardBoundary${randomUUID().replaceAll('-', '')}`
  const chunks: Buffer[] = []
  if (options.preamble) chunks.push(Buffer.from(options.preamble, 'utf8'))

  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'))
    let disposition = `Content-Disposition: form-data; name="${part.name}"`
    if (part.filename !== undefined) disposition += `; filename="${part.filename}"`
    if (part.filenameStar !== undefined) disposition += `; filename*=${part.filenameStar}`
    chunks.push(Buffer.from(`${disposition}\r\n`, 'utf8'))
    if (part.contentType !== undefined) {
      chunks.push(Buffer.from(`Content-Type: ${part.contentType}\r\n`, 'utf8'))
    }
    for (const extra of part.extraHeaders ?? []) {
      chunks.push(Buffer.from(`${extra}\r\n`, 'utf8'))
    }
    chunks.push(Buffer.from('\r\n', 'utf8'))
    chunks.push(typeof part.body === 'string' ? Buffer.from(part.body, 'utf8') : part.body)
    chunks.push(Buffer.from('\r\n', 'utf8'))
  }

  chunks.push(Buffer.from(`--${boundary}--${options.trailing ?? '\r\n'}`, 'utf8'))
  return {
    boundary,
    contentType: `multipart/form-data; boundary="${boundary}"`,
    body: Buffer.concat(chunks),
  }
}

/** Builds a `MultipartRequestLike` streaming the payload in configurable chunk sizes. */
export function makeMultipartRequest(
  parts: readonly MultipartPartInput[],
  options: {
    boundary?: string
    chunkSize?: number
    delayMs?: number
    trailing?: string
    preamble?: string
    headers?: Record<string, string | string[] | undefined>
  } = {}
): MultipartRequestLike {
  const { contentType, body } = buildMultipartPayload(parts, options)
  const chunkSize = options.chunkSize ?? body.byteLength
  async function* chunks() {
    for (let offset = 0; offset < body.byteLength; offset += chunkSize) {
      if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs))
      }
      yield body.subarray(offset, Math.min(body.byteLength, offset + chunkSize))
    }
  }
  return {
    headers: {
      'content-type': contentType,
      'content-length': String(body.byteLength),
      ...options.headers,
    },
    body: Readable.from(chunks()),
  }
}

/** Creates a real Lucid `Database` (SQLite by default, PostgreSQL 16 when `DB_CLIENT=pg`) with the staged_uploads table. */
export async function createTestDatabase(sqlitePath = ':memory:'): Promise<{
  db: Database
  cleanup: () => Promise<void>
}> {
  const app = new AppFactory().create(new URL('../', import.meta.url), () => {})
  const usePg = process.env.DB_CLIENT === 'pg'
  const schemaName = usePg ? `ug_${randomUUID().replaceAll('-', '')}` : undefined

  const db = new Database(
    usePg
      ? {
          connection: 'primary',
          connections: {
            primary: {
              client: 'pg',
              connection: {
                host: process.env.DB_HOST ?? '127.0.0.1',
                port: Number(process.env.DB_PORT ?? 5432),
                database: process.env.DB_DATABASE ?? 'package_test',
                user: process.env.DB_USER ?? 'package_test',
                password: process.env.DB_PASSWORD ?? 'package_test',
              },
              searchPath: [schemaName!],
              pool: { min: 0, max: 5 },
            },
          },
        }
      : {
          connection: 'primary',
          connections: {
            primary: {
              client: 'better-sqlite3',
              connection: { filename: sqlitePath },
              useNullAsDefault: true,
            },
          },
        },
    new LoggerFactory().create(),
    new Emitter(app)
  )

  if (usePg) {
    await db.rawQuery(`CREATE SCHEMA "${schemaName}"`)
  }

  await db.connection().schema.createTable('staged_uploads', (table) => {
    table.string('id', 36).primary()
    table.string('scope_id', 255).notNullable()
    table.string('actor_id', 255).notNullable()
    table.string('purpose', 255).notNullable()
    table.string('storage_key', 255).notNullable().unique()
    table.string('filename', 255).notNullable()
    table.string('detected_format', 64).notNullable()
    table.bigInteger('size_bytes').notNullable()
    table.string('sha256', 64).notNullable()
    table.string('expires_at', 32).notNullable().index()
    table.string('created_at', 32).notNullable()
  })

  return {
    db,
    async cleanup() {
      if (usePg) {
        await db.rawQuery(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {})
      }
      await db.manager.closeAll()
    },
  }
}
