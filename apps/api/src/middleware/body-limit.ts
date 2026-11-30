import { ApiError } from "../errors.js";

const MIB = 1024 * 1024;

/** Limits on HTTP body bytes. Base64 text counts at its full length. */
export const LIMITS = {
  audioBytes: 10 * MIB,
  imageBytes: 5 * MIB,
  jsonBytes: 1 * MIB,
} as const;

/**
 * Reads a JSON body and stops as soon as it passes `maxBytes`, so an oversized body is never held in full.
 * A declared Content-Length above the limit is refused before any byte is read.
 * Throws `payload_too_large` (413) over the limit and `invalid_request` (400) for text that is not UTF-8 JSON.
 */
export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new ApiError("payload_too_large");
  }
  if (request.body === null) {
    throw new ApiError("invalid_request");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ApiError("payload_too_large");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError("invalid_request");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError("invalid_request");
  }
}
