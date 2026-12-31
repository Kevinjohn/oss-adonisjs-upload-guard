# Roles and shared rules

Current means available under the stated conditions. Operator covers setup and maintenance. These labels describe availability. Test links identify supporting scenarios.

The host authenticates the actor, checks scope and applies rate limits before intake. An operator owns the private directories, database and cleanup schedule. See the [decisions](../DECISIONS.md), [public exports](../index.ts) and [input types](../src/types.ts).

## Intake rules

Pass an HTTP context or raw multipart request. Set `field` to a permitted nonempty name, `maxBytes` to a positive file limit and `allowedFormats` to a nonempty ordered list. Optional `allowedExtensions` ignores leading dots and case. Scalar fields default to eight (`maxFields`, zero disables them) and 4,096 bytes each (`maxFieldBytes`). The default `maxTotalBytes` includes `maxBytes`, the scalar budget, 8,192 bytes per allowed field plus two parts, and 8,192 additional bytes. Override the positive read and idle deadlines with `readTimeoutMs` and `idleTimeoutMs` (30,000 and 10,000 ms). An optional `signal` cancels the read.

A successful intake includes `field`, sanitized `filename`, reported `contentType`, `detectedFormat`, `sizeBytes`, `sha256` and scalar `fields`. Never derive storage paths from the client filename. See [multipart handling](../src/multipart_stream.ts).
