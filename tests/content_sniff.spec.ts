import { test } from '@japa/runner'
import { sniffContent } from '../index.ts'

function validPngBytes(): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  return buf
}

test.group('sniffContent', () => {
  test('verifies tightened binary magic bytes for PNG, JPEG, WebP and PDF', ({ assert }) => {
    assert.equal(sniffContent(validPngBytes(), ['png']), 'png')
    // Truncated 8-byte PNG signature without IHDR is rejected.
    assert.isNull(
      sniffContent(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ['png'])
    )

    assert.equal(sniffContent(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), ['jpeg']), 'jpeg')
    // 3-byte truncated JPEG or invalid FF D8 FF 00 stuffing marker is rejected.
    assert.isNull(sniffContent(Buffer.from([0xff, 0xd8, 0xff]), ['jpeg']))
    assert.isNull(sniffContent(Buffer.from([0xff, 0xd8, 0xff, 0x00]), ['jpeg']))

    const validWebp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.from([0x24, 0x00, 0x00, 0x00]),
      Buffer.from('WEBPVP8 '),
    ])
    assert.equal(sniffContent(validWebp, ['webp']), 'webp')
    assert.isNull(sniffContent(Buffer.from('RIFF1234WEBPBAD!'), ['webp']))
    assert.isNull(sniffContent(Buffer.from('RIFF1234WEBP'), ['webp']))

    assert.equal(sniffContent(Buffer.from('%PDF-1.7\n%'), ['pdf']), 'pdf')
    assert.equal(sniffContent(Buffer.from('%PDF-2.0\n'), ['pdf']), 'pdf')
    assert.isNull(sniffContent(Buffer.from('%PDF-9.9\n'), ['pdf']))
    assert.isNull(sniffContent(Buffer.from('%PDF-'), ['pdf']))
  })

  test('verifies UTF-8 text/CSV, rejects NUL bytes and parses complete JSON for json-utf8', ({
    assert,
  }) => {
    assert.equal(
      sniffContent(Buffer.from('name,email\nAda,ada@example.com\n'), ['csv-utf8']),
      'csv-utf8'
    )
    assert.equal(sniffContent(Buffer.from('hello world'), ['text-utf8']), 'text-utf8')
    assert.isNull(sniffContent(Buffer.from([]), ['csv-utf8']))
    assert.isNull(sniffContent(Buffer.from('abc\0def'), ['csv-utf8', 'text-utf8']))
    assert.isNull(sniffContent(Buffer.from([0xff, 0xfe, 0x01]), ['csv-utf8']))

    assert.equal(sniffContent(Buffer.from('\uFEFF{"ok":true}'), ['json-utf8']), 'json-utf8')
    assert.equal(sniffContent(Buffer.from('[1, 2, 3]'), ['json-utf8']), 'json-utf8')
    // Syntactically broken JSON starting with '{' must be rejected!
    assert.isNull(sniffContent(Buffer.from('{not valid json'), ['json-utf8']))
    assert.isNull(sniffContent(Buffer.from('"just a string"'), ['json-utf8']))
  })

  test('isolates buffer passed to custom verifiers and requires strict boolean true', ({
    assert,
  }) => {
    const original = Uint8Array.from([1, 2, 3, 4])
    const matched = sniffContent(original, [
      {
        kind: 'custom',
        label: 'truthy-non-bool',
        verify: () => 'yes' as unknown as boolean,
      },
      {
        kind: 'custom',
        label: 'mutating-match',
        verify(sample) {
          sample[0] = 99
          return sample[1] === 2
        },
      },
    ])
    assert.equal(matched, 'mutating-match')
    // Original buffer was NOT mutated by the verifier.
    assert.equal(original[0], 1)
  })
})
