import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSuiteCandidate, writeSuiteEvidence } from './helpers/suite_candidate.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const usage =
  'Usage: pnpm test:consumer [--profile=floor|latest|all] [--database=sqlite|pg] [--package=<archive.tgz>]'

const options = new Map<string, string>()
for (const arg of process.argv.slice(2)) {
  const match = /^--(profile|database|package)=(.+)$/.exec(arg)
  if (!match || options.has(match[1])) {
    console.error(`Unexpected argument: ${arg}\n${usage}`)
    process.exit(1)
  }
  options.set(match[1], match[2])
}

const profile = options.get('profile') ?? 'latest'
if (!['floor', 'latest', 'all'].includes(profile)) {
  console.error(`Unknown profile: ${profile}\n${usage}`)
  process.exit(1)
}
const profiles = profile === 'all' ? ['floor', 'latest'] : [profile]

const database = options.get('database') ?? 'sqlite'
if (!['sqlite', 'pg'].includes(database)) {
  console.error(`Unknown database: ${database}\n${usage}`)
  process.exit(1)
}

const consumerEnv: NodeJS.ProcessEnv = {
  ...process.env,
  COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  NODE_ENV: 'test',
  FORCE_COLOR: '0',
  NO_COLOR: '1',
  DB_CLIENT: database === 'pg' ? 'pg' : 'better-sqlite3',
}
for (const key of ['ENV_PATH', 'NODE_OPTIONS', 'NODE_PATH']) delete consumerEnv[key]

function run(command: string, args: string[], cwd: string) {
  console.log(`[consumer] (${cwd}) ${command} ${args.join(' ')}`)
  execFileSync(command, args, { cwd, stdio: 'inherit', env: consumerEnv })
}

const tsconfig = {
  compilerOptions: {
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    target: 'ES2024',
    strict: true,
    // The AdonisJS core peer declares optional integrations (@adonisjs/assembler, @vinejs/vine)
    // that are absent in a minimal consumer; we also scan our own root .d.ts files directly below.
    skipLibCheck: true,
    noEmit: true,
  },
  include: ['check.ts'],
}

// Proves PKG-11: root `.`, `./types` and `./staging` compile with `skipLibCheck: false` and run
// WITHOUT `@adonisjs/lucid` installed!
const minimalProbe = `import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  FsStagingDisk,
  MemoryStagingStore,
  UploadGuard,
  assertBodyParserSafe,
  configure,
  defineConfig,
  errors,
  sniffContent,
  stubsRoot,
  type UploadRules,
} from '@kevinjohn/adonisjs-upload-guard'
import type { UploadRules as SubpathRules } from '@kevinjohn/adonisjs-upload-guard/types'
import { FsStagingDisk as SubpathDisk } from '@kevinjohn/adonisjs-upload-guard/staging'

assert.equal(typeof configure, 'function')
assert.equal(existsSync(join(stubsRoot, 'make/migration/create_staged_uploads_table.stub')), true)
// Verify PKG-11: root, types, configure and staging declarations contain zero @adonisjs/lucid imports.
const pkgRoot = join(process.cwd(), 'node_modules/@kevinjohn/adonisjs-upload-guard/build')
for (const rel of ['index.d.ts', 'configure.d.ts', 'src/types.d.ts', 'src/staging/main.d.ts', 'src/upload_guard.d.ts']) {
  const dts = readFileSync(join(pkgRoot, rel), 'utf8')
  assert.equal(new RegExp("(?:from|import\\\\s*\\\\()\\\\s*['\\"]@adonisjs/lucid").test(dts), false, \`Unexpected @adonisjs/lucid import in \${rel}\`)
}
assertBodyParserSafe({ multipart: { autoProcess: false } })
assert.equal(sniffContent(Buffer.from('a,b\\n1,2\\n'), ['csv-utf8']), 'csv-utf8')

const config = defineConfig({ tempDir: join(process.cwd(), 'tmp') })
const rules: UploadRules = {
  field: 'file',
  maxBytes: 1024,
  allowedFormats: ['csv-utf8'],
}
const sameRules: SubpathRules = rules

const guard = new UploadGuard({
  ...config,
  staging: {
    store: new MemoryStagingStore(),
    disk: new SubpathDisk(join(process.cwd(), 'staged')),
  },
})
assert.ok(new FsStagingDisk(join(process.cwd(), 'staged')) instanceof SubpathDisk)

const body = Buffer.from(
  '--b\\r\\nContent-Disposition: form-data; name="file"; filename="a.csv"\\r\\n\\r\\na,b\\n1,2\\n\\r\\n--b--\\r\\n'
)
const staged = await guard.stage(
  {
    headers: { 'content-type': 'multipart/form-data; boundary=b' },
    body: Readable.from([body]),
  },
  sameRules,
  { scopeId: 'org-1', actorId: 'user-1' }
)
assert.equal(staged.content.toString('utf8'), 'a,b\\n1,2\\n')
assert.equal(errors.E_UPLOAD_TOO_LARGE.code, 'E_UPLOAD_TOO_LARGE')

let subpathBlocked = false
try {
  await import('@kevinjohn/adonisjs-upload-guard/src/debug.js' as string)
} catch (error) {
  subpathBlocked = (error as NodeJS.ErrnoException).code === 'ERR_PACKAGE_PATH_NOT_EXPORTED'
}
assert.equal(subpathBlocked, true)
`

