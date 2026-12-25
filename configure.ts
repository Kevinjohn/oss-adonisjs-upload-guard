import { mkdir, readdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type Configure from '@adonisjs/core/commands/configure'
import { stubsRoot } from './stubs/main.ts'

const MIGRATION_IDENTITY = '_create_staged_uploads_table'
const MIGRATION_SUFFIX = `${MIGRATION_IDENTITY}.ts`

type PublicationOutcome = { kind: 'completed' } | { kind: 'failed'; error: unknown }

async function hasStagedUploadsMigration(migrationsPath: string): Promise<boolean> {
  const entries = await readdir(migrationsPath, { withFileTypes: true, recursive: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    }
  )
  for (const entry of entries) {
    if (entry.name.endsWith(MIGRATION_SUFFIX)) {
      if (!entry.isFile()) {
        throw new RuntimeException(
          `${join(entry.parentPath, entry.name)} matches the staged uploads migration name but is not a regular file; replace it with a regular migration file or remove it and rerun configure`
        )
      }
      return true
    }
  }
  return false
}

async function publishStagedUploadsMigration(command: Configure, migrationsPath: string) {
  if (await hasStagedUploadsMigration(migrationsPath)) {
    command.logger.info('staged uploads migration already exists, skipping')
    return
  }
  const codemods = await command.createCodemods()
  await codemods.makeUsingStub(stubsRoot, 'make/migration/create_staged_uploads_table.stub', {
    migration: {
      filename: `${Date.now()}${MIGRATION_SUFFIX}`,
    },
  })
}

/**
 * Publishes the `staged_uploads` Lucid migration once with an exclusive publication lock.
 *
 * @example
 * ```sh
 * node ace configure @kevinjohn/adonisjs-upload-guard
 * ```
 */
export async function configure(command: Configure) {
  const migrationsPath = command.app.migrationsPath()
  const claim = command.app.makePath('.upload-guard-configure.lock')
  try {
    await mkdir(claim)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    throw new RuntimeException(
      `staged uploads migration publication is already claimed; wait for configure to finish and rerun. If it stopped unexpectedly, remove the empty directory listed below before rerunning. Lock directory: ${claim}`
    )
  }
  let outcome: PublicationOutcome = { kind: 'completed' }
  try {
    await publishStagedUploadsMigration(command, migrationsPath)
  } catch (error) {
    outcome = { kind: 'failed', error }
  } finally {
    try {
      await rmdir(claim)
    } catch (error) {
      if (outcome.kind === 'completed') outcome = { kind: 'failed', error }
    }
  }
  if (outcome.kind === 'failed') throw outcome.error
}
