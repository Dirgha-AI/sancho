import { base64ToBytes, bytesToBase64, invokeNative, isNativeAndroid } from "./bridge";

export interface NativeVaultReadiness {
  readonly available: boolean;
  readonly hardwareBacked: boolean;
  readonly algorithm: string;
}

export const SanchoVault = {
  isNative: isNativeAndroid,
  async putSecret(id: string, value: Uint8Array): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoVault", "putSecret", { id, value: bytesToBase64(value) });
  },
  async getSecret(id: string): Promise<Uint8Array | null> {
    if (!isNativeAndroid()) return null;
    const result = await invokeNative<{ readonly value?: string | null }>("SanchoVault", "getSecret", { id });
    if (typeof result.value !== "string") return null;
    return base64ToBytes(result.value);
  },
  async removeSecret(id: string): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoVault", "removeSecret", { id });
  },
  async removeCaseMedia(caseId: string): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoVault", "removeCaseMedia", { caseId });
  },
  async wipeVault(): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoVault", "wipeVault");
  },
  async readiness(): Promise<NativeVaultReadiness> {
    if (!isNativeAndroid()) return { available: false, hardwareBacked: false, algorithm: "Web Crypto AES-256-GCM" };
    return invokeNative("SanchoVault", "readiness");
  },
};
