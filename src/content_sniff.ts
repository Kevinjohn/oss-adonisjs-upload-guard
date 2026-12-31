import type { AllowedFormat, BuiltinFormat } from './types.ts'

const SNIFF_SAMPLE_BYTES = 64 * 1024

function startsWithBytes(sample: Uint8Array, prefix: readonly number[]): boolean {
  if (sample.length < prefix.length) return false
  for (const [index, byte] of prefix.entries()) {
    if (sample[index] !== byte) return false
  }
  return true
}

function matchesBinaryBuiltin(sample: Uint8Array, format: BuiltinFormat): boolean {
  switch (format) {
    case 'png':
      // 8-byte PNG signature + 4-byte length + IHDR chunk header + 13-byte IHDR data + 4-byte CRC (>= 33 bytes).
      return (
        sample.length >= 33 &&
        startsWithBytes(sample, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) &&
        sample[12] === 0x49 &&
        sample[13] === 0x48 &&
        sample[14] === 0x44 &&
        sample[15] === 0x52
      )
    case 'jpeg':
      // SOI (FF D8) + marker prefix (FF) + valid non-stuffing marker byte.
      return (
        sample.length >= 4 &&
        startsWithBytes(sample, [0xff, 0xd8, 0xff]) &&
        sample[3] !== 0x00 &&
        sample[3] !== 0xff
      )
    case 'webp': {
      // RIFF <size:4> WEBP <VP8 |VP8L|VP8X> (>= 16 bytes).
      if (
        sample.length < 16 ||
        !startsWithBytes(sample, [0x52, 0x49, 0x46, 0x46]) ||
        sample[8] !== 0x57 ||
        sample[9] !== 0x45 ||
        sample[10] !== 0x42 ||
        sample[11] !== 0x50
      ) {
        return false
      }
      const chunkTag = String.fromCharCode(sample[12], sample[13], sample[14], sample[15])
      return chunkTag === 'VP8 ' || chunkTag === 'VP8L' || chunkTag === 'VP8X'
    }
    case 'pdf':
      // %PDF-1.<digit> or %PDF-2.<digit> (>= 8 bytes).
      return (
        sample.length >= 8 &&
        startsWithBytes(sample, [0x25, 0x50, 0x44, 0x46, 0x2d]) &&
        (sample[5] === 0x31 || sample[5] === 0x32) &&
        sample[6] === 0x2e &&
        sample[7] >= 0x30 &&
        sample[7] <= 0x39
      )
    default:
      return false
  }
}

function isValidUtf8Text(sample: Uint8Array): boolean {
  if (sample.length === 0) return false
  for (const byte of sample) {
    if (byte === 0) return false
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample)
    return true
  } catch {
    return false
  }
}

function isValidJsonText(text: string): boolean {
  const normalized = text.replace(/^\uFEFF/, '').trim()
  if (!normalized.startsWith('{') && !normalized.startsWith('[')) return false
  try {
    JSON.parse(normalized)
    return true
  } catch {
    return false
  }
}

/**
 * Stateful streaming content verifier used during multipart intake so UTF-8 text, CSV and JSON
 * rules verify the **entire** file stream (catching NUL bytes and invalid UTF-8 beyond 64 KiB and
 * never rejecting valid multi-byte UTF-8 sequences that cross the 64 KiB sample boundary).
 */
export class StreamingContentVerifier {
  readonly #allowedFormats: readonly AllowedFormat[]
  readonly #needsUtf8Check: boolean
  readonly #needsJsonBuffer: boolean
  readonly #utf8Decoder: InstanceType<typeof TextDecoder> | null
  readonly #sampleChunks: Uint8Array[] = []
  readonly #jsonParts: string[] = []

  #sampleBytes = 0
  #totalBytes = 0
  #utf8Valid = true

