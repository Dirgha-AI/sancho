export interface NativePluginHandle {
  [method: string]: (options?: Record<string, unknown>) => Promise<unknown>;
}

interface CapacitorGlobal {
  readonly isNativePlatform?: boolean;
  readonly getPlatform?: () => string;
  readonly Plugins?: Readonly<Record<string, NativePluginHandle>>;
}

declare global {
  interface Window {
    readonly Capacitor?: CapacitorGlobal;
  }
}

export function isNativeAndroid(): boolean {
  if (typeof window === "undefined") return false;
  return window.Capacitor?.isNativePlatform === true && window.Capacitor.getPlatform?.() === "android";
}

export function nativePlugin(name: string): NativePluginHandle | null {
  if (!isNativeAndroid()) return null;
  return window.Capacitor?.Plugins?.[name] ?? null;
}

export async function invokeNative<T>(name: string, method: string, options: Record<string, unknown> = {}): Promise<T> {
  const plugin = nativePlugin(name);
  if (!plugin) throw new Error("native_plugin_unavailable");
  const handler = plugin[method];
  if (!handler) throw new Error("native_method_unavailable");
  return await handler(options) as T;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
