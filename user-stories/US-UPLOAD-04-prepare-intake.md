# US-UPLOAD-04 — Prepare private upload intake

As a host developer, I want to configure manual multipart handling so that my route controls when uploads begin.

**Status:** Operator
**Access:** Host boot configuration and a writable private directory
**Entry:** Set `multipart.autoProcess` to `false`, call `assertBodyParserSafe` and construct `UploadGuard`
**Documentation:** [Guide](../docs/guide/getting-started.md)
**Source:** [upload_guard.ts](../src/upload_guard.ts)
**Coverage:** [upload_guard.spec.ts](../tests/upload_guard.spec.ts)

## Acceptance criteria

- The boot assertion requires explicit `false`. A missing setting, `true` or a route list fails. Fix the setting before serving requests.
- Supply a nonempty `tempDir` and optionally a positive `maxConcurrentUploads` (default four per guard). Share the guard to share that budget. `now` can supply a clock for tests.
- A configured `staging` backend needs a store and disk. Omit it for direct intake only. The guard does not authenticate the request.

## User flow

```mermaid
flowchart TD
    A["Disable automatic multipart handling"] --> B{"Boot assertion passes?"}
    B -->|No| A
    B -->|Yes| C["Set a private directory and concurrency budget"]
    C --> D["Share the guard across authorized routes"]
```

## Code flow

```mermaid
flowchart TD
    A["Host calls assertBodyParserSafe"] -->|Setting unsafe| B["Throw RuntimeException"]
    A -->|Explicit false| C["Host constructs UploadGuard"]
    C --> D["defineConfig validates settings"]
    D -->|Invalid| E["InvalidArgumentsException"]
    D -->|Valid| F["Retain config, clock and per-instance limit"]
```

**Code references:** [upload_guard.ts](../src/upload_guard.ts), [types.ts](../src/types.ts)
