export interface Envelope { readonly v: 1; readonly iv: Uint8Array; readonly ct: ArrayBuffer }
export class StoreError extends Error { constructor(readonly code: "quota" | "decrypt_failed" | "unavailable") { super(code); this.name = "StoreError"; } }
const encoder = new TextEncoder(); const decoder = new TextDecoder();
function subtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new StoreError("unavailable");
  return subtle;
}
export async function createDataKey(): Promise<CryptoKey> { return subtleCrypto().generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]) as Promise<CryptoKey>; }
export async function seal(key: CryptoKey, value: unknown): Promise<Envelope> { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await subtleCrypto().encrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource }, key, encoder.encode(JSON.stringify(value)) as unknown as BufferSource); return { v: 1, iv, ct }; }
export async function open(key: CryptoKey, env: Envelope): Promise<unknown> { try { return JSON.parse(decoder.decode(await subtleCrypto().decrypt({ name: "AES-GCM", iv: env.iv as unknown as BufferSource }, key, env.ct))); } catch (error) { if (error instanceof StoreError) throw error; throw new StoreError("decrypt_failed"); } }
