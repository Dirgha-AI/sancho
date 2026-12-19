import { z } from "zod";

/**
 * Offline speech pack manifest + manager.
 *
 * A speech pack is a model archive with a registered SHA-256 checksum and an
 * explicit licence/provenance record. Downloads are fail-closed: bytes are only
 * written to local storage after licence/provenance, size and checksum checks
 * pass. Nothing in this module downloads weights unless the caller invokes
 * `downloadSpeechPack` with a pack entry.
 */

export const SpeechPackReview = z.enum(["reviewed", "machine_draft", "unverified"]);
export type SpeechPackReview = z.infer<typeof SpeechPackReview>;

export const SpeechPackSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  modelId: z.string().min(1),
  name: z.string().min(1),
  languages: z.array(z.string().min(1)).min(1),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  licence: z.string().min(1),
  licenceUrl: z.string().url(),
  provenance: z.string().min(1),
  sourceUrl: z.string().url(),
  runtime: z.string().min(1),
  review: SpeechPackReview,
  weightsVerified: z.boolean(),
});
export type SpeechPack = z.infer<typeof SpeechPackSchema>;

export const SpeechPackInstallState = z.enum(["not_installed", "downloading", "installed", "failed", "removing"]);
export type SpeechPackInstallState = z.infer<typeof SpeechPackInstallState>;

export const SpeechPackStatusSchema = z.strictObject({
  packId: z.string().min(1),
  state: SpeechPackInstallState,
  updatedAt: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  installedAt: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});
export type SpeechPackStatus = z.infer<typeof SpeechPackStatusSchema>;

export function validateSpeechPackManifest(raw: unknown): readonly SpeechPack[] {
  const packs = SpeechPackSchema.array().parse(raw);
  const ids = new Set<string>();
  for (const pack of packs) {
    if (ids.has(pack.id)) throw new Error(`duplicate speech pack id: ${pack.id}`);
    ids.add(pack.id);
  }
  return packs;
}

/**
 * Registered offline speech packs. Checksums are copied from the upstream
 * release checksum file; no weights are bundled in this repository. The
 * optional runtime adapter still has to be installed and enabled on device
 * before transcription can run.
 */
export const SPEECH_PACKS: readonly SpeechPack[] = validateSpeechPackManifest([
  {
    id: "streaming-zipformer-en-20m-mobile",
    modelId: "sherpa-onnx-streaming-zipformer-en-20M-2023-02-17-mobile",
    name: "Offline English speech pack (streaming, 20M mobile)",
    languages: ["en"],
    sizeBytes: 107_569_151,
    sha256: "753a5362538539212442efbfb8dd5748db82e35e7deaec5330f49c56e81e40fd",
    licence: "Apache-2.0",
    licenceUrl: "https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE",
    provenance: "sherpa-onnx asr-models release asset; checksum recorded from upstream checksum.txt",
    sourceUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-20M-2023-02-17-mobile.tar.bz2",
    runtime: "sherpa-onnx optional on-device runtime (not bundled in this build)",
    review: "unverified",
    weightsVerified: true,
  },
]);

export function speechPackById(packId: string, manifest: readonly SpeechPack[] = SPEECH_PACKS): SpeechPack | undefined {
  return manifest.find((pack) => pack.id === packId);
}

export function speechPacksForLanguage(languageTag: string, manifest: readonly SpeechPack[] = SPEECH_PACKS): readonly SpeechPack[] {
  const tag = languageTag.trim().toLowerCase();
  const base = tag.split("-")[0] ?? tag;
  return manifest.filter((pack) =>
    pack.languages.some((language) => {
      const candidate = language.trim().toLowerCase();
      return candidate === tag || candidate === base;
    }),
  );
}

export interface SpeechPackStore {
  getStatus(packId: string): SpeechPackStatus | undefined | Promise<SpeechPackStatus | undefined>;
  setStatus(status: SpeechPackStatus): void | Promise<void>;
  listStatuses(): readonly SpeechPackStatus[] | Promise<readonly SpeechPackStatus[]>;
  readBytes(packId: string): Uint8Array | undefined | Promise<Uint8Array | undefined>;
  writeBytes(packId: string, bytes: Uint8Array): void | Promise<void>;
  removeBytes(packId: string): void | Promise<void>;
}

export interface MemorySpeechPackStore extends SpeechPackStore {
  storedBytes(packId: string): Uint8Array | undefined;
  storedStatuses(): readonly SpeechPackStatus[];
}

export function createMemorySpeechPackStore(): MemorySpeechPackStore {
  const bytes = new Map<string, Uint8Array>();
  const statuses = new Map<string, SpeechPackStatus>();
  return {
    getStatus: (packId) => {
      const status = statuses.get(packId);
      return status ? { ...status } : undefined;
    },
    setStatus: (status) => {
      statuses.set(status.packId, { ...status });
    },
    listStatuses: () => [...statuses.values()].map((status) => ({ ...status })),
    readBytes: (packId) => bytes.get(packId),
    writeBytes: (packId, data) => {
      bytes.set(packId, new Uint8Array(data));
    },
    removeBytes: (packId) => {
      bytes.delete(packId);
    },
    storedBytes: (packId) => bytes.get(packId),
    storedStatuses: () => [...statuses.values()].map((status) => ({ ...status })),
  };
}

