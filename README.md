# Upload Guard for AdonisJS

[![coverage](https://codecov.io/gh/Kevinjohn/oss-adonisjs-upload-guard/branch/main/graph/badge.svg)](https://app.codecov.io/gh/Kevinjohn/oss-adonisjs-upload-guard)
[![checks](https://github.com/Kevinjohn/oss-adonisjs-upload-guard/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kevinjohn/oss-adonisjs-upload-guard/actions/workflows/checks.yml)
[![Node.js 24.11.1+](https://img.shields.io/badge/node-%3E%3D24.11.1-339933)](package.json)
[![AdonisJS 7](https://img.shields.io/badge/AdonisJS-7-5a45ff)](https://adonisjs.com)

> Pre-release (`0.1.3`). Installed from GitHub releases; not published to npm.

Post-auth bounded multipart upload intake, magic-byte & full-stream UTF-8 verification, Slowloris
protection, private temporary files and optional single-use digest-bound staging for
AdonisJS 7 applications:

- Incremental streaming `multipart/form-data` parser (`UploadGuard.readSingle` and `UploadGuard.withTempFile`) with `0o700` / `0o600` private temp files
- Tightened magic-byte checks (PNG, JPEG, WebP, PDF), full-stream UTF-8 + NUL verification (`csv-utf8`, `text-utf8`) and full JSON syntax validation (`json-utf8`)
- Per-guard concurrency limiter (`429` with `Retry-After`) and per-request / idle timeouts (`408`)
- Optional two-step private staging (`FsStagingDisk`, `MemoryStagingStore`, and `@kevinjohn/adonisjs-upload-guard/lucid` `LucidStagingStore` for SQLite and PostgreSQL 16)

## Why use it

- **No pre-auth `/tmp` writes.** Pair with `bodyparser.multipart.autoProcess = false` (enforced by
  `assertBodyParserSafe(bodyParserConfig)`) so unauthenticated requests never write to disk before
  route auth, scope and rate-limit middleware run.
- **True streaming temp-file intake.** `withTempFile()` streams incoming chunks straight to an
  exclusive `0o600` temp file inside a `0o700` directory while computing SHA-256 and verifying the
  full UTF-8 stream, then attempts to unlink the temp file when the callback finishes or throws.
  Cleanup errors are surfaced. If the callback also failed, both errors are reported.
- **Anti-smuggling MIME parser.** Rejects duplicate `Content-Type` / `Content-Length` headers,
  duplicate MIME parameters, duplicate part headers, `Content-Transfer-Encoding`, trailing epilogue
  smuggling, prototype-polluting field names and scalar/file collisions.
- **Single-use staging.** `stage()` returns `content` for preview. `consume()` first claims an
  unexpired record matching `uploadId`, `scopeId`, `actorId` and `purpose`. It then checks the
  stored digest and freshly read bytes against `expectedSha256`. With `LucidStagingStore`, pass
  the transaction to `consume()` and let errors propagate so rollback restores the claim.
  Without a transaction, a failed digest check spends the claim. See [private staging](docs/guide/staging.md)
  for cleanup and retry behavior.

## Install

Requires Node.js 24.11.1+, `@adonisjs/core ^7.0.0`, and optionally `@adonisjs/lucid ^22.0.0` and
`@adonisjs/assembler ^8.0.0` for database-backed staging
([0.1.3 release notes](https://github.com/Kevinjohn/oss-adonisjs-upload-guard/releases/tag/v0.1.3)):

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-upload-guard/releases/download/v0.1.3/kevinjohn-adonisjs-upload-guard-0.1.3.tgz
```

If you use `LucidStagingStore`, publish the `staged_uploads` migration:

```sh
node ace configure @kevinjohn/adonisjs-upload-guard
node ace migration:run
```

## Disable global multipart auto-processing

In `config/bodyparser.ts`, set `multipart.autoProcess = false` and verify at boot:

```ts
import bodyParserConfig from '#config/bodyparser'
import { assertBodyParserSafe } from '@kevinjohn/adonisjs-upload-guard'

assertBodyParserSafe(bodyParserConfig)
```

## Bounded intake (`readSingle` and `withTempFile`)

```ts
import type { HttpContext } from '@adonisjs/core/http'
import { UploadGuard, type UploadRules } from '@kevinjohn/adonisjs-upload-guard'

const uploadGuard = new UploadGuard({
  tempDir: '/var/app/tmp/uploads',
  maxConcurrentUploads: 4,
})

// Reuse this instance across routes that should share the same concurrency budget.

const csvRules: UploadRules = {
  field: 'file',
  maxBytes: 2 * 1024 * 1024,
  allowedFormats: ['csv-utf8'],
  allowedExtensions: ['csv'],
  readTimeoutMs: 30_000,
  idleTimeoutMs: 10_000,
}

export default class ImportsController {
  async store(ctx: HttpContext) {
    return uploadGuard.withTempFile(ctx, csvRules, async (upload) => {
      // upload.tmpPath is a private 0o600 file. Cleanup is attempted on return or throw.
      return { filename: upload.filename, sha256: upload.sha256, sizeBytes: upload.sizeBytes }
    })
  }
}
```

## Two-step private staging with Lucid

Import `LucidStagingStore` from `@kevinjohn/adonisjs-upload-guard/lucid` (non-Lucid consumers never
need `@adonisjs/lucid` installed):

```ts
import db from '@adonisjs/lucid/services/db'
import { FsStagingDisk, UploadGuard } from '@kevinjohn/adonisjs-upload-guard'
import { LucidStagingStore } from '@kevinjohn/adonisjs-upload-guard/lucid'

const uploadGuard = new UploadGuard({
  tempDir: '/var/app/tmp/uploads',
  staging: {
    store: new LucidStagingStore(db),
    disk: new FsStagingDisk('/var/app/storage/staged-uploads'),
    defaultTtlSeconds: 900,
  },
})

// Step 1: stage and preview using staged.content
const staged = await uploadGuard.stage(ctx, csvRules, {
  scopeId: org.id,
  actorId: user.id,
  purpose: 'clients-import',
})

// Step 2: atomically claim once inside your persistence transaction
await db.transaction(async (trx) => {
  const { content } = await uploadGuard.consume({
    uploadId: staged.uploadId,
    scopeId: org.id,
    actorId: user.id,
    purpose: 'clients-import',
    expectedSha256: staged.sha256,
    trx,
  })
  // Persist rows using trx; if trx rolls back, the staged row and disk blob stay intact for retry.
})
```

## Errors

Import typed exceptions individually or through the `errors` namespace:

| Export alias                      | Status | When raised                                                                                |
| --------------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `E_UPLOAD_INVALID_MULTIPART`      | `400`  | Malformed `multipart/form-data`, smuggling attempt, missing/extra file or bad UTF-8 scalar |
| `E_UPLOAD_TOO_LARGE`              | `413`  | File, scalar field, `Content-Length` or total request body exceeds `UploadRules`           |
| `E_UPLOAD_UNSUPPORTED_FORMAT`     | `415`  | Extension, magic bytes, UTF-8/NUL check, JSON parse or custom verifier rejected            |
| `E_UPLOAD_TIMEOUT`                | `408`  | Request exceeded `readTimeoutMs`, `idleTimeoutMs` or caller `AbortSignal`                  |
| `E_UPLOAD_TOO_MANY_CONCURRENT`    | `429`  | This guard's concurrency limit is saturated (default `handle()` sets `Retry-After`)        |
| `E_STAGED_UPLOAD_UNAVAILABLE`     | `404`  | Staged upload absent, expired, already consumed or owned by another scope/actor/purpose    |
| `E_STAGED_UPLOAD_DIGEST_MISMATCH` | `409`  | Stored or live disk SHA-256 does not match `expectedSha256`                                |
| `E_STAGED_UPLOAD_INVALID_KEY`     | `400`  | Storage key does not match the managed `staged_<32 hex>` namespace                         |

Developer configuration errors (blank `tempDir`, invalid `UploadRules`, `autoProcess !== false` or
unconfigured staging) throw `InvalidArgumentsException` or `RuntimeException` from
`@adonisjs/core/exceptions`.

## Supported versions

- Node.js `>=24.11.1`
- `@adonisjs/core` `^7.0.0`
- `@adonisjs/lucid` `^22.0.0` (optional — required only for `@kevinjohn/adonisjs-upload-guard/lucid`)
- `@adonisjs/assembler` `^8.0.0` (optional — dev dependency for `node ace configure`)
- TypeScript `^5.9.3 || ^6.0.3` (optional)

## Where to go next

- [Searchable documentation](https://kevinjohn.github.io/oss-adonisjs-upload-guard/) and [documentation on GitHub](docs/README.md) cover intake rules, Slowloris timeouts, staging and the generated API reference.
- **User stories**: [user-stories/README.md](user-stories/README.md) — source-reviewed security and staging contracts.
- **Design decisions**: [DECISIONS.md](DECISIONS.md) — streaming architecture, transaction hooks and `VOC-3` departure record.
- **Project files**: [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](.github/CONTRIBUTING.md), [SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE.md)
