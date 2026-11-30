import { describe, expect, it } from "vitest";
import { getModelPackState, MODEL_PACKS, packsForLanguage, removeModelPack, setModelPackState, validateModelPackRegistry } from "./registry";

describe("local model-pack registry", () => {
  it("validates metadata and exposes language-specific packs", () => { expect(validateModelPackRegistry(MODEL_PACKS)).toHaveLength(1); expect(packsForLanguage("hi-IN").length).toBe(1); expect(packsForLanguage("xx")).toEqual([]); });
  it("tracks install and remove state without storing health data", () => { const values = new Map<string, string>(); const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) }; const id = MODEL_PACKS[0]!.id; expect(getModelPackState(id, storage).state).toBe("not_installed"); expect(setModelPackState(id, "installed", storage).state).toBe("installed"); expect(removeModelPack(id, storage).state).toBe("not_installed"); });
});
