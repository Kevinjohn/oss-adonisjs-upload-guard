# Getting started

## Install

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-upload-guard/releases/download/v0.1.4/kevinjohn-adonisjs-upload-guard-0.1.4.tgz
```

## Disable global multipart auto-processing

```ts
// config/bodyparser.ts
import { defineConfig } from '@adonisjs/core/bodyparser'

export default defineConfig({
  multipart: {
    autoProcess: false,
  },
})
```

Assert at boot so configuration drift fails fast:

```ts
import bodyParserConfig from '#config/bodyparser'
import { assertBodyParserSafe } from '@kevinjohn/adonisjs-upload-guard'

assertBodyParserSafe(bodyParserConfig)
```

## Bounded intake

```ts
import { UploadGuard } from '@kevinjohn/adonisjs-upload-guard'

const uploadGuard = new UploadGuard({
  tempDir: '/var/app/tmp/uploads',
  maxConcurrentUploads: 4,
})

const result = await uploadGuard.withTempFile(
  ctx,
  {
    field: 'file',
    maxBytes: 2 * 1024 * 1024,
    allowedFormats: ['csv-utf8'],
    allowedExtensions: ['csv'],
  },
  async (upload) => {
    // Process upload.tmpPath. Cleanup is attempted on return or throw.
    return upload.sha256
  }
)
```

`maxConcurrentUploads` defaults to four per `UploadGuard` instance. Reuse the same guard across
routes that should share a limit.

## Verify bytes outside multipart intake

Use the exported `sniffContent` helper when the application already has a byte buffer and wants
to check it against the same ordered format rules. The standalone helper gives a custom verifier
a copy of all supplied bytes. Multipart intake instead passes custom verifiers at most the first
64 KiB. Built-in UTF-8 and JSON checks inspect the full stream.

```ts
import { sniffContent, type CustomFormatRule } from '@kevinjohn/adonisjs-upload-guard'

const existingBytes = Buffer.from([0x52, 0x50, 0x01])
const signatureRule: CustomFormatRule = {
  kind: 'custom',
  label: 'report-v1',
  verify(bytes) {
    return bytes.length >= 2 && bytes[0] === 0x52 && bytes[1] === 0x50
  },
}

const detected = sniffContent(existingBytes, [signatureRule, 'pdf'])
if (detected === null) throw new Error('Unsupported file content')
```

The helper returns the first matching label or `null`. Text checks reject invalid UTF-8 and NUL
bytes. JSON also must parse. CSV structure remains the caller's responsibility. See
[US-UPLOAD-01](../../user-stories/US-UPLOAD-01-identify-content.md) for the full contract.