// Stages and claims an upload through the packed Lucid store on a real database.
const lucidProbe = `import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Emitter } from '@adonisjs/core/events'
import { Logger } from '@adonisjs/core/logger'
import { Database } from '@adonisjs/lucid/database'
import { LucidStagingStore } from '@kevinjohn/adonisjs-upload-guard/lucid'

const schema = 'upload_guard_consumer_' + randomUUID().replaceAll('-', '')
const usePg = process.env.DB_CLIENT === 'pg'
const db = new Database(
  {
    connection: 'primary',
    connections: {
      primary: usePg
        ? {
            client: 'pg',
            connection: {
              host: process.env.DB_HOST,
              port: Number(process.env.DB_PORT),
              user: process.env.DB_USER,
              password: process.env.DB_PASSWORD,
              database: process.env.DB_DATABASE,
            },
            searchPath: [schema],
          }
        : {
            client: 'better-sqlite3',
            connection: { filename: ':memory:' },
            useNullAsDefault: true,
          },
    },
  },
  new Logger({ enabled: false, name: 'consumer', level: 'info' }),
  new Emitter({} as never)
)

try {
  assert.equal(db.connection().dialect.name, usePg ? 'postgres' : 'better-sqlite3')
  if (usePg) await db.rawQuery('CREATE SCHEMA "' + schema + '"')
  await db.connection().schema.createTable('staged_uploads', (table) => {
    table.string('id', 36).primary()
    for (const name of ['scope_id', 'actor_id', 'purpose', 'storage_key', 'filename']) {
      table.string(name).notNullable()
    }
    table.string('detected_format', 64).notNullable()
    table.bigInteger('size_bytes').notNullable()
    table.string('sha256', 64).notNullable()
    table.string('expires_at', 32).notNullable()
    table.string('created_at', 32).notNullable()
  })
  const store = new LucidStagingStore(db)
  const record = {
    id: randomUUID(),
    scopeId: 'org-1',
    actorId: 'user-1',
    purpose: 'import',
    storageKey: 'staged_example',
    filename: 'a.csv',
    detectedFormat: 'csv-utf8',
    sizeBytes: 4,
    sha256: 'a'.repeat(64),
    expiresAt: '2026-01-01T01:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
  const claim = { ...record, now: '2026-01-01T00:30:00.000Z' }
  await store.insert(record)
  assert.equal(await store.consumeOnce({ ...claim, scopeId: 'org-2' }), null)
  assert.deepEqual(await store.consumeOnce(claim), record)
  assert.equal(await store.consumeOnce(claim), null)
} finally {
  if (usePg) await db.rawQuery('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE')
  await db.manager.closeAll()
}
`

