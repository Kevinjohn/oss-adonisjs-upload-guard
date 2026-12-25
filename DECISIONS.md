# Upload Guard architecture decisions

- **Post-auth intake only.** Global multipart auto-processing buffers untrusted bytes to `/tmp`
  before route auth or rate limiting executes. Applications disable `bodyparser.multipart.autoProcess`
  and verify it at boot via `assertBodyParserSafe(bodyParserConfig)`.
- **True streaming temp files.** `withTempFile()` streams incoming chunks directly to an exclusive
  `0o600` file inside a `0o700` directory while computing SHA-256 and verifying the entire UTF-8
  stream incrementally, avoiding full-body RAM buffering and rejecting NUL/invalid UTF-8 bytes
  anywhere in the file.
- **Optional `@adonisjs/lucid` peer isolation.** Root `.`, `./types` and `./staging` contain zero
  imports from `@adonisjs/lucid`. `LucidStagingStore` is exported exclusively from `./lucid` so
  applications without Lucid compile cleanly with `skipLibCheck: false`.
- **Transaction-coordinated blob cleanup.** `consume()` defers disk deletion to `trx.after('commit')`
  when running inside a Lucid transaction so rolled-back transactions never delete a staged file
  whose DB row was restored. `stage()` registers `trx.after('rollback')` cleanup to prevent orphan
  blobs when an outer transaction aborts.
- **Namespace-isolated orphan sweeping.** `FsStagingDisk` restricts every operation and orphan sweep
  strictly to `^staged_[0-9a-f]{32}$` regular files (refusing symlinks via `O_NOFOLLOW` and `lstat`)
  and snapshots disk entries before querying active keys in `pruneExpired()`.

## Departures

1. VOC-3. The package keeps "guard" as the head noun of its package identity and primary class
   (`@kevinjohn/adonisjs-upload-guard` / `UploadGuard`), matching the sibling `oss-adonisjs-origin-guard`
   and `oss-adonisjs-duplicate-request-guard` naming convention. Per-route constraints are named
   `UploadRules` (avoiding Bouncer's reserved `policy` vocabulary).
