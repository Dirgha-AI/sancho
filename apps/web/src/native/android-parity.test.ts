import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeNative, isNativeAndroid } from "./bridge";
import { SanchoAlarms } from "./SanchoAlarms";
import { SanchoAudio } from "./SanchoAudio";
import { SanchoVault } from "./SanchoVault";

const KOTLIN_DIR = new URL("../../android/app/src/main/java/org/dirgha/sancho/", import.meta.url);

interface PluginContract {
  readonly plugin: string;
  readonly tsFile: string;
  readonly ktFile: string;
  readonly ktClass: string;
  readonly responseFields: readonly string[];
}

const PLUGINS: readonly PluginContract[] = [
  {
    plugin: "SanchoAlarms",
    tsFile: "SanchoAlarms.ts",
    ktFile: "SanchoAlarmPlugin.kt",
    ktClass: "SanchoAlarmPlugin",
    responseFields: ["scheduled", "exact", "reason", "notificationsGranted", "exactAlarms", "notifications"],
  },
  {
    plugin: "SanchoAudio",
    tsFile: "SanchoAudio.ts",
    ktFile: "SanchoAudioPlugin.kt",
    ktClass: "SanchoAudioPlugin",
    responseFields: ["sessionId", "chunkMs", "segments", "name", "mime", "durationMs", "sizeBytes", "base64", "foregroundAudio", "microphone"],
  },
  {
    plugin: "SanchoVault",
    tsFile: "SanchoVault.ts",
    ktFile: "SanchoVaultPlugin.kt",
    ktClass: "SanchoVaultPlugin",
    responseFields: ["value", "available", "hardwareBacked", "algorithm"],
  },
];

function readKt(name: string): string {
  return readFileSync(fileURLToPath(new URL(name, KOTLIN_DIR)), "utf8");
}

function readTs(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
}

interface KotlinPluginSource {
  readonly name: string;
  /** @PluginMethod name -> option keys read via call.getString/getBoolean/getLong/... */
  readonly methods: ReadonlyMap<string, ReadonlySet<string>>;
  readonly responseKeys: ReadonlySet<string>;
  readonly source: string;
}

function parseKotlin(source: string): KotlinPluginSource {
  const nameMatch = source.match(/@CapacitorPlugin\([\s\S]*?name\s*=\s*"([^"]+)"/);
  const name = nameMatch?.[1];
  if (!name) throw new Error("CapacitorPlugin name not found in Kotlin source");

  const methodIndexes: number[] = [];
  for (const match of source.matchAll(/@PluginMethod/g)) {
    if (match.index !== undefined) methodIndexes.push(match.index);
  }

  const methods = new Map<string, Set<string>>();
  methodIndexes.forEach((start, index) => {
    const end = methodIndexes[index + 1] ?? source.length;
    const slice = source.slice(start, end);
    const funMatch = slice.match(/\bfun\s+(\w+)\s*\(/);
    const method = funMatch?.[1];
    if (!method) return;
    const keys = new Set<string>();
    for (const callMatch of slice.matchAll(/call\.get(?:String|Boolean|Long|Int|Double|Float)\(\s*"([^"]+)"/g)) {
      const key = callMatch[1];
      if (key) keys.add(key);
    }
    methods.set(method, keys);
  });

  const responseKeys = new Set<string>();
  for (const putMatch of source.matchAll(/\bput\(\s*"([^"]+)"/g)) {
    const key = putMatch[1];
    if (key) responseKeys.add(key);
  }

  return { name, methods, responseKeys, source };
}

interface TsInvoke {
  readonly plugin: string;
  readonly method: string;
  readonly keys: ReadonlySet<string>;
}

function parseTsInvokes(source: string): TsInvoke[] {
  const invokes: TsInvoke[] = [];
  const invokeRe = /invokeNative\s*(?:<[^>]*>)?\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*(?:,\s*\{([^}]*)\})?\s*\)/g;
  for (const match of source.matchAll(invokeRe)) {
    const plugin = match[1];
    const method = match[2];
    if (!plugin || !method) continue;
    const keys = new Set<string>();
    const options = match[3];
    if (options) {
      // Option literals in the TS bridges are flat (`{ id, dueAtMs }`,
      // `{ sessionId, consentConfirmed: true }`), so the leading identifier
      // of each comma-separated part is the option key.
      for (const part of options.split(",")) {
        const token = part.trim().match(/^(?:["']([^"']+)["']|([A-Za-z_$][\w$]*))\s*(?::|$)/);
        const key = token?.[1] ?? token?.[2];
        if (key) keys.add(key);
      }
    }
    invokes.push({ plugin, method, keys });
  }
  return invokes;
}

