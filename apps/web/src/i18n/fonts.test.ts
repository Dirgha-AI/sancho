import { describe, expect, it } from "vitest";
import { SCRIPT_FONTS, loadScriptFont, type ScriptFontLoaders } from "./fonts";

describe("loadScriptFont", () => {
  it("resolves to system when the import fails, and never rejects", async () => {
    const loaders: ScriptFontLoaders = {
      Deva: () => Promise.reject(new Error("network down")),
    };
    await expect(loadScriptFont("Deva", loaders)).resolves.toBe("system");
  });

  it("resolves to loaded when the import succeeds", async () => {
    const loaders: ScriptFontLoaders = { Taml: () => Promise.resolve({}) };
    await expect(loadScriptFont("Taml", loaders)).resolves.toBe("loaded");
  });

  it("uses system fonts for Latin, which has no loader", async () => {
    await expect(loadScriptFont("Latn")).resolves.toBe("system");
    expect(Object.hasOwn(SCRIPT_FONTS, "Latn")).toBe(false);
  });

  it("does not treat inherited object keys as scripts", async () => {
    await expect(loadScriptFont("constructor")).resolves.toBe("system");
  });

  it("has a lazy loader for each demo script", () => {
    expect(Object.keys(SCRIPT_FONTS).sort()).toEqual(["Arab", "Deva", "Taml"]);
  });
});
