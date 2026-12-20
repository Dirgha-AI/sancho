export interface Diagnostics {
  readonly storage: { readonly usage?: number; readonly quota?: number };
  readonly persistentStorage: "granted" | "denied" | "unsupported";
  readonly microphone: "supported" | "unsupported";
  readonly camera: "supported" | "unsupported";
  readonly notifications: "supported" | "unsupported";
  readonly online: boolean;
  readonly version: string;
}

export async function readDiagnostics(): Promise<Diagnostics> {
  const manager = typeof navigator === "undefined" ? undefined : navigator.storage;
  let storage: Diagnostics["storage"] = {};
  if (manager?.estimate) {
    try { const estimate = await manager.estimate(); storage = { usage: estimate.usage, quota: estimate.quota }; } catch { storage = {}; }
  }
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  return {
    storage,
    persistentStorage: manager?.persisted ? (await manager.persisted().catch(() => false) ? "granted" : "denied") : "unsupported",
    microphone: media?.getUserMedia ? "supported" : "unsupported",
    camera: media?.getUserMedia ? "supported" : "unsupported",
    notifications: typeof Notification === "undefined" ? "unsupported" : "supported",
    online: typeof navigator === "undefined" ? true : navigator.onLine,
    version: typeof document === "undefined" ? "0.0.0" : document.querySelector('meta[name="build"]')?.getAttribute("content") ?? "0.0.0",
  };
}

export function formatBytes(value?: number): string {
  if (value === undefined) return "Unavailable";
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}
