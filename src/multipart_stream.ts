import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, open, unlink, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { StreamingContentVerifier } from './content_sniff.ts'
import { debug } from './debug.ts'
import {
  E_UPLOAD_INVALID_MULTIPART,
  E_UPLOAD_TIMEOUT,
  E_UPLOAD_TOO_LARGE,
  E_UPLOAD_UNSUPPORTED_FORMAT,
} from './errors.ts'
import type {
  MemoryUploadResult,
  MultipartRequestLike,
  TempFileUploadResult,
  UploadRules,
} from './types.ts'

const DEFAULT_MAX_FIELDS = 8
const DEFAULT_MAX_FIELD_BYTES = 4096
const DEFAULT_READ_TIMEOUT_MS = 30_000
const DEFAULT_IDLE_TIMEOUT_MS = 10_000
const MAX_PART_HEADER_BYTES = 8 * 1024
const MAX_PREAMBLE_BYTES = 4 * 1024
const MAX_EPILOGUE_BYTES = 4 * 1024
const CRLF = Buffer.from('\r\n')
const CRLF_CRLF = Buffer.from('\r\n\r\n')
const DOUBLE_DASH = Buffer.from('--')

// RFC 2046 section 5.1.1 bcharsnospace / bchars (no trailing space, length 1..70).
const RFC2046_BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$/
const DISALLOWED_FIELD_NAMES = new Set(['__proto__', 'constructor', 'prototype'])
// Unicode bidirectional override/isolate marks and control characters.
const UNSAFE_FILENAME_CHARS = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

interface ResolvedUploadRules {
  field: string
  maxBytes: number
  allowedFormats: UploadRules['allowedFormats']
  allowedExtensions: string[] | null
  maxFields: number
  maxFieldBytes: number
  maxTotalBytes: number
  readTimeoutMs: number
  idleTimeoutMs: number
  signal?: AbortSignal
}

function assertPositiveSafeInteger(value: number, name: string, min = 1): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new InvalidArgumentsException(`Invalid ${name}: expected a safe integer >= ${min}.`)
  }
  return value
}

/** Validates and resolves per-route `UploadRules`. */
export function resolveUploadRules(rules: UploadRules): ResolvedUploadRules {
  if (typeof rules.field !== 'string' || rules.field.trim().length === 0) {
    throw new InvalidArgumentsException('Invalid rules.field: expected a non-empty field name.')
  }
  if (DISALLOWED_FIELD_NAMES.has(rules.field)) {
    throw new InvalidArgumentsException(`Invalid rules.field: "${rules.field}" is not allowed.`)
  }
  const maxBytes = assertPositiveSafeInteger(rules.maxBytes, 'rules.maxBytes', 1)
  if (!Array.isArray(rules.allowedFormats) || rules.allowedFormats.length === 0) {
    throw new InvalidArgumentsException(
      'Invalid rules.allowedFormats: expected at least one allowed format.'
    )
  }
  const maxFields = assertPositiveSafeInteger(
    rules.maxFields ?? DEFAULT_MAX_FIELDS,
    'rules.maxFields',
    0
  )
  const maxFieldBytes = assertPositiveSafeInteger(
    rules.maxFieldBytes ?? DEFAULT_MAX_FIELD_BYTES,
    'rules.maxFieldBytes',
    1
  )
  const defaultTotalBytes =
    maxBytes + maxFields * maxFieldBytes + (maxFields + 2) * MAX_PART_HEADER_BYTES + 8192
  const maxTotalBytes = assertPositiveSafeInteger(
    rules.maxTotalBytes ?? defaultTotalBytes,
    'rules.maxTotalBytes',
    maxBytes
  )
  const readTimeoutMs = assertPositiveSafeInteger(
    rules.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
    'rules.readTimeoutMs',
    1
  )
  const idleTimeoutMs = assertPositiveSafeInteger(
    rules.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
    'rules.idleTimeoutMs',
    1
  )

  let allowedExtensions: string[] | null = null
  if (rules.allowedExtensions !== undefined) {
    allowedExtensions = rules.allowedExtensions.map((raw) => {
      const normalized = raw.trim().replace(/^\.+/, '').toLowerCase()
      if (!normalized) {
        throw new InvalidArgumentsException(
          'Invalid rules.allowedExtensions: extension entries must be non-empty.'
        )
      }
      return normalized
    })
    if (allowedExtensions.length === 0) allowedExtensions = null
  }

  return {
    field: rules.field,
    maxBytes,
    allowedFormats: rules.allowedFormats,
    allowedExtensions,
    maxFields,
    maxFieldBytes,
    maxTotalBytes,
    readTimeoutMs,
    idleTimeoutMs,
    signal: rules.signal,
  }
}

function readSingleHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | null {
  const lower = name.toLowerCase()
  let found: string | null = null
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower || value === undefined) continue
    if (Array.isArray(value)) {
      if (value.length === 0) continue
      if (value.length > 1 || found !== null) {
        throw new E_UPLOAD_INVALID_MULTIPART(`Duplicate ${name} header is not allowed.`)
      }
      found = value[0]
    } else {
      if (found !== null) {
        throw new E_UPLOAD_INVALID_MULTIPART(`Duplicate ${name} header is not allowed.`)
      }
      found = value
    }
  }
  return found
}

/**
 * Strict quote-aware MIME header parameter parser (RFC 9110 / RFC 6266).
 * Rejects malformed syntax and duplicate parameter names so parameter smuggling cannot succeed.
 */
function parseMimeParameters(
  headerValue: string,
  headerLabel: string
): { directive: string; params: Map<string, string> } {
  let index = 0
  const len = headerValue.length

  const skipWs = () => {
    while (index < len && (headerValue[index] === ' ' || headerValue[index] === '\t')) index++
  }

  skipWs()
  const directiveStart = index
  while (index < len && headerValue[index] !== ';') index++
  const directive = headerValue.slice(directiveStart, index).trim().toLowerCase()
  if (!directive) {
    throw new E_UPLOAD_INVALID_MULTIPART(`Malformed ${headerLabel} header.`)
  }

  const params = new Map<string, string>()
  while (index < len) {
    // Advance past ';'
    index++
    skipWs()
    if (index >= len) break

    const keyStart = index
    while (index < len && headerValue[index] !== '=' && headerValue[index] !== ';') index++
    const key = headerValue.slice(keyStart, index).trim().toLowerCase()
    if (!key || index >= len || headerValue[index] !== '=') {
      throw new E_UPLOAD_INVALID_MULTIPART(`Malformed parameter in ${headerLabel} header.`)
    }
    index++ // skip '='
    skipWs()

    let value = ''
    if (index < len && headerValue[index] === '"') {
      index++ // skip opening quote
      let closed = false
      while (index < len) {
        const ch = headerValue[index]
        if (ch === '\\') {
          index++
          if (index >= len) {
            throw new E_UPLOAD_INVALID_MULTIPART(`Unterminated escape in ${headerLabel} header.`)
          }
          value += headerValue[index]
          index++
          continue
        }
        if (ch === '"') {
          index++
          closed = true
          break
        }
        value += ch
        index++
      }
      if (!closed) {
        throw new E_UPLOAD_INVALID_MULTIPART(`Unclosed quoted parameter in ${headerLabel} header.`)
      }
      skipWs()
      if (index < len && headerValue[index] !== ';') {
        throw new E_UPLOAD_INVALID_MULTIPART(
          `Unexpected characters after quoted parameter in ${headerLabel}.`
        )
      }
    } else {
      const valueStart = index
      while (index < len && headerValue[index] !== ';') index++
      value = headerValue.slice(valueStart, index).trim()
    }

    if (params.has(key)) {
      throw new E_UPLOAD_INVALID_MULTIPART(`Duplicate "${key}" parameter in ${headerLabel} header.`)
    }
    params.set(key, value)
  }

  return { directive, params }
}

function parseBoundary(contentType: string | null): string {
  if (!contentType) {
    throw new E_UPLOAD_INVALID_MULTIPART('Missing Content-Type header.')
  }
  const { directive, params } = parseMimeParameters(contentType, 'Content-Type')
  if (directive !== 'multipart/form-data') {
    throw new E_UPLOAD_INVALID_MULTIPART('Content-Type must be multipart/form-data.')
  }
  const boundary = params.get('boundary')
  if (!boundary || !RFC2046_BOUNDARY.test(boundary) || boundary.endsWith(' ')) {
    throw new E_UPLOAD_INVALID_MULTIPART('Missing or invalid multipart boundary.')
  }
  return boundary
}

