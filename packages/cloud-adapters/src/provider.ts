/**
 * Provider selection. `CLOUD_PROVIDER` picks the adapter set; the default is
 * `local`, so an unconfigured deployment runs offline rather than reaching for a
 * cloud it has no credentials for.
 *
 * A non-local provider is a stub in this build. Selecting one fails loudly instead
 * of silently degrading, because a deployment that believes it is using GCP while
 * quietly running the mock is a worse failure than one that refuses to start.
 */

import { createLocalAdapters, type LocalOptions } from "./local.js";
import { PROVIDER_NAMES, type Adapters, type ProviderName } from "./types.js";

/** Thrown when `CLOUD_PROVIDER` names something this build does not know. */
export class ProviderConfigError extends Error {
  constructor(value: string) {
    super(`CLOUD_PROVIDER "${value}" is not a known provider`);
    this.name = "ProviderConfigError";
  }
}

/** Thrown when a known provider has no working implementation in this build. */
export class ProviderUnavailableError extends Error {
  constructor(provider: ProviderName) {
    super(`the ${provider} adapter is not implemented in this build`);
    this.name = "ProviderUnavailableError";
  }
}

/** Resolves `CLOUD_PROVIDER` to a known provider, defaulting to `local` when unset. */
export function resolveProvider(value: string | undefined | null): ProviderName {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "") {
    return "local";
  }
  if ((PROVIDER_NAMES as readonly string[]).includes(raw)) {
    return raw as ProviderName;
  }
  throw new ProviderConfigError(raw);
}

export function createAdapters(provider: ProviderName, options: LocalOptions = {}): Adapters {
  if (provider === "local") {
    return createLocalAdapters(options);
  }
  throw new ProviderUnavailableError(provider);
}

export function createAdaptersFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: LocalOptions = {},
): Adapters {
  return createAdapters(resolveProvider(env.CLOUD_PROVIDER), options);
}
