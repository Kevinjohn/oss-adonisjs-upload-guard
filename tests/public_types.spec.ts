import { test } from '@japa/runner'
import type {
  AllowedFormat,
  ConsumeStagedInput,
  MemoryUploadResult,
  StagedUploadSummary,
  StagingStore,
  StagingTransactionLike,
  UploadGuard,
  UploadGuardConfig,
  UploadRules,
} from '../index.ts'
import type {
  AllowedFormat as SubpathAllowedFormat,
  UploadGuardConfig as SubpathConfig,
  UploadRules as SubpathRules,
} from '../src/types.ts'
import type { LucidStagingStore } from '../src/staging/lucid_staging_store.ts'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

test.group('public types', () => {
  test('root and subpath types align and TransactionClientContract satisfies StagingTransactionLike', ({
    expectTypeOf,
  }) => {
    expectTypeOf<AllowedFormat>().toEqualTypeOf<SubpathAllowedFormat>()
    expectTypeOf<UploadRules>().toEqualTypeOf<SubpathRules>()
    expectTypeOf<UploadGuardConfig>().toEqualTypeOf<SubpathConfig>()
    expectTypeOf<TransactionClientContract>().toMatchTypeOf<StagingTransactionLike>()
    expectTypeOf<LucidStagingStore>().toMatchTypeOf<StagingStore<TransactionClientContract>>()
    expectTypeOf<StagedUploadSummary['content']>().toEqualTypeOf<Buffer>()
    expectTypeOf<ConsumeStagedInput['purpose']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<ReturnType<UploadGuard['readSingle']>>().toEqualTypeOf<
      Promise<MemoryUploadResult>
    >()
  })
})