function decodeRfc5987Filename(raw: string): string {
  // Format: charset'language'percent-encoded-value (RFC 5987 / RFC 8187).
  const firstQuote = raw.indexOf("'")
  const secondQuote = firstQuote >= 0 ? raw.indexOf("'", firstQuote + 1) : -1
  if (firstQuote === -1 || secondQuote === -1) {
    throw new E_UPLOAD_INVALID_MULTIPART('Malformed RFC 5987 filename* parameter.')
  }
  const charset = raw.slice(0, firstQuote).trim().toLowerCase()
  if (charset !== 'utf-8' && charset !== 'utf8') {
    throw new E_UPLOAD_INVALID_MULTIPART(`Unsupported filename* charset "${charset}".`)
  }
  const encoded = raw.slice(secondQuote + 1)
  try {
    return decodeURIComponent(encoded)
  } catch (error) {
    throw new E_UPLOAD_INVALID_MULTIPART('Malformed percent-encoding in filename* parameter.', {
      cause: error,
    })
  }
}

function parseContentDisposition(headerValue: string): {
  name: string
  filename: string | null
} {
  const { directive, params } = parseMimeParameters(headerValue, 'Content-Disposition')
  if (directive !== 'form-data') {
    throw new E_UPLOAD_INVALID_MULTIPART('Unsupported Content-Disposition directive.')
  }
  const name = params.get('name')
  if (!name) {
    throw new E_UPLOAD_INVALID_MULTIPART('Multipart part is missing a field name.')
  }
  if (DISALLOWED_FIELD_NAMES.has(name)) {
    throw new E_UPLOAD_INVALID_MULTIPART(`Disallowed multipart field name "${name}".`)
  }

  const rawFilename = params.get('filename')
  const rawFilenameStar = params.get('filename*')
  let filename: string | null = null
  if (rawFilenameStar !== undefined) {
    filename = decodeRfc5987Filename(rawFilenameStar)
  } else if (rawFilename !== undefined) {
    filename = rawFilename
  }
  return { name, filename }
}

function sanitizeClientFilename(raw: string): {
  extensionSource: string
  displayName: string
} {
  const stripped = raw.replace(UNSAFE_FILENAME_CHARS, '').replaceAll('\\', '/')
  const base = basename(stripped).trim()
  if (!base || base === '.' || base === '..') {
    return { extensionSource: 'upload', displayName: 'upload' }
  }
  return {
    extensionSource: base,
    displayName: base.slice(0, 255),
  }
}

function checkExtension(extensionSource: string, allowedExtensions: string[] | null): void {
  if (!allowedExtensions || allowedExtensions.length === 0) return
  const dot = extensionSource.lastIndexOf('.')
  const ext = dot > 0 ? extensionSource.slice(dot + 1).toLowerCase() : ''
  if (!allowedExtensions.includes(ext)) {
    throw new E_UPLOAD_UNSUPPORTED_FORMAT(
      `File extension must be one of: ${allowedExtensions.join(', ')}.`
    )
  }
}

function parsePartHeaders(headerBlock: Buffer): {
  name: string
  filename: string | null
  contentType: string | null
} {
  let headerText: string
  try {
    headerText = new TextDecoder('utf-8', { fatal: true }).decode(headerBlock)
  } catch (error) {
    throw new E_UPLOAD_INVALID_MULTIPART('Multipart part headers are not valid UTF-8.', {
      cause: error,
    })
  }
  const lines = headerText.split('\r\n')
  const seen = new Set<string>()
  let disposition: string | null = null
  let contentType: string | null = null

  for (const line of lines) {
    if (line.length === 0) {
      throw new E_UPLOAD_INVALID_MULTIPART('Unexpected empty line in multipart part headers.')
    }
    const colon = line.indexOf(':')
    if (colon <= 0) {
      throw new E_UPLOAD_INVALID_MULTIPART('Malformed multipart part header line.')
    }
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (seen.has(key)) {
      throw new E_UPLOAD_INVALID_MULTIPART(`Duplicate multipart part header "${key}".`)
    }
    seen.add(key)

    if (key === 'content-disposition') {
      disposition = value
    } else if (key === 'content-type') {
      contentType = value
    } else if (key === 'content-transfer-encoding') {
      throw new E_UPLOAD_INVALID_MULTIPART(
        'Content-Transfer-Encoding is not allowed in multipart/form-data uploads.'
      )
    }
  }

  if (!disposition) {
    throw new E_UPLOAD_INVALID_MULTIPART('Multipart part is missing Content-Disposition.')
  }
  const { name, filename } = parseContentDisposition(disposition)
  return { name, filename, contentType }
}

