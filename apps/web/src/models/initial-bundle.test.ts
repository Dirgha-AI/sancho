import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";

describe("local model loading boundary", () => {
  it("does not import the model provider from the initial App or voice-note modules", () => { const app = readFileSync(fileURLToPath(new URL("../App.tsx", import.meta.url)), "utf8"); const notes = readFileSync(fileURLToPath(new URL("../voice-notes/VoiceNotesScreen.tsx", import.meta.url)), "utf8"); expect(app).not.toContain("models/provider"); expect(notes).not.toContain('from "../models/provider"'); });
  it("uses a dynamic adapter import", () => { const provider = readFileSync(fileURLToPath(new URL("./provider.ts", import.meta.url)), "utf8"); expect(provider).toContain('import("./runtime-adapter")'); });
});