function parsedContract(contract: PluginContract): {
  kotlin: KotlinPluginSource;
  tsSource: string;
  invokes: TsInvoke[];
} {
  const kotlin = parseKotlin(readKt(contract.ktFile));
  const tsSource = readTs(contract.tsFile);
  return { kotlin, tsSource, invokes: parseTsInvokes(tsSource) };
}

function native(plugins: Record<string, Record<string, ReturnType<typeof vi.fn>>>): void {
  vi.stubGlobal("window", { Capacitor: { isNativePlatform: true, getPlatform: () => "android", Plugins: plugins } });
}

afterEach(() => vi.unstubAllGlobals());

describe("Android Capacitor source contract (TS <-> Kotlin)", () => {
  it("declares matching @CapacitorPlugin names for all three plugins", () => {
    for (const contract of PLUGINS) {
      const { kotlin, invokes } = parsedContract(contract);
      expect(kotlin.name).toBe(contract.plugin);
      expect([...new Set(invokes.map((invoke) => invoke.plugin))]).toEqual([contract.plugin]);
    }
  });

  it("registers all three plugins in MainActivity.java", () => {
    const mainActivity = readKt("MainActivity.java");
    for (const contract of PLUGINS) {
      expect(mainActivity).toContain(`registerPlugin(${contract.ktClass}.class)`);
    }
  });

  it("exposes every Kotlin @PluginMethod from TS and nothing extra", () => {
    for (const contract of PLUGINS) {
      const { kotlin, invokes } = parsedContract(contract);
      const tsMethods = [...new Set(invokes.map((invoke) => invoke.method))].sort();
      const ktMethods = [...kotlin.methods.keys()].sort();
      expect(tsMethods, `${contract.plugin} TS methods`).toEqual(ktMethods);
    }
  });

  it("sends exactly the option keys Kotlin reads for each method", () => {
    for (const contract of PLUGINS) {
      const { kotlin, invokes } = parsedContract(contract);
      const tsKeysByMethod = new Map<string, Set<string>>();
      for (const invoke of invokes) {
        const merged = tsKeysByMethod.get(invoke.method) ?? new Set<string>();
        for (const key of invoke.keys) merged.add(key);
        tsKeysByMethod.set(invoke.method, merged);
      }
      for (const [method, ktKeys] of kotlin.methods) {
        const tsKeys = tsKeysByMethod.get(method);
        expect(tsKeys, `${contract.plugin}.${method} missing in TS`).toBeDefined();
        expect([...(tsKeys ?? [])].sort(), `${contract.plugin}.${method} option keys`).toEqual([...ktKeys].sort());
      }
    }
  });

  it("returns the response fields TS consumes (Kotlin put(...) <-> TS)", () => {
    for (const contract of PLUGINS) {
      const { kotlin, tsSource } = parsedContract(contract);
      for (const field of contract.responseFields) {
        expect(kotlin.responseKeys.has(field), `${contract.plugin} Kotlin put("${field}")`).toBe(true);
        expect(new RegExp(`\\b${field}\\b`).test(tsSource), `${contract.plugin} TS references "${field}"`).toBe(true);
      }
    }
    // Property accesses the TS wrappers actually perform on native results.
    expect(readTs("SanchoAudio.ts")).toContain("result.base64");
    expect(readTs("SanchoVault.ts")).toContain("result.value");
  });
});

describe("non-native browser fallback", () => {
  it("isNativeAndroid() is false without Capacitor and guarded methods fall back cleanly", async () => {
    vi.stubGlobal("window", {});
    expect(isNativeAndroid()).toBe(false);
    expect(await SanchoAudio.readiness()).toEqual({ foregroundAudio: false, microphone: false, chunkMs: 0 });
    expect(await SanchoAlarms.scheduleReminder("prescription-123", 1_800_000_000_000)).toEqual({
      scheduled: false,
      exact: false,
      reason: "web_notification_fallback",
    });
    expect((await SanchoAlarms.readiness()).exactAlarms).toBe(false);
    expect(await SanchoVault.getSecret("case-media")).toBeNull();
    await expect(SanchoVault.putSecret("case-media", new Uint8Array([1]))).resolves.toBeUndefined();
    await expect(SanchoAudio.deleteSession("session-1")).resolves.toBeUndefined();
    await expect(SanchoVault.removeSecret("case-media")).resolves.toBeUndefined();
  });

  it("unguarded native calls throw native_plugin_unavailable in a browser", async () => {
    vi.stubGlobal("window", {});
    await expect(SanchoAudio.startRecording("session-1")).rejects.toThrow("native_plugin_unavailable");
    await expect(invokeNative("SanchoVault", "getSecret", { id: "case-media" })).rejects.toThrow("native_plugin_unavailable");
  });

  it("throws native_plugin_unavailable when native but the plugin is absent", async () => {
    native({});
    expect(isNativeAndroid()).toBe(true);
    await expect(SanchoAudio.startRecording("session-1")).rejects.toThrow("native_plugin_unavailable");
  });
});
