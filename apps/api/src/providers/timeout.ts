import { ApiError } from "../errors.js";

export const PROVIDER_TIMEOUT_MS = 15_000;

/** An HTTP failure from a provider. Only the status is kept, never the body. */
export class ProviderHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("provider http error");
    this.name = "ProviderHttpError";
    this.status = status;
  }
}

/** Maps any provider failure to one of the typed gateway codes. */
export function mapProviderError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  if (error instanceof ProviderHttpError && error.status === 429) {
    return new ApiError("rate_limited");
  }
  return new ApiError("provider_error");
}

/**
 * Runs a provider call with a deadline. At the deadline the signal is aborted and the call rejects with `timeout`.
 * Other failures are mapped with `mapProviderError`.
 */
export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number = PROVIDER_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ApiError("timeout"));
    }, ms);
  });

  const call = run(controller.signal).catch((error: unknown) => {
    throw mapProviderError(error);
  });

  try {
    return await Promise.race([call, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