interface FileSink {
  write(chunk: Uint8Array): Promise<void>
  finalize(): Promise<{ content?: Buffer; tmpPath?: string }>
  cleanup(): Promise<void>
}

class MemoryFileSink implements FileSink {
  readonly #chunks: Buffer[] = []
  #size = 0

  async write(chunk: Uint8Array): Promise<void> {
    if (chunk.byteLength === 0) return
    const copy = Buffer.from(chunk)
    this.#chunks.push(copy)
    this.#size += copy.byteLength
  }

  async finalize(): Promise<{ content: Buffer }> {
    return { content: Buffer.concat(this.#chunks, this.#size) }
  }

  async cleanup(): Promise<void> {
    this.#chunks.length = 0
  }
}

class TempFileSink implements FileSink {
  readonly #tempDir: string
  #tmpPath: string | null = null
  #handle: FileHandle | null = null

  constructor(tempDir: string) {
    this.#tempDir = tempDir
  }

  async #ensureOpen(): Promise<FileHandle> {
    if (this.#handle) return this.#handle
    await mkdir(this.#tempDir, { recursive: true, mode: 0o700 })
    await chmod(this.#tempDir, 0o700)
    const tmpPath = join(this.#tempDir, `upload-${randomUUID()}.tmp`)
    this.#handle = await open(tmpPath, 'wx', 0o600)
    this.#tmpPath = tmpPath
    return this.#handle
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (chunk.byteLength === 0) return
    const handle = await this.#ensureOpen()
    await handle.write(chunk)
  }

  async finalize(): Promise<{ tmpPath: string }> {
    const handle = await this.#ensureOpen()
    await handle.close()
    this.#handle = null
    return { tmpPath: this.#tmpPath! }
  }

  async cleanup(): Promise<void> {
    const handle = this.#handle
    this.#handle = null
    const tmpPath = this.#tmpPath
    this.#tmpPath = null
    // Always close the open handle BEFORE unlinking so Windows/NFS never fails with EBUSY.
    if (handle) {
      await handle.close().catch(() => {})
    }
    if (tmpPath) {
      await unlink(tmpPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          debug('temp file cleanup failed for %s: %s', tmpPath, error.message)
        }
      })
    }
  }
}

async function* iterateRequestWithTimeouts(
  request: MultipartRequestLike,
  readTimeoutMs: number,
  idleTimeoutMs: number,
  signal?: AbortSignal
): AsyncGenerator<Buffer> {
  if (request.readableEnded === true || request.destroyed === true) {
    throw new E_UPLOAD_INVALID_MULTIPART(
      'Request body stream has already been consumed or destroyed.'
    )
  }
  const stream = request.body ?? request
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw new E_UPLOAD_INVALID_MULTIPART('Request body is not readable.')
  }
  if (signal?.aborted) {
    throw new E_UPLOAD_TIMEOUT('Upload aborted by caller signal.', { cause: signal.reason })
  }

  const iterator = (stream as AsyncIterable<Uint8Array | Buffer | string>)[Symbol.asyncIterator]()
  const deadline = Date.now() + readTimeoutMs

  try {
    while (true) {
      const remainingTotal = deadline - Date.now()
      if (remainingTotal <= 0) {
        throw new E_UPLOAD_TIMEOUT(`Upload exceeded readTimeoutMs (${readTimeoutMs}ms).`)
      }
      const stepTimeout = Math.min(remainingTotal, idleTimeoutMs)

      const nextResult = await new Promise<IteratorResult<Uint8Array | Buffer | string>>(
        (resolve, reject) => {
          let settled = false
          const onAbort = () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            reject(
              new E_UPLOAD_TIMEOUT('Upload aborted by caller signal.', { cause: signal?.reason })
            )
          }
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            signal?.removeEventListener('abort', onAbort)
            const totalExceeded = Date.now() >= deadline
            reject(
              new E_UPLOAD_TIMEOUT(
                totalExceeded
                  ? `Upload exceeded readTimeoutMs (${readTimeoutMs}ms).`
                  : `Upload stalled longer than idleTimeoutMs (${idleTimeoutMs}ms).`
              )
            )
          }, stepTimeout)

          signal?.addEventListener('abort', onAbort, { once: true })

          iterator.next().then(
            (result) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              signal?.removeEventListener('abort', onAbort)
              resolve(result)
            },
            (error) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              signal?.removeEventListener('abort', onAbort)
              reject(error)
            }
          )
        }
      )

