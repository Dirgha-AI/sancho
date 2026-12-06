/**
 * Lokahi WASM gate — the Rule 14 classifier and red-flag screen compiled
 * to a dependency-free pure-Rust WebAssembly module
 * (`crates/lokahi-wasm`, built artefact `../wasm/lokahi_gate.wasm`).
 *
 * This module is deliberately browser-safe: it has no static `node:*`
 * imports, so the `@sancho/governance` barrel can re-export it without
 * breaking Vite browser bundling of `apps/web`. Everything here runs on
 * the standard `WebAssembly` global plus, only in Node, a lazily
 * resolved builtin for reading the `.wasm` file from disk.
 *
 * Parity contract:
 * - {@link classifyToolWithWasm} mirrors `evaluateToolCall` in
 *   `./policy.ts` *without* an approval context: prohibited and unknown
 *   tools are `DENY` (codes `0` and `-1`), approval-required tools are
 *   `REQUIRE_ED25519_APPROVAL` (code `1`), read-only tools are `ALLOW`
 *   (code `2`). Signature verification stays in TypeScript.
 * - {@link screenRedFlagWithWasm} mirrors the precedence of
 *   `evaluateRedFlags` in `@sancho/core` for the explicit flags:
 *   triggered beats everything, `negative_by_explicit_answer` requires
 *   every explicit `no` *and* a reviewed pack, all else is `unclear`.
 */

export type LokahiToolVerdict = "DENY" | "REQUIRE_ED25519_APPROVAL" | "ALLOW";

/** Raw classifier result: `0` prohibited, `1` approval required, `2` read-only, `-1` unknown. */
export interface LokahiWasmToolDecision {
  readonly verdict: LokahiToolVerdict;
  readonly code: number;
}

export type LokahiRedFlagVerdict = "triggered" | "negative_by_explicit_answer" | "unclear";

/** Explicit red-flag inputs to the WASM screen (see `evaluate.ts` precedence). */
export interface LokahiRedFlagInput {
  readonly chestPainYes: boolean;
  readonly breathingYes: boolean;
  readonly allExplicitNo: boolean;
  readonly packReviewed: boolean;
}

export interface LokahiWasmGate {
  /** The compiled module this gate was instantiated from. */
  readonly module: WebAssembly.Module;
  readonly instance: WebAssembly.Instance;
  /** Raw Rule 14 class code for a tool name: 0, 1, 2, or -1 (unknown, fail closed). */
  classifyToolCode(toolName: string): number;
  classifyToolWithWasm(toolName: string): LokahiWasmToolDecision;
  /** Raw red-flag code for the flags: 2 triggered, 1 negative-by-answer, 0 unclear. */
  evaluateRedFlagFlags(input: LokahiRedFlagInput): number;
  screenRedFlagWithWasm(input: LokahiRedFlagInput): LokahiRedFlagVerdict;
}

type AllocFn = (len: number) => number;
type FreeFn = (ptr: number, len: number) => void;
type ClassifyFn = (ptr: number, len: number) => number;
type EvaluateFn = (chestPainYes: number, breathingYes: number, allExplicitNo: number, packReviewed: number) => number;

interface LokahiWasmExports {
  readonly memory?: unknown;
  readonly lokahi_alloc?: unknown;
  readonly alloc?: unknown;
  readonly lokahi_free?: unknown;
  readonly dealloc?: unknown;
  readonly classify_tool_code?: unknown;
  readonly classify_tool_name?: unknown;
  readonly evaluate_redflag_flags?: unknown;
  readonly screen_redflag_inputs?: unknown;
}

interface NodeFsLike {
  readFileSync(path: URL): Uint8Array;
}

interface NodeProcessLike {
  getBuiltinModule?(id: string): unknown;
}

const encoder = new TextEncoder();

let cachedGate: LokahiWasmGate | undefined;
let cachedModule: WebAssembly.Module | undefined;

function asFunction<T>(value: unknown, exportName: string): T {
  if (typeof value !== "function") {
    throw new Error(`lokahi_gate.wasm does not export ${exportName}(); the artefact is stale or corrupt.`);
  }
  return value as T;
}

