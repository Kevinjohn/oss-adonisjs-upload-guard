# US-UPLOAD-02 — Read one bounded multipart file

As a route author, I want to receive one validated file so that my handler can process it within a fixed budget.

**Status:** Current
**Access:** Host-authorized request with an unread body
**Entry:** `guard.readSingle(input, rules)` or `guard.withTempFile(input, rules, callback)`
**Documentation:** [Guide](../docs/guide/getting-started.md#bounded-intake)
**Source:** [upload_guard.ts](../src/upload_guard.ts)
**Coverage:** [upload_guard.spec.ts](../tests/upload_guard.spec.ts)

## Acceptance criteria

- Apply the [intake rules](REFERENCE.md#intake-rules). A saturated guard refuses immediately. Invalid multipart structure, wrong field or format, an extra file, excess size, timeout or cancellation stops intake.
- `readSingle` returns metadata and a `content` buffer. `withTempFile` streams to a private file and calls the async callback with frozen metadata including `tmpPath`. Finish using that path before returning.
- The guard attempts unlink after success or failure. A missing file is harmless. It surfaces callback and cleanup failures together if both fail. The callback result is returned only after successful cleanup.

## User flow

```mermaid
flowchart TD
    A["Submit one file"] --> B{"Fits limits and matches rules?"}
    B -->|No| C["Correct input or retry when capacity returns"]
    B -->|Yes| D{"Storage choice?"}
    D -->|Memory| E["Process the returned bytes"]
    D -->|Temporary file| F["Process the file during the callback"]
    F --> G["Receive the result or handle work and cleanup errors"]
```

## Code flow

```mermaid
flowchart TD
    A["readSingle or withTempFile"] --> B{"#withConcurrencySlot available?"}
    B -->|No| C["E_UPLOAD_TOO_MANY_CONCURRENT"]
    B -->|Yes| D["streamMultipart checks rules and StreamingContentVerifier"]
    D -->|Rejected| E["Abort intake and release slot"]
    D -->|parseMultipartToMemory| F["Return metadata and content"]
    D -->|parseMultipartToTempFile| G["Await callback then attempt unlink"]
    G --> H["Return result or throw work, cleanup or AggregateError"]
```

**Code references:** [upload_guard.ts](../src/upload_guard.ts), [multipart_stream.ts](../src/multipart_stream.ts), [content_sniff.ts](../src/content_sniff.ts)