  constructor(allowedFormats: readonly AllowedFormat[]) {
    this.#allowedFormats = allowedFormats
    this.#needsUtf8Check = allowedFormats.some(
      (rule) => rule === 'csv-utf8' || rule === 'text-utf8' || rule === 'json-utf8'
    )
    this.#needsJsonBuffer = allowedFormats.includes('json-utf8')
    this.#utf8Decoder = this.#needsUtf8Check ? new TextDecoder('utf-8', { fatal: true }) : null
  }

  /** Feeds one file-body chunk into the streaming verifier. */
  update(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return
    this.#totalBytes += chunk.byteLength

    if (this.#sampleBytes < SNIFF_SAMPLE_BYTES) {
      const needed = SNIFF_SAMPLE_BYTES - this.#sampleBytes
      const slice = chunk.byteLength <= needed ? chunk : chunk.subarray(0, needed)
      this.#sampleChunks.push(Uint8Array.from(slice))
      this.#sampleBytes += slice.byteLength
    }

    if (this.#utf8Decoder && this.#utf8Valid) {
      for (const byte of chunk) {
        if (byte === 0) {
          this.#utf8Valid = false
          return
        }
      }
      try {
        const decoded = this.#utf8Decoder.decode(chunk, { stream: true })
        if (this.#needsJsonBuffer && decoded.length > 0) {
          this.#jsonParts.push(decoded)
        }
      } catch {
        this.#utf8Valid = false
      }
    }
  }

  /** Finalises decoding and returns the matched format label, or `null` when nothing matched. */
  finalize(): string | null {
    if (this.#totalBytes === 0) return null

    if (this.#utf8Decoder && this.#utf8Valid) {
      try {
        const tail = this.#utf8Decoder.decode()
        if (this.#needsJsonBuffer && tail.length > 0) {
          this.#jsonParts.push(tail)
        }
      } catch {
        this.#utf8Valid = false
      }
    }

    const sample = Buffer.concat(this.#sampleChunks, this.#sampleBytes)
    let jsonValid: boolean | null = null

    for (const rule of this.#allowedFormats) {
      if (typeof rule === 'string') {
        if (rule === 'csv-utf8' || rule === 'text-utf8') {
          if (this.#utf8Valid) return rule
          continue
        }
        if (rule === 'json-utf8') {
          if (!this.#utf8Valid) continue
          jsonValid ??= isValidJsonText(this.#jsonParts.join(''))
          if (jsonValid) return rule
          continue
        }
        if (matchesBinaryBuiltin(sample, rule)) return rule
      } else {
        // Isolate custom verifier from mutating our internal buffer; require strict boolean `true`.
        const copy = Uint8Array.from(sample)
        if (rule.verify(copy) === true) return rule.label
      }
    }
    return null
  }
}

/**
 * Verifies all supplied bytes against `allowedFormats` using tightened magic-byte signatures,
 * full UTF-8/NUL checks or `JSON.parse()`. A custom verifier receives an isolated copy of all
 * supplied bytes here. Multipart intake limits its custom-verifier sample to the first 64 KiB,
 * while built-in UTF-8 and JSON checks inspect the full stream. Returns the matched format label
 * or `null` when no allowed format matches. Pure.
 *
 * @example
 * ```ts
 * import { sniffContent } from '@kevinjohn/adonisjs-upload-guard'
 *
 * sniffContent(Buffer.from('name,email\nAda,ada@example.com\n'), ['csv-utf8']) // 'csv-utf8'
 * ```
 */
export function sniffContent(
  sample: Uint8Array,
  allowedFormats: readonly AllowedFormat[]
): string | null {
  for (const rule of allowedFormats) {
    if (typeof rule === 'string') {
      if (rule === 'csv-utf8' || rule === 'text-utf8') {
        if (isValidUtf8Text(sample)) return rule
        continue
      }
      if (rule === 'json-utf8') {
        if (isValidUtf8Text(sample)) {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(sample)
          if (isValidJsonText(text)) return rule
        }
        continue
      }
      if (matchesBinaryBuiltin(sample, rule)) return rule
    } else {
      const copy = Uint8Array.from(sample)
      if (rule.verify(copy) === true) return rule.label
    }
  }
  return null
}