function verdictForCode(code: number): LokahiWasmToolDecision {
  switch (code) {
    case 0:
      return { verdict: "DENY", code };
    case 1:
      return { verdict: "REQUIRE_ED25519_APPROVAL", code };
    case 2:
      return { verdict: "ALLOW", code };
    default:
      // Unknown tool names (and any unexpected code) fail closed, exactly
      // like Rule 14 in policy.ts: silence is refusal.
      return { verdict: "DENY", code };
  }
}

function redFlagVerdictForCode(code: number): LokahiRedFlagVerdict {
  switch (code) {
    case 2:
      return "triggered";
    case 1:
      return "negative_by_explicit_answer";
    default:
      return "unclear";
  }
}

/**
 * Builds a gate from already-loaded WASM bytes using only the standard
 * `WebAssembly` global — 100% browser-safe (fetch the bytes yourself, or
 * bundle them, and hand them over). The created gate becomes the cached
 * singleton used by {@link classifyToolWithWasm} / {@link screenRedFlagWithWasm}.
 */
export function createLokahiWasmFromBytes(bytes: Uint8Array | ArrayBuffer): LokahiWasmGate {
  // Copy into a fresh ArrayBuffer-backed view: WebAssembly.Module wants a
  // BufferSource, and a caller-supplied Uint8Array may be a view onto a
  // larger (or shared) buffer.
  const view: Uint8Array<ArrayBuffer> = new Uint8Array(bytes as Uint8Array<ArrayBuffer>);
  const module = cachedModule ?? new WebAssembly.Module(view);
  const instance = new WebAssembly.Instance(module);
  const gate = buildGate(module, instance);
  cachedModule = module;
  cachedGate = gate;
  return gate;
}

function buildGate(module: WebAssembly.Module, instance: WebAssembly.Instance): LokahiWasmGate {
  const exports = instance.exports as LokahiWasmExports;
  if (!(exports.memory instanceof WebAssembly.Memory)) {
    throw new Error("lokahi_gate.wasm does not export linear memory; the artefact is stale or corrupt.");
  }
  const memory: WebAssembly.Memory = exports.memory;
  const alloc = asFunction<AllocFn>(exports.lokahi_alloc ?? exports.alloc, "lokahi_alloc");
  const free = asFunction<FreeFn>(exports.lokahi_free ?? exports.dealloc, "lokahi_free");
  const classify = asFunction<ClassifyFn>(
    exports.classify_tool_code ?? exports.classify_tool_name,
    "classify_tool_code",
  );
  const evaluate = asFunction<EvaluateFn>(
    exports.evaluate_redflag_flags ?? exports.screen_redflag_inputs,
    "evaluate_redflag_flags",
  );

  function classifyToolCode(toolName: string): number {
    const bytes = encoder.encode(toolName);
    const ptr = alloc(bytes.byteLength);
    if (ptr === 0) {
      throw new Error("lokahi_gate.wasm allocation failed in lokahi_alloc().");
    }
    try {
      if (bytes.byteLength > 0) {
        // Re-read memory.buffer after alloc: allocating may have grown
        // (and detached) the previous buffer.
        new Uint8Array(memory.buffer, ptr, bytes.byteLength).set(bytes);
      }
      return classify(ptr, bytes.byteLength) | 0;
    } finally {
      free(ptr, bytes.byteLength);
    }
  }

  function evaluateRedFlagFlags(input: LokahiRedFlagInput): number {
    return (
      evaluate(
        input.chestPainYes ? 1 : 0,
        input.breathingYes ? 1 : 0,
        input.allExplicitNo ? 1 : 0,
        input.packReviewed ? 1 : 0,
      ) | 0
    );
  }

  return {
    module,
    instance,
    classifyToolCode,
    classifyToolWithWasm: (toolName: string) => verdictForCode(classifyToolCode(toolName)),
    evaluateRedFlagFlags,
    screenRedFlagWithWasm: (input: LokahiRedFlagInput) => redFlagVerdictForCode(evaluateRedFlagFlags(input)),
  };
}