      if (nextResult.done) break
      const raw = nextResult.value
      yield typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw)
    }
  } catch (error) {
    await iterator.return?.().catch(() => {})
    throw error
  }
}

type ParserState =
  'preamble' | 'after-boundary' | 'headers' | 'file-body' | 'field-body' | 'epilogue'

/**
 * Incrementally streams a single-file `multipart/form-data` request straight into `sink`
 * (memory or `0o600` temp file) without ever buffering the whole body in RAM.
 */
async function streamMultipart(
  request: MultipartRequestLike,
  rules: UploadRules,
  sink: FileSink
): Promise<{
  field: string
  filename: string
  contentType: string | null
  detectedFormat: string
  sizeBytes: number
  sha256: string
  fields: Record<string, string>
  content?: Buffer
  tmpPath?: string
}> {
  const resolved = resolveUploadRules(rules)
  const boundary = parseBoundary(readSingleHeader(request.headers, 'content-type'))

  const declaredLength = readSingleHeader(request.headers, 'content-length')
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim()
    if (!/^\d+$/.test(trimmed)) {
      throw new E_UPLOAD_INVALID_MULTIPART('Malformed Content-Length header.')
    }
    const parsedLength = Number(trimmed)
    if (!Number.isSafeInteger(parsedLength) || parsedLength > resolved.maxTotalBytes) {
      throw new E_UPLOAD_TOO_LARGE('Multipart request exceeds the allowed size limit.')
    }
  }

  const firstBoundary = Buffer.from(`--${boundary}`)
  const nextBoundary = Buffer.from(`\r\n--${boundary}`)
  const fields = Object.create(null) as Record<string, string>
  let fieldCount = 0
  let totalBytes = 0
  let epilogueBytes = 0

  let state: ParserState = 'preamble'
  let buffer: Buffer = Buffer.alloc(0)

  let activeFieldName: string | null = null
  let activeFieldChunks: Buffer[] = []
  let activeFieldSize = 0

  let seenFile = false
  let fileFilename = ''
  let fileContentType: string | null = null
  let fileSize = 0
  const fileHash = createHash('sha256')
  const contentVerifier = new StreamingContentVerifier(resolved.allowedFormats)

  const feedFileBytes = async (chunk: Buffer) => {
    if (chunk.byteLength === 0) return
    fileSize += chunk.byteLength
    if (fileSize > resolved.maxBytes) {
      throw new E_UPLOAD_TOO_LARGE(`Uploaded file exceeds the ${resolved.maxBytes}-byte limit.`)
    }
    fileHash.update(chunk)
    contentVerifier.update(chunk)
    await sink.write(chunk)
  }

  const feedFieldBytes = (chunk: Buffer) => {
    if (chunk.byteLength === 0) return
    activeFieldSize += chunk.byteLength
    if (activeFieldSize > resolved.maxFieldBytes) {
      throw new E_UPLOAD_TOO_LARGE(
        `Form field "${activeFieldName}" exceeds the ${resolved.maxFieldBytes}-byte limit.`
      )
    }
    activeFieldChunks.push(Buffer.from(chunk))
  }

  const finishField = () => {
    const combined = Buffer.concat(activeFieldChunks, activeFieldSize)
    let value: string
    try {
      value = new TextDecoder('utf-8', { fatal: true }).decode(combined)
    } catch (error) {
      throw new E_UPLOAD_INVALID_MULTIPART(`Form field "${activeFieldName}" is not valid UTF-8.`, {
        cause: error,
      })
    }
    fields[activeFieldName!] = value
    activeFieldName = null
    activeFieldChunks = []
    activeFieldSize = 0
  }

  const advance = async () => {
    while (true) {
      if (state === 'preamble') {
        const idx = buffer.indexOf(firstBoundary)
        if (idx === -1) {
          if (buffer.byteLength > MAX_PREAMBLE_BYTES + firstBoundary.byteLength) {
            throw new E_UPLOAD_INVALID_MULTIPART('Multipart boundary not found in request body.')
          }
          return
        }
        // RFC 2046: boundary must begin at start of body or immediately after CRLF.
        if (idx > 0 && !(idx >= 2 && buffer[idx - 2] === 0x0d && buffer[idx - 1] === 0x0a)) {
          throw new E_UPLOAD_INVALID_MULTIPART('Malformed multipart preamble before boundary.')
        }
        if (idx > MAX_PREAMBLE_BYTES) {
          throw new E_UPLOAD_INVALID_MULTIPART('Multipart preamble exceeds limit.')
        }
        buffer = buffer.subarray(idx + firstBoundary.byteLength)
        state = 'after-boundary'
        continue
      }

      if (state === 'after-boundary') {
        if (buffer.byteLength < 2) return
        if (buffer.subarray(0, 2).equals(DOUBLE_DASH)) {
          buffer = buffer.subarray(2)
          state = 'epilogue'
          continue
        }
        if (buffer.subarray(0, 2).equals(CRLF)) {
          buffer = buffer.subarray(2)
          state = 'headers'
          continue
        }
        throw new E_UPLOAD_INVALID_MULTIPART('Malformed multipart boundary framing.')
      }

      if (state === 'headers') {
        const headerEnd = buffer.indexOf(CRLF_CRLF)
        if (headerEnd === -1) {
          if (buffer.byteLength > MAX_PART_HEADER_BYTES + CRLF_CRLF.byteLength) {
            throw new E_UPLOAD_INVALID_MULTIPART('Multipart part headers exceed size limit.')
          }
          return
        }
        if (headerEnd > MAX_PART_HEADER_BYTES) {
          throw new E_UPLOAD_INVALID_MULTIPART('Multipart part headers exceed size limit.')
        }
        const partHeaders = parsePartHeaders(buffer.subarray(0, headerEnd))
        buffer = buffer.subarray(headerEnd + CRLF_CRLF.byteLength)

        if (partHeaders.filename !== null) {
          if (partHeaders.name !== resolved.field) {
            throw new E_UPLOAD_INVALID_MULTIPART(`Unexpected file field "${partHeaders.name}".`)
          }
          if (seenFile) {
            throw new E_UPLOAD_INVALID_MULTIPART('Exactly one file part is allowed.')
          }
          if (Object.hasOwn(fields, partHeaders.name)) {
            throw new E_UPLOAD_INVALID_MULTIPART(
              `Field "${partHeaders.name}" cannot be sent as both text and file.`
            )
          }
          const { extensionSource, displayName } = sanitizeClientFilename(partHeaders.filename)
          checkExtension(extensionSource, resolved.allowedExtensions)
          seenFile = true
          fileFilename = displayName
          fileContentType = partHeaders.contentType
          state = 'file-body'
        } else {
          if (partHeaders.name === resolved.field) {
            throw new E_UPLOAD_INVALID_MULTIPART(
              `File field "${resolved.field}" must be sent as a file part, not a scalar field.`
            )
          }
          fieldCount += 1
          if (fieldCount > resolved.maxFields) {
            throw new E_UPLOAD_INVALID_MULTIPART(
              `Too many form fields (maximum ${resolved.maxFields}).`
            )
          }
          if (Object.hasOwn(fields, partHeaders.name)) {
            throw new E_UPLOAD_INVALID_MULTIPART(`Duplicate form field "${partHeaders.name}".`)
          }
          activeFieldName = partHeaders.name
          activeFieldChunks = []
          activeFieldSize = 0
          state = 'field-body'
        }
        continue
      }

      if (state === 'file-body' || state === 'field-body') {
        const idx = buffer.indexOf(nextBoundary)
        if (idx !== -1) {
          const tail = buffer.subarray(0, idx)
          if (state === 'file-body') {
            await feedFileBytes(tail)
            if (fileSize === 0) {
              throw new E_UPLOAD_INVALID_MULTIPART('Uploaded file is empty.')
            }
          } else {
            feedFieldBytes(tail)
            finishField()
          }
          buffer = buffer.subarray(idx + nextBoundary.byteLength)
          state = 'after-boundary'
          continue
        }

        // Retain only enough tail bytes to catch a boundary split across incoming chunks.
        const keep = nextBoundary.byteLength - 1
        if (buffer.byteLength > keep) {
          const safeChunk = buffer.subarray(0, buffer.byteLength - keep)
          if (state === 'file-body') {
            await feedFileBytes(safeChunk)
          } else {
            feedFieldBytes(safeChunk)
          }
          buffer = buffer.subarray(buffer.byteLength - keep)
        }
        return
      }

      // Epilogue: allow only optional trailing CRLF / whitespace after `--boundary--`.
      if (buffer.byteLength > 0) {
        epilogueBytes += buffer.byteLength
        if (epilogueBytes > MAX_EPILOGUE_BYTES) {
          throw new E_UPLOAD_INVALID_MULTIPART('Multipart epilogue exceeds allowed size.')
        }
        for (const byte of buffer) {
          if (byte !== 0x0d && byte !== 0x0a && byte !== 0x20 && byte !== 0x09) {
            throw new E_UPLOAD_INVALID_MULTIPART(
              'Unexpected trailing content after closing multipart boundary.'
            )
          }
        }
        buffer = Buffer.alloc(0)
      }
      return
    }
  }

  try {
    for await (const chunk of iterateRequestWithTimeouts(
      request,
      resolved.readTimeoutMs,
      resolved.idleTimeoutMs,
      resolved.signal
    )) {
      totalBytes += chunk.byteLength
      if (totalBytes > resolved.maxTotalBytes) {
        throw new E_UPLOAD_TOO_LARGE('Multipart request exceeds the allowed size limit.')
      }
      buffer = buffer.byteLength === 0 ? chunk : Buffer.concat([buffer, chunk])
      await advance()
    }

    const getState = (): ParserState => state
    if (getState() !== 'epilogue') {
      throw new E_UPLOAD_INVALID_MULTIPART('Unterminated multipart request body.')
    }
    if (!seenFile) {
      throw new E_UPLOAD_INVALID_MULTIPART(`Missing required file field "${resolved.field}".`)
    }

    const detectedFormat = contentVerifier.finalize()
    if (!detectedFormat) {
      throw new E_UPLOAD_UNSUPPORTED_FORMAT(
        'Uploaded file content does not match an allowed format.'
      )
    }

    const finalized = await sink.finalize()
    return {
      field: resolved.field,
      filename: fileFilename,
      contentType: fileContentType,
      detectedFormat,
      sizeBytes: fileSize,
      sha256: fileHash.digest('hex'),
      fields,
      ...finalized,
    }
  } catch (error) {
    await sink.cleanup()
    throw error
  }
}

/** Internal helper: streams a validated single-file upload into memory. */
export async function parseMultipartToMemory(
  request: MultipartRequestLike,
  rules: UploadRules
): Promise<MemoryUploadResult> {
  const result = await streamMultipart(request, rules, new MemoryFileSink())
  return {
    field: result.field,
    filename: result.filename,
    contentType: result.contentType,
    detectedFormat: result.detectedFormat,
    sizeBytes: result.sizeBytes,
    sha256: result.sha256,
    fields: result.fields,
    content: result.content!,
  }
}

/** Internal helper: streams a validated single-file upload straight to a private `0o600` temp file. */
export async function parseMultipartToTempFile(
  request: MultipartRequestLike,
  rules: UploadRules,
  tempDir: string
): Promise<TempFileUploadResult> {
  const result = await streamMultipart(request, rules, new TempFileSink(tempDir))
  return {
    field: result.field,
    filename: result.filename,
    contentType: result.contentType,
    detectedFormat: result.detectedFormat,
    sizeBytes: result.sizeBytes,
    sha256: result.sha256,
    fields: result.fields,
    tmpPath: result.tmpPath!,
  }
}
