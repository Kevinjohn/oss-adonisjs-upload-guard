/**
 * Public exports available from `@kevinjohn/adonisjs-upload-guard`.
 *
 * @module upload-guard
 */
export { configure } from './configure.ts'
export { stubsRoot } from './stubs/main.ts'
export { UploadGuard, assertBodyParserSafe, defineConfig } from './src/upload_guard.ts'
export { sniffContent } from './src/content_sniff.ts'
export { FsStagingDisk, MemoryStagingStore } from './src/staging/main.ts'
export {
  E_STAGED_UPLOAD_DIGEST_MISMATCH,
  E_STAGED_UPLOAD_INVALID_KEY,
  E_STAGED_UPLOAD_UNAVAILABLE,
  E_UPLOAD_INVALID_MULTIPART,
  E_UPLOAD_TIMEOUT,
  E_UPLOAD_TOO_LARGE,
  E_UPLOAD_TOO_MANY_CONCURRENT,
  E_UPLOAD_UNSUPPORTED_FORMAT,
  StagedUploadDigestMismatchException,
  StagedUploadInvalidKeyException,
  StagedUploadUnavailableException,
  UploadInvalidMultipartException,
  UploadTimeoutException,
  UploadTooLargeException,
  UploadTooManyConcurrentException,
  UploadUnsupportedFormatException,
} from './src/errors.ts'
export * as errors from './src/errors.ts'
export type {
  AllowedFormat,
  BuiltinFormat,
  ConsumeStagedInput,
  ConsumedUploadResult,
  CustomFormatRule,
  HttpContextLike,
  MemoryUploadResult,
  MultipartRequestLike,
  StageOwnerInput,
  StagedUploadRecord,
  StagedUploadSummary,
  StagingDisk,
  StagingStore,
  StagingTransactionLike,
  TempFileUploadResult,
  UploadGuardConfig,
  UploadMetadata,
  UploadRules,
} from './src/types.ts'
