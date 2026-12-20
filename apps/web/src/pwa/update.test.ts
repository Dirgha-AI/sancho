import { describe, expect, it } from "vitest";
import { createUpdateGate } from "./update";

describe("PWA update gate", () => {
  it("shows the prompt once when nothing is recording", () => {
    let shown = 0;
    const gate = createUpdateGate(() => false, () => {
      shown++;
    });
    gate.onNeedRefresh();
    gate.onNeedRefresh();
    expect(shown).toBe(1);
  });

  it("defers while recording, then shows exactly once after it stops", () => {
    let recording = true;
    let shown = 0;
    const gate = createUpdateGate(() => recording, () => {
      shown++;
    });
    gate.onNeedRefresh();
    expect(shown).toBe(0);
    gate.onRecordingStopped();
    expect(shown).toBe(0);
    recording = false;
    gate.onRecordingStopped();
    expect(shown).toBe(1);
    gate.onNeedRefresh();
    expect(shown).toBe(1);
  });
});
