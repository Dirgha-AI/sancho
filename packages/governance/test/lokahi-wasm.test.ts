import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  classifyToolWithWasm,
  clearLokahiWasmCache,
  createLokahiWasmFromBytes,
  loadLokahiWasm,
  loadLokahiWasmNode,
  screenRedFlagWithWasm,
  type LokahiRedFlagInput,
} from "../src/lokahi-wasm.js";
import { APPROVAL_REQUIRED_ACTIONS, PROHIBITED_ACTIONS, READ_ONLY_ACTIONS, evaluateToolCall } from "../src/policy.js";

const WASM_URL = new URL("../wasm/lokahi_gate.wasm", import.meta.url);
const wasmBytes = readFileSync(WASM_URL);

/** Independent TS reference for the red-flag precedence in packages/core/src/redflags/evaluate.ts. */
function referenceRedFlagState(input: LokahiRedFlagInput): "triggered" | "negative_by_explicit_answer" | "unclear" {
  if (input.chestPainYes || input.breathingYes) {
    return "triggered";
  }
  if (input.allExplicitNo && input.packReviewed) {
    return "negative_by_explicit_answer";
  }
  return "unclear";
}

describe("lokahi WASM artefact", () => {
  it("is a valid wasm module within the 64 KiB budget", () => {
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(64 * 1024);
    // wasm magic + version (0x01 0x00 0x00 0x00)
    expect([...wasmBytes.subarray(0, 8)]).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    expect(() => new WebAssembly.Module(wasmBytes)).not.toThrow();
  });

  it("exposes the manual linear-memory C ABI", () => {
    const gate = createLokahiWasmFromBytes(wasmBytes);
    for (const name of [
      "memory",
      "lokahi_alloc",
      "lokahi_free",
      "alloc",
      "dealloc",
      "classify_tool_code",
      "classify_tool_name",
      "evaluate_redflag_flags",
      "screen_redflag_inputs",
    ]) {
      expect(gate.instance.exports, name).toHaveProperty(name);
    }
    expect(gate.instance.exports.memory).toBeInstanceOf(WebAssembly.Memory);
  });

  it("classifies identically through the short-name aliases", () => {
    const gate = createLokahiWasmFromBytes(wasmBytes);
    const exports = gate.instance.exports as unknown as {
      alloc(len: number): number;
      dealloc(ptr: number, len: number): void;
      classify_tool_name(ptr: number, len: number): number;
      screen_redflag_inputs(c: number, b: number, a: number, p: number): number;
    };
    const name = new TextEncoder().encode("prescribe_dose");
    const ptr = exports.alloc(name.byteLength);
    try {
      new Uint8Array((gate.instance.exports.memory as WebAssembly.Memory).buffer, ptr, name.byteLength).set(name);
      expect(exports.classify_tool_name(ptr, name.byteLength)).toBe(0);
    } finally {
      exports.dealloc(ptr, name.byteLength);
    }
    expect(exports.screen_redflag_inputs(0, 0, 1, 1)).toBe(1);
    expect(exports.screen_redflag_inputs(1, 0, 1, 1)).toBe(2);
  });
});

describe("Rule 14 parity: WASM vs evaluateToolCall (policy.ts)", () => {
  it("denies every prohibited action, with or without trusting keys", () => {
    expect([...PROHIBITED_ACTIONS].sort()).toEqual(
      ["adjust_dose", "approve_instruction", "diagnose", "diagnosis", "prescribe_dose", "recommend_dose"].sort(),
    );
    for (const tool of PROHIBITED_ACTIONS) {
      expect(classifyToolWithWasm(tool), tool).toEqual({ verdict: "DENY", code: 0 });
      expect(evaluateToolCall(tool, {}).verdict).toBe("DENY");
    }
  });

  it("requires Ed25519 approval for every approval-required action", () => {
    expect([...APPROVAL_REQUIRED_ACTIONS].sort()).toEqual(
      ["create_reminder", "emit_medication_request", "order_medication", "prescribe", "schedule_reminder"].sort(),
    );
    for (const tool of APPROVAL_REQUIRED_ACTIONS) {
      expect(classifyToolWithWasm(tool), tool).toEqual({ verdict: "REQUIRE_ED25519_APPROVAL", code: 1 });
      // Parity with no approval supplied: TS also refuses (until a
      // trusted clinician signature over the exact payload is presented,
      // which by design stays in TypeScript, not in the WASM gate).
      expect(evaluateToolCall(tool, {}).verdict).toBe("REQUIRE_ED25519_APPROVAL");
    }
  });

  it("allows every read-only action", () => {
    expect([...READ_ONLY_ACTIONS].sort()).toEqual(
      ["arniko_redact", "dirgha_brief", "fhir_export", "lokahi_screen", "read_case", "read_transcript"].sort(),
    );
    for (const tool of READ_ONLY_ACTIONS) {
      expect(classifyToolWithWasm(tool), tool).toEqual({ verdict: "ALLOW", code: 2 });
      expect(evaluateToolCall(tool, {}).verdict).toBe("ALLOW");
    }
  });

  it("fails closed on unknown tools, exactly like Rule 14", () => {
    for (const tool of ["", "launch_missiles", "Diagnose", "DIAGNOSE", "diagnose ", " diagnose", "prescribe_dose2", "read_case ", "create-reminder"]) {
      expect(classifyToolWithWasm(tool), JSON.stringify(tool)).toEqual({ verdict: "DENY", code: -1 });
      expect(evaluateToolCall(tool, {}).verdict, tool).toBe("DENY");
      expect(evaluateToolCall(tool, {}).reason).toBe("unknown_tool");
    }
  });

  it("is exact-match and case-sensitive, like the TS Sets", () => {
    for (const tool of ["READ_CASE", "Read_Case", "read-case", "read_cases", "lokahi__screen"]) {
      expect(loadLokahiWasm().classifyToolCode(tool), tool).toBe(-1);
    }
  });
});