/**
 * Reads `../wasm/lokahi_gate.wasm` synchronously through Node's builtin
 * module accessor — no static `node:fs` import, so bundlers never see a
 * Node dependency. The relative path resolves identically from
 * `src/lokahi-wasm.ts` (tests/tsx) and from `dist/lokahi-wasm.js` (build),
 * because both sit one level below `packages/governance/`.
 */
function readWasmBytesSyncFromNode(): Uint8Array | undefined {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const getBuiltinModule = proc?.getBuiltinModule;
  if (typeof getBuiltinModule !== "function") {
    return undefined;
  }
  const fs = getBuiltinModule("node:fs") as NodeFsLike | undefined;
  if (typeof fs?.readFileSync !== "function") {
    return undefined;
  }
  return fs.readFileSync(new URL("../wasm/lokahi_gate.wasm", import.meta.url));
}

/**
 * Loads the bundled WASM module synchronously in Node and returns the
 * cached gate (loading and caching on first call). In a browser `process`
 * is absent, so prefer {@link createLokahiWasmFromBytes} with bytes you
 * fetched/bundled, or {@link loadLokahiWasmNode} which falls back to
 * `fetch`. `await loadLokahiWasm()` also works for callers expecting a
 * promise-shaped loader.
 */
export function loadLokahiWasm(): LokahiWasmGate {
  if (cachedGate) {
    return cachedGate;
  }
  let bytes: Uint8Array | undefined;
  try {
    bytes = readWasmBytesSyncFromNode();
  } catch {
    bytes = undefined;
  }
  if (!bytes) {
    throw new Error(
      "Lokahi WASM artefact could not be read synchronously. In Node, ensure " +
        "packages/governance/wasm/lokahi_gate.wasm exists; in a browser, fetch the " +
        "bytes and pass them to createLokahiWasmFromBytes(), or use loadLokahiWasmNode().",
    );
  }
  return createLokahiWasmFromBytes(bytes);
}

/**
 * Asynchronous loader: reads the artefact with a dynamic `node:fs`
 * import in Node, falling back to `fetch` of the `../wasm/` URL in a
 * browser. The specifier is a variable behind `@vite-ignore` so Vite
 * never tries to bundle a Node builtin into the web app.
 */
export async function loadLokahiWasmNode(): Promise<LokahiWasmGate> {
  if (cachedGate) {
    return cachedGate;
  }
  const url = new URL("../wasm/lokahi_gate.wasm", import.meta.url);
  const fsSpecifier = "node:fs";
  try {
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as NodeFsLike;
    return createLokahiWasmFromBytes(fs.readFileSync(url));
  } catch {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Lokahi WASM artefact could not be loaded from ${url.href} (HTTP ${response.status}).`);
    }
    return createLokahiWasmFromBytes(new Uint8Array(await response.arrayBuffer()));
  }
}

/** Alias for {@link loadLokahiWasmNode}: the promise-shaped loader. */
export function loadLokahiWasmAsync(): Promise<LokahiWasmGate> {
  return loadLokahiWasmNode();
}

/** Drops the cached gate/module singleton (e.g. between tests). */
export function clearLokahiWasmCache(): void {
  cachedGate = undefined;
  cachedModule = undefined;
}

function requireGate(): LokahiWasmGate {
  // Lazily loads synchronously in Node; in a browser the caller must have
  // seeded the cache via createLokahiWasmFromBytes()/loadLokahiWasmNode().
  return cachedGate ?? loadLokahiWasm();
}

/**
 * Classifies a tool name with the WASM Rule 14 gate. Mirrors
 * `evaluateToolCall(toolName, args)` with no approval context:
 * prohibited/unknown -> `DENY`, approval-required ->
 * `REQUIRE_ED25519_APPROVAL`, read-only -> `ALLOW`.
 */
export function classifyToolWithWasm(toolName: string): LokahiWasmToolDecision {
  return requireGate().classifyToolWithWasm(toolName);
}

/** Screens the explicit red-flag flags with the WASM gate (TS precedence, fail closed). */
export function screenRedFlagWithWasm(input: LokahiRedFlagInput): LokahiRedFlagVerdict {
  return requireGate().screenRedFlagWithWasm(input);
}
