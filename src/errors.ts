import { Exception } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Raised when a request is not valid single-file `multipart/form-data` matching the route rules.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_UPLOAD_INVALID_MULTIPART) {
 *   // respond with 400 Bad Request
 * }
 * ```
 */
export class UploadInvalidMultipartException extends Exception {
  static code = 'E_UPLOAD_INVALID_MULTIPART'
  static status = 400
  static message = 'Invalid multipart upload request.'

  constructor(message?: string, options?: { cause?: unknown }) {
    super(message, { cause: options?.cause })
  }
}

/**
 * Raised when an uploaded file, scalar field or total multipart body exceeds the route rules.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_UPLOAD_TOO_LARGE) {
 *   // respond with 413 Payload Too Large
 * }
 * ```
 */
export class UploadTooLargeException extends Exception {
  static code = 'E_UPLOAD_TOO_LARGE'
  static status = 413
  static message = 'Uploaded file exceeds the allowed size limit.'

  constructor(message?: string, options?: { cause?: unknown }) {
    super(message, { cause: options?.cause })
  }
}

/**
 * Raised when uploaded file bytes or extension do not match the route rules' allowed formats.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_UPLOAD_UNSUPPORTED_FORMAT) {
 *   // respond with 415 Unsupported Media Type
 * }
 * ```
 */
export class UploadUnsupportedFormatException extends Exception {
  static code = 'E_UPLOAD_UNSUPPORTED_FORMAT'
  static status = 415
  static message = 'Uploaded file format is not supported.'

  constructor(message?: string, options?: { cause?: unknown }) {
    super(message, { cause: options?.cause })
  }
}

/**
 * Raised when this `UploadGuard` instance's concurrent upload limit is saturated. Share one
 * guard instance across routes that should use the same budget. Separate instances have separate
 * counters.
 * Its default `handle()` sets `Retry-After` and sends `429` JSON so clients back off cleanly.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_UPLOAD_TOO_MANY_CONCURRENT) {
 *   // 429 Too Many Requests with Retry-After header
 * }
 * ```
 */
export class UploadTooManyConcurrentException extends Exception {
  static code = 'E_UPLOAD_TOO_MANY_CONCURRENT'
  static status = 429
  static message = 'Too many concurrent uploads in progress. Try again shortly.'

  readonly retryAfterSeconds: number

  constructor(retryAfterSeconds = 5, options?: { cause?: unknown }) {
    super(undefined, { cause: options?.cause })
    this.retryAfterSeconds = retryAfterSeconds
  }

  /** Sends HTTP 429 JSON with a `Retry-After` header. */
  async handle(error: this, ctx: HttpContext) {
    ctx.response
      .header('Retry-After', String(error.retryAfterSeconds))
      .status(error.status)
      .send({ error: error.message })
  }
}

/**
 * Raised when reading a multipart request exceeds `readTimeoutMs` or `idleTimeoutMs`.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_UPLOAD_TIMEOUT) {
 *   // respond with 408 Request Timeout
 * }
 * ```
 */
export class UploadTimeoutException extends Exception {
  static code = 'E_UPLOAD_TIMEOUT'
  static status = 408
  static message = 'Upload timed out before completing.'

  constructor(message?: string, options?: { cause?: unknown }) {
    super(message, { cause: options?.cause })
  }
}

/**
 * Uniform refusal returned for absent, expired, consumed or cross-actor staged uploads so
 * callers cannot probe whether another actor's upload id exists.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_STAGED_UPLOAD_UNAVAILABLE) {
 *   // respond with 404 Not Found
 * }
 * ```
 */
export class StagedUploadUnavailableException extends Exception {
  static code = 'E_STAGED_UPLOAD_UNAVAILABLE'
  static status = 404
  static message = 'Staged upload is unavailable or has expired.'

  constructor(options?: { cause?: unknown }) {
    super(undefined, { cause: options?.cause })
  }
}

/**
 * Raised when the staged file's verified SHA-256 digest does not match `expectedSha256`.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_STAGED_UPLOAD_DIGEST_MISMATCH) {
 *   // respond with 409 Conflict
 * }
 * ```
 */
export class StagedUploadDigestMismatchException extends Exception {
  static code = 'E_STAGED_UPLOAD_DIGEST_MISMATCH'
  static status = 409
  static message = 'Staged upload digest does not match the confirmed digest.'

  constructor(options?: { cause?: unknown }) {
    super(undefined, { cause: options?.cause })
  }
}

/**
 * Raised when a staging storage key violates the managed storage key format.
 *
 * @example
 * ```ts
 * import { errors } from '@kevinjohn/adonisjs-upload-guard'
 *
 * if (error instanceof errors.E_STAGED_UPLOAD_INVALID_KEY) {
 *   // invalid storage key rejected
 * }
 * ```
 */
export class StagedUploadInvalidKeyException extends Exception {
  static code = 'E_STAGED_UPLOAD_INVALID_KEY'
  static status = 400
  static message = 'Invalid staging storage key.'

  constructor(options?: { cause?: unknown }) {
    super(undefined, { cause: options?.cause })
  }
}

/** Alias of `UploadInvalidMultipartException` matching AdonisJS exception code naming. */
export const E_UPLOAD_INVALID_MULTIPART = UploadInvalidMultipartException
/** Alias of `UploadTooLargeException` matching AdonisJS exception code naming. */
export const E_UPLOAD_TOO_LARGE = UploadTooLargeException
/** Alias of `UploadUnsupportedFormatException` matching AdonisJS exception code naming. */
export const E_UPLOAD_UNSUPPORTED_FORMAT = UploadUnsupportedFormatException
/** Alias of `UploadTooManyConcurrentException` matching AdonisJS exception code naming. */
export const E_UPLOAD_TOO_MANY_CONCURRENT = UploadTooManyConcurrentException
/** Alias of `UploadTimeoutException` matching AdonisJS exception code naming. */
export const E_UPLOAD_TIMEOUT = UploadTimeoutException
/** Alias of `StagedUploadUnavailableException` matching AdonisJS exception code naming. */
export const E_STAGED_UPLOAD_UNAVAILABLE = StagedUploadUnavailableException
/** Alias of `StagedUploadDigestMismatchException` matching AdonisJS exception code naming. */
export const E_STAGED_UPLOAD_DIGEST_MISMATCH = StagedUploadDigestMismatchException
/** Alias of `StagedUploadInvalidKeyException` matching AdonisJS exception code naming. */
export const E_STAGED_UPLOAD_INVALID_KEY = StagedUploadInvalidKeyException