describe("red-flag parity: WASM vs evaluate.ts precedence", () => {
  it("matches the TS reference on all 16 flag combinations", () => {
    for (const chestPainYes of [false, true]) {
      for (const breathingYes of [false, true]) {
        for (const allExplicitNo of [false, true]) {
          for (const packReviewed of [false, true]) {
            const input = { chestPainYes, breathingYes, allExplicitNo, packReviewed };
            expect(screenRedFlagWithWasm(input), JSON.stringify(input)).toBe(referenceRedFlagState(input));
          }
        }
      }
    }
  });

  it("triggered beats an explicit negative, including a reviewed pack", () => {
    expect(screenRedFlagWithWasm({ chestPainYes: true, breathingYes: false, allExplicitNo: true, packReviewed: true })).toBe("triggered");
    expect(screenRedFlagWithWasm({ chestPainYes: false, breathingYes: true, allExplicitNo: true, packReviewed: true })).toBe("triggered");
  });

  it("only a reviewed pack with every explicit no is negative", () => {
    expect(screenRedFlagWithWasm({ chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: true })).toBe("negative_by_explicit_answer");
    // Unreviewed packs never read as safe.
    expect(screenRedFlagWithWasm({ chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: false })).toBe("unclear");
    expect(screenRedFlagWithWasm({ chestPainYes: false, breathingYes: false, allExplicitNo: false, packReviewed: true })).toBe("unclear");
    expect(screenRedFlagWithWasm({ chestPainYes: false, breathingYes: false, allExplicitNo: false, packReviewed: false })).toBe("unclear");
  });

  it("raw codes are 2 / 1 / 0 as specified", () => {
    const gate = loadLokahiWasm();
    expect(gate.evaluateRedFlagFlags({ chestPainYes: true, breathingYes: false, allExplicitNo: false, packReviewed: false })).toBe(2);
    expect(gate.evaluateRedFlagFlags({ chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: true })).toBe(1);
    expect(gate.evaluateRedFlagFlags({ chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: false })).toBe(0);
  });
});

describe("loader behaviour", () => {
  it("createLokahiWasmFromBytes builds a working gate from raw bytes alone (browser path)", () => {
    clearLokahiWasmCache();
    const gate = createLokahiWasmFromBytes(new Uint8Array(wasmBytes));
    expect(gate.classifyToolWithWasm("read_case")).toEqual({ verdict: "ALLOW", code: 2 });
    expect(gate.screenRedFlagWithWasm({ chestPainYes: false, breathingYes: true, allExplicitNo: false, packReviewed: false })).toBe("triggered");
    // Top-level helpers now delegate to the seeded singleton.
    expect(classifyToolWithWasm("diagnose")).toEqual({ verdict: "DENY", code: 0 });
  });

  it("loadLokahiWasm() resolves ../wasm from src/ and caches a singleton", () => {
    clearLokahiWasmCache();
    const first = loadLokahiWasm();
    expect(first).toBe(loadLokahiWasm());
    expect(first.classifyToolCode("fhir_export")).toBe(2);
  });

  it("loadLokahiWasmNode() resolves the same artefact asynchronously", async () => {
    clearLokahiWasmCache();
    const gate = await loadLokahiWasmNode();
    expect(gate.classifyToolWithWasm("prescribe")).toEqual({ verdict: "REQUIRE_ED25519_APPROVAL", code: 1 });
    expect(await loadLokahiWasmNode()).toBe(gate);
  });

  it("barrel import stays browser-safe (no static node: imports in lokahi-wasm)", async () => {
    const source = readFileSync(new URL("../src/lokahi-wasm.ts", import.meta.url), "utf8");
    // Static import/export-from of a Node builtin would break Vite;
    // the dynamic, variable-specifier import is fine and not matched here.
    expect(source).not.toMatch(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?["']node:/m);
    expect(source).not.toMatch(/^\s*export\s+.*from\s+["']node:/m);
    const barrel = await import("../src/index.js");
    expect(barrel.classifyToolWithWasm("diagnose")).toEqual({ verdict: "DENY", code: 0 });
    expect(barrel.screenRedFlagWithWasm({ chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: false })).toBe("unclear");
  });

  it("compiled dist/lokahi-wasm.js resolves the identical ../wasm path", async () => {
    const distUrl = new URL("../dist/lokahi-wasm.js", import.meta.url);
    if (!existsSync(distUrl)) {
      // `npm run build -w packages/governance` has not run yet; the src
      // loader parity above still covers the artefact. The verification
      // command builds before testing, so this runs there.
      return;
    }
    const specifier = distUrl.href;
    const dist = (await import(/* @vite-ignore */ specifier)) as typeof import("../src/lokahi-wasm.js");
    expect(dist.classifyToolWithWasm("order_medication")).toEqual({ verdict: "REQUIRE_ED25519_APPROVAL", code: 1 });
    expect(dist.screenRedFlagWithWasm({ chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: true })).toBe("negative_by_explicit_answer");
  });
});
