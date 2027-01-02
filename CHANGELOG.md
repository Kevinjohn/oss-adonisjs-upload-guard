# Changelog

## Unreleased

## 0.1.5 - 2027-01-02

### Changed

- Build and test with patched `minimatch` and `glob` releases. Applications never install them
  through this package, and its published code is unchanged.

## 0.1.4 - 2026-12-31

### Fixed

- Keep live previews available when scheduled cleanup overlaps staging or confirmation.

## 0.1.3 - 2026-12-29

- Remove an unused development dependency. The package API is unchanged.

## 0.1.2 - 2026-12-27

- Move the guides and generated API reference to Astro Starlight. The documentation build checks
  local links, assets and heading anchors in the downloadable site. The published code
  is unchanged.

## 0.1.1 - 2026-12-26

First published release. Version 0.1.0 was prepared but never published. Its
[changelog entry](https://github.com/Kevinjohn/oss-adonisjs-upload-guard/blob/v0.1.1/CHANGELOG.md) lists what the
package contains.

### Tests

- The packed consumer check stages and claims an upload through `LucidStagingStore` on SQLite and PostgreSQL, with the oldest and latest supported peers.

## 0.1.0 - 2026-12-25

- Initial release of `@kevinjohn/adonisjs-upload-guard`.
- Incremental streaming `multipart/form-data` intake (`UploadGuard.readSingle`, `UploadGuard.withTempFile`) with strict quote-aware MIME parameter parsing, anti-smuggling header validation, Slowloris `readTimeoutMs`/`idleTimeoutMs`/`AbortSignal` enforcement, process-wide concurrency limiting (`429` with `Retry-After`) and guaranteed private `0o700`/`0o600` temp-file cleanup.
- Tightened content sniffing (`sniffContent` and full-stream `StreamingContentVerifier`) checking PNG (`IHDR`), JPEG markers, WebP chunk tags, PDF version headers, full-stream fatal UTF-8 + NUL checks beyond 64 KiB, complete `JSON.parse()` for `json-utf8`, and isolated custom verifiers.
- Optional two-step digest- and purpose-bound private staging (`FsStagingDisk` with `O_NOFOLLOW` and `staged_<hex>` namespace isolation, `MemoryStagingStore`, and `@kevinjohn/adonisjs-upload-guard/lucid` `LucidStagingStore` with atomic `DELETE ... RETURNING *`, batched `pruneExpired()`, `trx.after('commit' | 'rollback')` disk coordination, and `node ace configure` migration stub).
