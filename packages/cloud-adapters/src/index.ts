/**
 * @sancho/cloud-adapters — provider-portable ports with a working local adapter.
 *
 * `CLOUD_PROVIDER=local` (the default) runs every port offline on fixtures.
 * Non-local providers are explicit stubs: selecting one throws rather than
 * silently falling back, so a misconfigured deployment cannot masquerade as cloud.
 */

export const CLOUD_ADAPTERS_PACKAGE_NAME = "@sancho/cloud-adapters" as const;

export {
  PROVIDER_NAMES,
  type Adapters,
  type AsrAdapter,
  type AsrInput,
  type OcrCandidate,
  type ProviderName,
  type StorageAdapter,
  type TranscriptSpan,
  type VisionOcrAdapter,
  type VoiceSessionAdapter,
  type VoiceSessionHandle,
  type VoiceSessionInput,
} from "./types.js";
export {
  LocalAsr,
  LocalMemoryStorage,
  LocalVisionOcr,
  LocalVoiceSession,
  createLocalAdapters,
  type LocalOptions,
} from "./local.js";
export {
  ProviderConfigError,
  ProviderUnavailableError,
  createAdapters,
  createAdaptersFromEnv,
  resolveProvider,
} from "./provider.js";
