# US-UPLOAD-01 — Identify an allowed file format

As an application developer, I want to check the actual bytes so that I can reject an unsupported file before processing it.

**Status:** Current
**Access:** Host code with the bytes and an ordered format list
**Entry:** `sniffContent(sample, allowedFormats)`
**Documentation:** [Guide](../docs/guide/getting-started.md#verify-bytes-outside-multipart-intake)
**Source:** [content_sniff.ts](../src/content_sniff.ts)
**Coverage:** [content_sniff.spec.ts](../tests/content_sniff.spec.ts)

## Acceptance criteria

- Pass a `Uint8Array`. The first matching rule supplies the label. The helper returns `null` on no match. In a multipart request, a missing match rejects the upload.
- `png`, `jpeg`, `webp` and `pdf` inspect signatures. `text-utf8` and `csv-utf8` require valid UTF-8 without NUL. CSV structure is the caller's responsibility. `json-utf8` additionally requires valid JSON.
- A custom rule supplies `kind: 'custom'`, `label` and `verify(sample)`. Only literal `true` matches. An exception stops verification and propagates to the caller. The standalone helper copies the supplied bytes. Multipart verification supplies a copy of at most the first 64 KiB, checks text throughout the stream and buffers decoded JSON when requested.

## User flow

```mermaid
flowchart TD
    A["Choose acceptable formats"] --> B["Check file bytes in order"]
    B -->|Match| C["Use the first matching label"]
    B -->|No match| D["Reject the file or request another"]
    B -->|Verifier throws| E["Handle the verification failure"]
```

## Code flow

```mermaid
flowchart TD
    A["sniffContent checks rules against supplied bytes"] -->|Match| B["Return the first matching label"]
    A -->|No match| C["Return null"]
    A -->|Custom verify throws| D["Propagate the exception"]
    E["streamMultipart feeds chunks to StreamingContentVerifier.update"] --> F["finalize checks the sample and full-stream text results"]
    F -->|Match| G["Continue with detectedFormat"]
    F -->|No match| H["E_UPLOAD_UNSUPPORTED_FORMAT"]
    H --> I["Clean up the sink and rethrow"]
    F -->|Custom verify throws| I
```

**Code references:** [content_sniff.ts](../src/content_sniff.ts), [multipart_stream.ts](../src/multipart_stream.ts), [types.ts](../src/types.ts)
