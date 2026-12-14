/**
 * Compatibility path for the ops scripts (`scripts/ops/kms-rotation-drill.mjs`,
 * `seed-synthetic.mjs`, `verify-synthetic.mjs`, `pg-drill.sh`), which load
 * `apps/api/dist/crypto/dev-kms-provider.js` and its `DevKmsKeyProvider`
 * export. The implementation is the production-usable local key-file
 * provider from X16 (`local-kms-provider.ts`); the historical `Dev*` name
 * and the `SANCHO_DEV_KMS_*` env spellings are kept as aliases so those
 * drills keep working unchanged. New code should import
 * `LocalKmsKeyProvider` from `./local-kms-provider.js`.
 */
export {
  DEV_KMS_KEY_FILE_ENV,
  DEV_KMS_RETIRED_KEY_FILES_ENV,
  LocalKmsKeyProvider as DevKmsKeyProvider,
} from "./local-kms-provider.js";
