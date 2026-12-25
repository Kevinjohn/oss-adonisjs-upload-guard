import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from '@japa/runner'
import { defineConfig as defineBodyParserConfig } from '@adonisjs/bodyparser'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { HttpContextFactory, RequestFactory, ResponseFactory } from '@adonisjs/core/factories/http'
import {
  E_UPLOAD_INVALID_MULTIPART,
  E_UPLOAD_TIMEOUT,
  E_UPLOAD_TOO_LARGE,
  E_UPLOAD_TOO_MANY_CONCURRENT,
  E_UPLOAD_UNSUPPORTED_FORMAT,
  UploadGuard,
  assertBodyParserSafe,
  defineConfig,
  type UploadRules,
} from '../index.ts'
import { buildMultipartPayload, makeMultipartRequest } from './helpers.ts'

const csvRules: UploadRules = {
  field: 'file',
  maxBytes: 1024 * 1024,
  allowedFormats: ['csv-utf8'],
  allowedExtensions: ['.csv'],
}

test.group('UploadGuard intake, security and streaming', () => {
  test('validates real @adonisjs/bodyparser defineConfig and config options', ({ assert }) => {
    const safeBodyParser = defineBodyParserConfig({
      multipart: { autoProcess: false },
    })
    assert.doesNotThrow(() => assertBodyParserSafe(safeBodyParser))

    const unsafeBool = defineBodyParserConfig({
      multipart: { autoProcess: true },
    })
    assert.throws(() => assertBodyParserSafe(unsafeBool), RuntimeException)

    const unsafeRoutes = defineBodyParserConfig({
      multipart: { autoProcess: ['/uploads'] },
    })
    assert.throws(() => assertBodyParserSafe(unsafeRoutes), RuntimeException)

    assert.throws(() => defineConfig({ tempDir: '' }), InvalidArgumentsException)
    assert.throws(
      () => defineConfig({ tempDir: '/tmp/x', maxConcurrentUploads: 0 }),
      InvalidArgumentsException
    )
    assert.throws(
      () =>
        defineConfig({
          tempDir: '/tmp/x',
          staging: { store: {} as never, disk: {} as never, defaultTtlSeconds: 0 },
        }),
      InvalidArgumentsException
    )
    assert.throws(
      () =>
        defineConfig({
          tempDir: '/tmp/x',
          staging: { store: {} as never, disk: {} as never, orphanGraceMs: -1 },
        }),
      InvalidArgumentsException
    )
  })

  test('streams through real Node HTTP server and AdonisJS HttpContext with chunked delivery', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })
    const payload = buildMultipartPayload([
      { name: 'note', body: 'Hello café' },
      {
        name: 'file',
        filename: 'report;v1.csv',
        contentType: 'text/csv',
        body: 'name,email\nAda,ada@example.com\n',
      },
    ])

    let captured: { filename: string; note: string; sha256: string } | null = null
    const server = createServer(async (req, res) => {
      const ctx = new HttpContextFactory()
        .merge({
          request: new RequestFactory().merge({ req, res }).create(),
          response: new ResponseFactory().merge({ req, res }).create(),
        })
        .create()
      const upload = await guard.readSingle(ctx, csvRules)
      captured = {
        filename: upload.filename,
        note: upload.fields.note,
        sha256: upload.sha256,
      }
      ctx.response.status(200).send({ ok: true })
      ctx.response.finish()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as { port: number }).port
      const response = await fetch(`http://127.0.0.1:${port}/upload`, {
        method: 'POST',
        headers: { 'content-type': payload.contentType },
        body: new Uint8Array(payload.body),
      })
      assert.equal(response.status, 200)
      assert.isNotNull(captured)
      assert.equal(captured!.filename, 'report;v1.csv')
      assert.equal(captured!.note, 'Hello café')
      assert.equal(captured!.sha256.length, 64)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('verifies full UTF-8 stream past 64 KiB boundary and rejects NUL bytes past 64 KiB', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })

    // Place a 4-byte emoji straddling byte 65536 (65534 ASCII bytes + 4-byte rocket emoji).
    const validLarge = Buffer.concat([
      Buffer.from('a'.repeat(65534), 'utf8'),
      Buffer.from('🚀\n', 'utf8'),
    ])
    const reqValid = makeMultipartRequest(
      [{ name: 'file', filename: 'big.csv', body: validLarge }],
      { chunkSize: 1024 }
    )

    let seenTmpPath = ''
    const result = await guard.withTempFile(reqValid, csvRules, async (upload) => {
      seenTmpPath = upload.tmpPath
      const info = await stat(upload.tmpPath)
      assert.equal(info.mode & 0o777, 0o600)
      const onDisk = await readFile(upload.tmpPath)
      assert.equal(onDisk.byteLength, validLarge.byteLength)
      return upload.detectedFormat
    })
    assert.equal(result, 'csv-utf8')
    // Temp file is always unlinked after callback completes.
    await assert.rejects(() => stat(seenTmpPath), /ENOENT/)

    // Now place a NUL byte at byte 70,000 (well past 64 KiB) -> MUST be rejected!
    const poisoned = Buffer.concat([Buffer.from('a'.repeat(70_000), 'utf8'), Buffer.from([0x00])])
    const reqPoisoned = makeMultipartRequest(
      [{ name: 'file', filename: 'poison.csv', body: poisoned }],
      { chunkSize: 4096 }
    )
    await assert.rejects(
      () => guard.withTempFile(reqPoisoned, csvRules, async () => 'unreachable'),
      E_UPLOAD_UNSUPPORTED_FORMAT
    )
  })

  test('validates JSON completely during streaming and unlinks temp file when callback throws', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })
    const badJsonReq = makeMultipartRequest([
      { name: 'file', filename: 'data.json', body: '{not: valid' },
    ])
    await assert.rejects(
      () =>
        guard.readSingle(badJsonReq, {
          field: 'file',
          maxBytes: 1024,
          allowedFormats: ['json-utf8'],
          allowedExtensions: ['json'],
        }),
      E_UPLOAD_UNSUPPORTED_FORMAT
    )

    const goodJsonReq = makeMultipartRequest([
      { name: 'file', filename: 'data.json', body: '{"hello":"world"}' },
    ])
    let capturedPath = ''
    await assert.rejects(
      () =>
        guard.withTempFile(
          goodJsonReq,
          { field: 'file', maxBytes: 1024, allowedFormats: ['json-utf8'] },
          async (upload) => {
            capturedPath = upload.tmpPath
            assert.isFrozen(upload)
            throw new Error('Callback exploded')
          }
        ),
      'Callback exploded'
    )
    await assert.rejects(() => stat(capturedPath), /ENOENT/)
  })

  test('blocks MIME smuggling, prototype keys, scalar/file collisions, bidi filenames and extension bypass', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })

    // 1. Duplicate filename= parameter smuggling.
    const dupFilename = makeMultipartRequest([
      { name: 'file', filename: 'ok.csv"; filename="evil.exe', body: 'a\n1\n' },
    ])
    await assert.rejects(() => guard.readSingle(dupFilename, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 2. Content-Transfer-Encoding smuggling.
    const cteReq = makeMultipartRequest([
      {
        name: 'file',
        filename: 'ok.csv',
        extraHeaders: ['Content-Transfer-Encoding: base64'],
        body: 'YQoxCg==',
      },
    ])
    await assert.rejects(() => guard.readSingle(cteReq, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 3. Duplicate part header.
    const dupHeaderReq = makeMultipartRequest([
      {
        name: 'file',
        filename: 'ok.csv',
        contentType: 'text/csv',
        extraHeaders: ['Content-Type: text/plain'],
        body: 'a\n1\n',
      },
    ])
    await assert.rejects(() => guard.readSingle(dupHeaderReq, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 4. RFC 5987 filename*= without filename= is treated as a FILE part (never a scalar!).
    const rfc5987 = makeMultipartRequest([
      { name: 'file', filenameStar: "UTF-8''my%20clients.csv", body: 'a\n1\n' },
    ])
    const rfcResult = await guard.readSingle(rfc5987, csvRules)
    assert.equal(rfcResult.filename, 'my clients.csv')

    // 5. Prototype-polluting scalar field name rejected.
    const protoReq = makeMultipartRequest([
      { name: '__proto__', body: 'polluted' },
      { name: 'file', filename: 'ok.csv', body: 'a\n1\n' },
    ])
    await assert.rejects(() => guard.readSingle(protoReq, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 6. Scalar/file field name collision rejected.
    const collisionReq = makeMultipartRequest([
      { name: 'file', body: 'scalar-shadow' },
      { name: 'file', filename: 'ok.csv', body: 'a\n1\n' },
    ])
    await assert.rejects(() => guard.readSingle(collisionReq, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 7. Invalid UTF-8 scalar field rejected instead of silently replaced with U+FFFD.
    const badUtf8Field = makeMultipartRequest([
      { name: 'label', body: Buffer.from([0xff, 0xfe]) },
      { name: 'file', filename: 'ok.csv', body: 'a\n1\n' },
    ])
    await assert.rejects(() => guard.readSingle(badUtf8Field, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 8. Long filename extension check happens BEFORE 255-char truncation.
    const longSneaky = makeMultipartRequest([
      { name: 'file', filename: `${'a'.repeat(251)}.csv.exe`, body: 'a\n1\n' },
    ])
    await assert.rejects(() => guard.readSingle(longSneaky, csvRules), E_UPLOAD_UNSUPPORTED_FORMAT)

    // 9. Bidi override characters are stripped from client filename.
    const bidiReq = makeMultipartRequest([
      { name: 'file', filename: 'invoice_\u202Eexe.csv', body: 'a\n1\n' },
    ])
    const bidiResult = await guard.readSingle(bidiReq, csvRules)
    assert.equal(bidiResult.filename, 'invoice_exe.csv')
    assert.equal(Object.getPrototypeOf(bidiResult.fields), null)

    // 10. Trailing non-whitespace junk after closing boundary rejected.
    const junkAfter = makeMultipartRequest([{ name: 'file', filename: 'ok.csv', body: 'a\n1\n' }], {
      trailing: 'SMUGGLED',
    })
    await assert.rejects(() => guard.readSingle(junkAfter, csvRules), E_UPLOAD_INVALID_MULTIPART)

    // 11. Duplicate Content-Type header and already-ended stream rejected.
    const dupCt = makeMultipartRequest([{ name: 'file', filename: 'ok.csv', body: 'a\n1\n' }], {
      headers: {
        'content-type': ['multipart/form-data; boundary=a', 'multipart/form-data; boundary=b'],
      },
    })
    await assert.rejects(() => guard.readSingle(dupCt, csvRules), E_UPLOAD_INVALID_MULTIPART)

    await assert.rejects(
      () =>
        guard.readSingle(
          { headers: { 'content-type': 'multipart/form-data; boundary=abc' }, readableEnded: true },
          csvRules
        ),
      E_UPLOAD_INVALID_MULTIPART
    )

    // 12. Malformed Content-Length and oversized Content-Length rejected before reading body.
    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([{ name: 'file', filename: 'ok.csv', body: 'a\n1\n' }], {
            headers: { 'content-length': 'not-a-number' },
          }),
          csvRules
        ),
      E_UPLOAD_INVALID_MULTIPART
    )
    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([{ name: 'file', filename: 'ok.csv', body: 'a\n1\n' }], {
            headers: { 'content-length': '999999999' },
          }),
          csvRules
        ),
      E_UPLOAD_TOO_LARGE
    )
  })

  test('enforces Slowloris timeouts, AbortSignal, concurrency limit and 429 Retry-After handler', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp'), maxConcurrentUploads: 1 })

    // Idle timeout catches stalled upload.
    const slowReq = makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }], {
      chunkSize: 4,
      delayMs: 40,
    })
    await assert.rejects(
      () => guard.readSingle(slowReq, { ...csvRules, idleTimeoutMs: 15 }),
      E_UPLOAD_TIMEOUT
    )

    // AbortSignal cancels immediately.
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const abortedReq = makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }])
    await assert.rejects(
      () => guard.readSingle(abortedReq, { ...csvRules, signal: controller.signal }),
      E_UPLOAD_TIMEOUT
    )

    // Concurrency limit throws 429 and sets Retry-After in handle().
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const hanging = makeMultipartRequest([{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }])
    const first = guard.withTempFile(hanging, csvRules, async () => {
      await firstGate
      return 'done'
    })
    // Yield a tick so slot 1 is acquired.
    await new Promise((resolve) => setTimeout(resolve, 10))

    let caught429: InstanceType<typeof E_UPLOAD_TOO_MANY_CONCURRENT> | null = null
    try {
      await guard.readSingle(
        makeMultipartRequest([{ name: 'file', filename: 'b.csv', body: 'a\n2\n' }]),
        csvRules
      )
      assert.fail('Expected 429')
    } catch (error) {
      assert.instanceOf(error, E_UPLOAD_TOO_MANY_CONCURRENT)
      caught429 = error as InstanceType<typeof E_UPLOAD_TOO_MANY_CONCURRENT>
      assert.equal(caught429.status, 429)
      assert.equal(caught429.retryAfterSeconds, 5)
    }

    // Verify handle() writes Retry-After header and 429 JSON.
    const sentHeaders: Record<string, string> = {}
    let sentStatus = 0
    let sentBody: unknown
    const mockResponse = {
      header(k: string, v: string) {
        sentHeaders[k] = v
        return this
      },
      status(code: number) {
        sentStatus = code
        return this
      },
      send(body: unknown) {
        sentBody = body
        return this
      },
    }
    await caught429!.handle(caught429!, { response: mockResponse } as never)
    assert.equal(sentHeaders['Retry-After'], '5')
    assert.equal(sentStatus, 429)
    assert.deepEqual(sentBody, { error: caught429!.message })

    releaseFirst()
    assert.equal(await first, 'done')
  })

  test('enforces file size, field count, field size, empty file, missing file and invalid rules', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })

    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([{ name: 'file', filename: 'big.csv', body: 'a'.repeat(50) }]),
          { ...csvRules, maxBytes: 10 }
        ),
      E_UPLOAD_TOO_LARGE
    )

    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([
            { name: 'a', body: '1' },
            { name: 'b', body: '2' },
            { name: 'file', filename: 'ok.csv', body: 'a\n1\n' },
          ]),
          { ...csvRules, maxFields: 1 }
        ),
      E_UPLOAD_INVALID_MULTIPART
    )

    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([
            { name: 'note', body: 'too-long-value' },
            { name: 'file', filename: 'ok.csv', body: 'a\n1\n' },
          ]),
          { ...csvRules, maxFieldBytes: 4 }
        ),
      E_UPLOAD_TOO_LARGE
    )

    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([{ name: 'file', filename: 'empty.csv', body: '' }]),
          csvRules
        ),
      E_UPLOAD_INVALID_MULTIPART
    )

    await assert.rejects(
      () =>
        guard.readSingle(makeMultipartRequest([{ name: 'other', body: 'only-field' }]), csvRules),
      E_UPLOAD_INVALID_MULTIPART
    )

    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([
            { name: 'file', filename: 'a.csv', body: 'a\n1\n' },
            { name: 'file', filename: 'b.csv', body: 'a\n2\n' },
          ]),
          csvRules
        ),
      E_UPLOAD_INVALID_MULTIPART
    )

    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([{ name: 'wrong', filename: 'a.csv', body: 'a\n1\n' }]),
          csvRules
        ),
      E_UPLOAD_INVALID_MULTIPART
    )

    // Invalid UploadRules throw InvalidArgumentsException.
    await assert.rejects(
      () =>
        guard.readSingle(
          { headers: {}, body: Readable.from([]) },
          { field: '', maxBytes: 10, allowedFormats: ['csv-utf8'] }
        ),
      InvalidArgumentsException
    )
    await assert.rejects(
      () =>
        guard.readSingle(
          { headers: {}, body: Readable.from([]) },
          { field: 'file', maxBytes: 0, allowedFormats: ['csv-utf8'] }
        ),
      InvalidArgumentsException
    )
    await assert.rejects(
      () =>
        guard.readSingle(
          { headers: {}, body: Readable.from([]) },
          { field: 'file', maxBytes: 10, allowedFormats: [] }
        ),
      InvalidArgumentsException
    )
    await assert.rejects(
      () =>
        guard.readSingle(
          { headers: {}, body: Readable.from([]) },
          { field: '__proto__', maxBytes: 10, allowedFormats: ['csv-utf8'] }
        ),
      InvalidArgumentsException
    )
    await assert.rejects(
      () =>
        guard.readSingle(
          { headers: {}, body: Readable.from([]) },
          { field: 'file', maxBytes: 10, allowedFormats: ['csv-utf8'], allowedExtensions: ['.'] }
        ),
      InvalidArgumentsException
    )
  })

  test('rejects malformed MIME headers, framing, RFC 5987, timeouts, aborts and streaming edge cases', async ({
    assert,
    fs,
  }) => {
    const guard = new UploadGuard({ tempDir: join(fs.basePath, 'tmp') })

    // Missing/non-multipart Content-Type, bad boundary, malformed parameters, duplicate headers.
    const badHeaders = [
      {},
      { 'content-type': 'application/json' },
      { 'content-type': 'multipart/form-data' },
      { 'content-type': 'multipart/form-data; boundary="trailing "' },
      { 'content-type': 'multipart/form-data; brokenparam' },
      { 'content-type': 'multipart/form-data; boundary="unclosed' },
      { 'content-type': 'multipart/form-data; boundary="bad\\escape\\' },
      { 'content-type': 'multipart/form-data; boundary="ok"junk' },
      { 'content-type': 'multipart/form-data; boundary=a; boundary=b' },
      { 'content-type': '; boundary=a' },
    ]
    for (const headers of badHeaders) {
      await assert.rejects(
        () => guard.readSingle({ headers, body: Readable.from([]) }, csvRules),
        E_UPLOAD_INVALID_MULTIPART
      )
    }

    // Malformed RFC 5987 filename*, unsupported disposition, missing name, missing disposition, malformed header line, invalid UTF-8 header.
    const badBodies: Buffer[] = [
      Buffer.from(
        '--b\r\nContent-Disposition: attachment; name="file"; filename="a.csv"\r\n\r\nhi\r\n--b--\r\n'
      ),
      Buffer.from('--b\r\nContent-Disposition: form-data; filename="a.csv"\r\n\r\nhi\r\n--b--\r\n'),
      Buffer.from(
        '--b\r\nContent-Disposition: form-data; name="file"; filename*=badformat\r\n\r\nhi\r\n--b--\r\n'
      ),
      Buffer.from(
        '--b\r\nContent-Disposition: form-data; name="file"; filename*=iso-8859-1\'\'a.csv\r\n\r\nhi\r\n--b--\r\n'
      ),
      Buffer.from(
        '--b\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8\'\'%ZZ.csv\r\n\r\nhi\r\n--b--\r\n'
      ),
      Buffer.from('--b\r\nX-Only: 1\r\n\r\nhi\r\n--b--\r\n'),
      Buffer.from('--b\r\nMalformedHeaderLineWithoutColon\r\n\r\nhi\r\n--b--\r\n'),
      Buffer.concat([
        Buffer.from('--b\r\n'),
        Buffer.from([0xff, 0xfe]),
        Buffer.from('\r\n\r\nhi\r\n--b--\r\n'),
      ]),
      Buffer.from(
        'junk-no-crlf--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\nhi\r\n--b--\r\n'
      ),
      Buffer.from('--bXX\r\n'),
      Buffer.from(
        '--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\nunterminated'
      ),
      Buffer.from(`--b\r\n${'X-Pad: a\r\n'.repeat(1000)}\r\nhi\r\n--b--\r\n`),
      Buffer.from(`${'x'.repeat(5000)}\r\n--b--\r\n`),
      Buffer.from(
        `--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\nhi\r\n--b--${' '.repeat(5000)}`
      ),
    ]
    for (const raw of badBodies) {
      await assert.rejects(
        () =>
          guard.readSingle(
            {
              headers: { 'content-type': 'multipart/form-data; boundary=b' },
              body: Readable.from([raw]),
            },
            csvRules
          ),
        E_UPLOAD_INVALID_MULTIPART
      )
    }

    // Duplicate scalar field rejected; maxTotalBytes exceeded during stream rejected.
    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([
            { name: 'note', body: '1' },
            { name: 'note', body: '2' },
            { name: 'file', filename: 'a.csv', body: 'a\n1\n' },
          ]),
          csvRules
        ),
      E_UPLOAD_INVALID_MULTIPART
    )

    const unannouncedLarge = makeMultipartRequest(
      [{ name: 'file', filename: 'a.csv', body: 'a'.repeat(400) }],
      { headers: { 'content-length': undefined }, chunkSize: 64 }
    )
    await assert.rejects(
      () => guard.readSingle(unannouncedLarge, { ...csvRules, maxBytes: 100, maxTotalBytes: 200 }),
      E_UPLOAD_TOO_LARGE
    )

    // Filename `.` falls back to 'upload'; escaped quotes in boundary/filename parse cleanly; streaming binary + custom verifier + trailing bad UTF-8.
    const dotFile = await guard.readSingle(
      makeMultipartRequest([{ name: 'file', filename: '..', body: '%PDF-1.7\n' }]),
      { field: 'file', maxBytes: 1024, allowedFormats: ['pdf'] }
    )
    assert.equal(dotFile.filename, 'upload')
    assert.equal(dotFile.detectedFormat, 'pdf')

    const customStream = await guard.readSingle(
      makeMultipartRequest([
        { name: 'file', filename: 'x\\"y.bin', body: Buffer.from([0xca, 0xfe]) },
      ]),
      {
        field: 'file',
        maxBytes: 1024,
        allowedFormats: [
          { kind: 'custom', label: 'cafe', verify: (s) => s[0] === 0xca && s[1] === 0xfe },
        ],
      }
    )
    assert.equal(customStream.detectedFormat, 'cafe')

    // Trailing incomplete UTF-8 sequence caught on finalize().
    await assert.rejects(
      () =>
        guard.readSingle(
          makeMultipartRequest([
            { name: 'file', filename: 'bad.csv', body: Buffer.from([0x61, 0xe2, 0x82]) },
          ]),
          csvRules
        ),
      E_UPLOAD_UNSUPPORTED_FORMAT
    )

    // Mid-stream abort via AbortSignal & readTimeoutMs exceeded.
    const abortCtrl = new AbortController()
    const slowAbortReq = makeMultipartRequest(
      [{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }],
      {
        chunkSize: 4,
        delayMs: 30,
      }
    )
    setTimeout(() => abortCtrl.abort(new Error('client gone')), 15)
    await assert.rejects(
      () => guard.readSingle(slowAbortReq, { ...csvRules, signal: abortCtrl.signal }),
      E_UPLOAD_TIMEOUT
    )

    const slowTotalReq = makeMultipartRequest(
      [{ name: 'file', filename: 'a.csv', body: 'a\n1\n' }],
      {
        chunkSize: 4,
        delayMs: 15,
      }
    )
    await assert.rejects(
      () => guard.readSingle(slowTotalReq, { ...csvRules, readTimeoutMs: 25, idleTimeoutMs: 100 }),
      E_UPLOAD_TIMEOUT
    )

    // Verify exception constructors propagate optional cause without overriding code/status.
    const cause = new Error('root')
    assert.equal(new E_UPLOAD_TOO_LARGE('big', { cause }).cause, cause)
    assert.equal(new E_UPLOAD_UNSUPPORTED_FORMAT('bad', { cause }).cause, cause)
    assert.equal(new E_UPLOAD_TOO_MANY_CONCURRENT(10, { cause }).retryAfterSeconds, 10)
    assert.equal(new E_UPLOAD_INVALID_MULTIPART('bad', { cause }).cause, cause)
  })
})
