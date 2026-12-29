# Getting started

## Install

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-upload-guard/releases/download/v0.1.3/kevinjohn-adonisjs-upload-guard-0.1.3.tgz
```

## Disable global multipart auto-processing

```ts
// config/bodyparser.ts
import { defineConfig } from '@adonisjs/bodyparser'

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
    // Process upload.tmpPath; unlinked automatically on return or throw.
    return upload.sha256
  }
)
```