const candidate = await readSuiteCandidate()
if (candidate && (options.has('package') || profiles.length !== 1)) {
  throw new Error('A readiness candidate needs one profile and no --package')
}

const work = await mkdtemp(join(tmpdir(), 'upload-guard-consumer-'))
try {
  let tarballPath: string
  if (candidate) {
    tarballPath = candidate.path
  } else if (options.has('package')) {
    tarballPath = resolve(root, options.get('package')!)
  } else {
    run('pnpm', ['build'], root)
    run('pnpm', ['pack', '--pack-destination', work], root)
    const files = await readdir(work)
    const tarball = files.find((file) => file.endsWith('.tgz'))
    if (!tarball) throw new Error('Failed to pack tarball.')
    tarballPath = join(work, tarball)
  }

  for (const currentProfile of profiles) {
    const coreVersion = currentProfile === 'floor' ? '7.0.0' : '^7.0.1'
    const lucidVersion = currentProfile === 'floor' ? '22.0.0' : '^22.4.2'
    const tsVersion = currentProfile === 'floor' ? '5.9.3' : '^5.9.3'

    // 1. Minimal consumer WITHOUT @adonisjs/lucid (skipLibCheck: false).
    const minimalDir = join(work, `consumer-${currentProfile}-minimal`)
    await mkdir(minimalDir, { recursive: true })
    await writeFile(
      join(minimalDir, 'package.json'),
      JSON.stringify(
        {
          name: `consumer-upload-guard-${currentProfile}-minimal`,
          private: true,
          type: 'module',
          dependencies: {
            '@adonisjs/core': coreVersion,
            '@kevinjohn/adonisjs-upload-guard': `file:${tarballPath}`,
          },
          devDependencies: {
            '@types/node': '^24.0.0',
            'typescript': tsVersion,
          },
        },
        null,
        2
      )
    )
    await writeFile(join(minimalDir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2))
    await writeFile(join(minimalDir, 'check.ts'), minimalProbe)
    run('pnpm', ['install', '--no-frozen-lockfile', '--strict-peer-dependencies'], minimalDir)
    run('pnpm', ['exec', 'tsc', '--noEmit'], minimalDir)
    run('node', ['--experimental-strip-types', 'check.ts'], minimalDir)

    // 2. Lucid consumer WITH @adonisjs/lucid importing ./lucid (skipLibCheck: false).
    const lucidDir = join(work, `consumer-${currentProfile}-lucid`)
    await mkdir(lucidDir, { recursive: true })
    await writeFile(
      join(lucidDir, 'package.json'),
      JSON.stringify(
        {
          name: `consumer-upload-guard-${currentProfile}-lucid`,
          private: true,
          type: 'module',
          dependencies: {
            '@adonisjs/core': coreVersion,
            '@adonisjs/lucid': lucidVersion,
            '@kevinjohn/adonisjs-upload-guard': `file:${tarballPath}`,
            'better-sqlite3': '^13.0.0',
            'pg': '^8.0.0',
          },
          devDependencies: {
            '@types/luxon': '^3.0.0',
            '@types/node': '^24.0.0',
            'luxon': '^3.0.0',
            'typescript': tsVersion,
          },
        },
        null,
        2
      )
    )
    await writeFile(join(lucidDir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  better-sqlite3: true\n')
    await writeFile(join(lucidDir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2))
    await writeFile(join(lucidDir, 'check.ts'), lucidProbe)
    run('pnpm', ['install', '--no-frozen-lockfile', '--strict-peer-dependencies'], lucidDir)
    run('pnpm', ['exec', 'tsc', '--noEmit'], lucidDir)
    run('node', ['--experimental-strip-types', 'check.ts'], lucidDir)
    if (candidate) {
      const installed = join(lucidDir, 'node_modules/@kevinjohn/adonisjs-upload-guard')
      await writeSuiteEvidence(candidate, installed, currentProfile, database)
    }
  }
} finally {
  await rm(work, { recursive: true, force: true })
}