const STATUS_STORAGE_KEY = "vc.speech-pack-status";
const BYTE_CACHE_NAME = "sancho-speech-packs-v1";
type StatusStorage = Pick<Storage, "getItem" | "setItem">;

function statusStorageDefault(): StatusStorage | undefined {
  return typeof localStorage === "undefined" ? undefined : localStorage;
}

function readBrowserStatuses(storage: StatusStorage | undefined): readonly SpeechPackStatus[] {
  if (!storage) return [];
  try {
    return SpeechPackStatusSchema.array().parse(JSON.parse(storage.getItem(STATUS_STORAGE_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

function writeBrowserStatuses(statuses: readonly SpeechPackStatus[], storage: StatusStorage | undefined): void {
  storage?.setItem(STATUS_STORAGE_KEY, JSON.stringify(statuses));
}

function packCacheUrl(packId: string): string {
  return `https://sancho.local/speech-packs/${encodeURIComponent(packId)}.bin`;
}

/**
 * Browser storage: small status records live in localStorage; verified model
 * bytes live in the Cache API (not localStorage, which is too small for model
 * weights). If the Cache API is unavailable, byte writes fail closed.
 */
export function createBrowserSpeechPackStore(options: { readonly storage?: StatusStorage; readonly cacheName?: string } = {}): SpeechPackStore {
  const storage = options.storage ?? statusStorageDefault();
  const cacheName = options.cacheName ?? BYTE_CACHE_NAME;
  const getCache = async (): Promise<Cache> => {
    if (typeof caches === "undefined") throw new Error("speech_pack_storage_unavailable");
    return caches.open(cacheName);
  };
  return {
    getStatus: (packId) => readBrowserStatuses(storage).find((status) => status.packId === packId),
    setStatus: (status) => {
      writeBrowserStatuses([...readBrowserStatuses(storage).filter((item) => item.packId !== status.packId), status], storage);
    },
    listStatuses: () => readBrowserStatuses(storage),
    readBytes: async (packId) => {
      if (typeof caches === "undefined") return undefined;
      const cache = await caches.open(cacheName);
      const response = await cache.match(packCacheUrl(packId));
      return response ? new Uint8Array(await response.arrayBuffer()) : undefined;
    },
    writeBytes: async (packId, bytes) => {
      const cache = await getCache();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      await cache.put(packCacheUrl(packId), new Response(copy.buffer, { headers: { "content-type": "application/octet-stream" } }));
    },
    removeBytes: async (packId) => {
      if (typeof caches === "undefined") return;
      const cache = await caches.open(cacheName);
      await cache.delete(packCacheUrl(packId));
    },
  };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("sha256_unavailable");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type SpeechPackVerifyFailure = "missing_licence" | "missing_provenance" | "invalid_sha256" | "empty" | "oversize" | "checksum_mismatch";

export type SpeechPackVerifyResult =
  | { readonly ok: true; readonly sha256: string; readonly sizeBytes: number }
  | { readonly ok: false; readonly reason: SpeechPackVerifyFailure; readonly expected?: string; readonly actual?: string };

export async function verifySpeechPackBytes(pack: SpeechPack, bytes: Uint8Array): Promise<SpeechPackVerifyResult> {
  if (pack.licence.trim().length === 0 || pack.licenceUrl.trim().length === 0) return { ok: false, reason: "missing_licence" };
  if (pack.provenance.trim().length === 0 || pack.sourceUrl.trim().length === 0) return { ok: false, reason: "missing_provenance" };
  if (!/^[a-f0-9]{64}$/.test(pack.sha256)) return { ok: false, reason: "invalid_sha256" };
  if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (bytes.byteLength > pack.sizeBytes) return { ok: false, reason: "oversize" };
  const actual = await sha256Hex(bytes);
  if (actual !== pack.sha256) return { ok: false, reason: "checksum_mismatch", expected: pack.sha256, actual };
  return { ok: true, sha256: actual, sizeBytes: bytes.byteLength };
}

export interface SpeechPackFetchResponse {
  readonly ok: boolean;
  readonly status?: number;
  readonly headers?: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type SpeechPackFetcher = (url: string, init?: { readonly signal?: AbortSignal }) => Promise<SpeechPackFetchResponse>;

export type SpeechPackDownloadFailure =
  | "aborted"
  | "missing_licence"
  | "missing_provenance"
  | "invalid_sha256"
  | "empty"
  | "oversize"
  | "checksum_mismatch"
  | "http_error"
  | "network_error"
  | "storage_error";

export interface DownloadSpeechPackOptions {
  readonly store: SpeechPackStore;
  /** Injectable fetcher. Tests pass an offline fixture fetcher; default uses global fetch. */
  readonly fetcher?: SpeechPackFetcher;
  /** Optional caller cap; effective limit is the smaller of this and the manifest size. */
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

export type SpeechPackDownloadResult =
  | { readonly ok: true; readonly status: SpeechPackStatus; readonly sha256: string }
  | { readonly ok: false; readonly reason: SpeechPackDownloadFailure; readonly message?: string };

const defaultFetcher: SpeechPackFetcher = (url, init) => fetch(url, init?.signal ? { signal: init.signal } : undefined);

export async function downloadSpeechPack(pack: SpeechPack, options: DownloadSpeechPackOptions): Promise<SpeechPackDownloadResult> {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  const fail = async (reason: SpeechPackDownloadFailure, message?: string): Promise<SpeechPackDownloadResult> => {
    try {
      await store.setStatus({ packId: pack.id, state: "failed", updatedAt: now().toISOString(), error: reason });
    } catch {
      // Status persistence is best-effort on failure paths; the typed reason is still returned.
    }
    return message === undefined ? { ok: false, reason } : { ok: false, reason, message };
  };

  if (options.signal?.aborted) return fail("aborted");
  if (pack.licence.trim().length === 0 || pack.licenceUrl.trim().length === 0) return fail("missing_licence");
  if (pack.provenance.trim().length === 0 || pack.sourceUrl.trim().length === 0) return fail("missing_provenance");
  if (!/^[a-f0-9]{64}$/.test(pack.sha256)) return fail("invalid_sha256");
  const limit = Math.min(pack.sizeBytes, options.maxBytes ?? pack.sizeBytes);
  const fetcher = options.fetcher ?? defaultFetcher;

  let response: SpeechPackFetchResponse;
  try {
    await store.setStatus({ packId: pack.id, state: "downloading", updatedAt: now().toISOString() });
    response = await fetcher(pack.sourceUrl, options.signal ? { signal: options.signal } : undefined);
  } catch (error) {
    if (options.signal?.aborted) return fail("aborted");
    return fail("network_error", error instanceof Error ? error.message : undefined);
  }
  if (!response.ok) return fail("http_error", `HTTP ${response.status ?? "error"}`);

  const declared = response.headers?.get("content-length");
  if (declared !== null && declared !== undefined) {
    const declaredBytes = Number(declared);
    if (Number.isFinite(declaredBytes) && declaredBytes > limit) return fail("oversize");
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (options.signal?.aborted) return fail("aborted");
    return fail("network_error", error instanceof Error ? error.message : undefined);
  }
  if (options.signal?.aborted) return fail("aborted");
  if (bytes.byteLength > limit) return fail("oversize");

  const verified = await verifySpeechPackBytes(pack, bytes);
  if (!verified.ok) return fail(verified.reason);

  try {
    await store.writeBytes(pack.id, bytes);
    const timestamp = now().toISOString();
    const status: SpeechPackStatus = {
      packId: pack.id,
      state: "installed",
      updatedAt: timestamp,
      installedAt: timestamp,
      sha256: verified.sha256,
      sizeBytes: bytes.byteLength,
    };
    await store.setStatus(status);
    return { ok: true, status, sha256: verified.sha256 };
  } catch (error) {
    try {
      await store.removeBytes(pack.id);
    } catch {
      // Best-effort cleanup after a storage failure.
    }
    return fail("storage_error", error instanceof Error ? error.message : undefined);
  }
}

export async function getSpeechPackStatus(packId: string, store: SpeechPackStore): Promise<SpeechPackStatus> {
  const status = await store.getStatus(packId);
  return status ?? { packId, state: "not_installed", updatedAt: new Date(0).toISOString() };
}

export interface RemoveSpeechPackOptions {
  readonly store: SpeechPackStore;
  readonly now?: () => Date;
}

export async function removeSpeechPack(packId: string, options: RemoveSpeechPackOptions): Promise<SpeechPackStatus> {
  const now = options.now ?? (() => new Date());
  await options.store.removeBytes(packId);
  const status: SpeechPackStatus = { packId, state: "not_installed", updatedAt: now().toISOString() };
  await options.store.setStatus(status);
  return status;
}

/** Returns verified stored bytes only when the pack is installed and still matches its registered checksum. */
export async function readVerifiedSpeechPackBytes(
  pack: SpeechPack,
  store: SpeechPackStore,
): Promise<{ readonly bytes: Uint8Array; readonly sha256: string } | undefined> {
  const status = await store.getStatus(pack.id);
  if (status?.state !== "installed") return undefined;
  const bytes = await store.readBytes(pack.id);
  if (!bytes || bytes.byteLength === 0) return undefined;
  const verified = await verifySpeechPackBytes(pack, bytes);
  if (!verified.ok) return undefined;
  if (status.sha256 !== undefined && status.sha256 !== verified.sha256) return undefined;
  return { bytes, sha256: verified.sha256 };
}

/** Honest coverage: languages from packs that are actually installed and verified in local storage. */
export async function installedLanguageCoverage(
  manifest: readonly SpeechPack[] = SPEECH_PACKS,
  store: SpeechPackStore,
): Promise<readonly string[]> {
  const languages = new Set<string>();
  for (const pack of manifest) {
    const installed = await readVerifiedSpeechPackBytes(pack, store);
    if (!installed) continue;
    for (const language of pack.languages) languages.add(language);
  }
  return [...languages].sort();
}
