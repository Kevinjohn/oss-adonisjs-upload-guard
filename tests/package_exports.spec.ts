import { test } from '@japa/runner'
import { readFile } from 'node:fs/promises'

const entrySpecifier = process.env.TEST_BUILT_EXPORTS ? '../build/index.js' : '../index.ts'
const stagingSpecifier = process.env.TEST_BUILT_EXPORTS
  ? '../build/src/staging/main.js'
  : '../src/staging/main.ts'
const lucidSpecifier = process.env.TEST_BUILT_EXPORTS
  ? '../build/src/staging/lucid_staging_store.js'
  : '../src/staging/lucid_staging_store.ts'

test.group('package exports', () => {
  test('root entry exports the exact Lucid-free public API', async ({ assert }) => {
    const mod = await import(entrySpecifier)
    const actualKeys = Object.keys(mod).sort()
    const expectedKeys = [
      'E_STAGED_UPLOAD_DIGEST_MISMATCH',
      'E_STAGED_UPLOAD_INVALID_KEY',
      'E_STAGED_UPLOAD_UNAVAILABLE',
      'E_UPLOAD_INVALID_MULTIPART',
      'E_UPLOAD_TIMEOUT',
      'E_UPLOAD_TOO_LARGE',
      'E_UPLOAD_TOO_MANY_CONCURRENT',
      'E_UPLOAD_UNSUPPORTED_FORMAT',
      'FsStagingDisk',
      'MemoryStagingStore',
      'StagedUploadDigestMismatchException',
      'StagedUploadInvalidKeyException',
      'StagedUploadUnavailableException',
      'UploadGuard',
      'UploadInvalidMultipartException',
      'UploadTimeoutException',
      'UploadTooLargeException',
      'UploadTooManyConcurrentException',
      'UploadUnsupportedFormatException',
      'assertBodyParserSafe',
      'configure',
      'defineConfig',
      'errors',
      'sniffContent',
      'stubsRoot',
    ].sort()
    assert.deepEqual(actualKeys, expectedKeys)
  })

  test('./staging exports non-database staging classes and ./lucid exports LucidStagingStore', async ({
    assert,
  }) => {
    const stagingMod = await import(stagingSpecifier)
    assert.deepEqual(Object.keys(stagingMod).sort(), ['FsStagingDisk', 'MemoryStagingStore'])

    const lucidMod = await import(lucidSpecifier)
    assert.deepEqual(Object.keys(lucidMod).sort(), ['LucidStagingStore'])
  })

  test('exports map matches expected subpaths', async ({ assert }) => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './lucid', './staging', './types'])
  })
})
