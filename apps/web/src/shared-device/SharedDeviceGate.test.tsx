import { scanForPhi } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LockedScreen } from "./LockedScreen";
import { completeHandover, type HandoverModules } from "./handoverAction";
import { gateAllowsContent, parseGateState, readGateState, type StorageLike } from "./gateState";

const NOW = "2026-12-19T10:00:00.000Z";

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function record(locked: boolean, activeSubjectId: unknown): string {
  return JSON.stringify({
    profile: { deviceId: "device-1", label: "Shared phone", shared: true, lockAfterMinutes: 5 },
    session: { deviceId: "device-1", locked, activeSubjectId, epoch: 1 },
    subjectKeys: [],
  });
}

function textOf(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

const rejectingLoad = async (): Promise<HandoverModules> => {
  throw new Error("chunk load failed");
};

describe("shared-device gate state", () => {
  it("lets content render only for no-device and unlocked-with-subject", () => {
    expect(gateAllowsContent(parseGateState(null))).toBe(true);
    expect(gateAllowsContent(parseGateState(record(false, "subject-ref")))).toBe(true);
    expect(gateAllowsContent(parseGateState(record(true, "subject-ref")))).toBe(false);
  });

  it("fails closed on a malformed or truncated record", () => {
    expect(parseGateState("{not json").kind).toBe("indeterminate");
    expect(parseGateState(JSON.stringify({ session: "nope" })).kind).toBe("indeterminate");
    expect(parseGateState(JSON.stringify({ session: { locked: "yes" } })).kind).toBe("indeterminate");
    expect(gateAllowsContent(parseGateState("{not json"))).toBe(false);
  });

  it("fails closed when an unlocked record has no bound subject", () => {
    const state = parseGateState(record(false, null));
    expect(state.kind).toBe("indeterminate");
    expect(gateAllowsContent(state)).toBe(false);
  });

  it("fails closed when storage refuses to be read", () => {
    const throwing: StorageLike = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {},
      removeItem() {},
    };
    expect(readGateState(throwing).kind).toBe("indeterminate");
    expect(gateAllowsContent(readGateState(throwing))).toBe(false);
  });

  it("reports no device for an empty store and for server rendering", () => {
    expect(readGateState(new MemoryStorage()).kind).toBe("no_device");
    expect(readGateState(undefined).kind).toBe("no_device");
  });
});

describe("locked screen", () => {
  it("renders the handover form with no patient data for a locked session", () => {
    const markup = renderToStaticMarkup(
      <LockedScreen variant="locked" storage={new MemoryStorage()} nowISO={() => NOW} />,
    );
    expect(markup).toContain("This phone is locked");
    expect(markup).toContain('for="next-patient-code"');
    expect(markup).toContain("Hand over to next patient");
    expect(markup).not.toContain("Export my data");
    expect(scanForPhi(textOf(markup)).clean).toBe(true);
  });

  it("renders no handover form when the device state is indeterminate", () => {
    const markup = renderToStaticMarkup(
      <LockedScreen variant="indeterminate" storage={new MemoryStorage()} nowISO={() => NOW} />,
    );
    expect(markup).not.toContain('for="next-patient-code"');
    expect(markup).toContain("No patient data is shown");
  });
});

describe("lazy handover", () => {
  it("keeps the device locked and writes nothing when the chunk fails to load", async () => {
    const storage = new MemoryStorage();
    storage.setItem("sancho.sharedDevice.v1", record(true, null));
    const before = storage.getItem("sancho.sharedDevice.v1");
    const outcome = await completeHandover({ storage, code: "next-patient", nowISO: NOW, load: rejectingLoad });
    expect(outcome).toEqual({ ok: false, reason: "load_failed" });
    expect(storage.getItem("sancho.sharedDevice.v1")).toBe(before);
  });

  it("rejects an empty code before any module loads", async () => {
    let loaded = false;
    const outcome = await completeHandover({
      storage: new MemoryStorage(),
      code: "   ",
      nowISO: NOW,
      load: async () => {
        loaded = true;
        throw new Error("should not load");
      },
    });
    expect(outcome).toEqual({ ok: false, reason: "invalid_code" });
    expect(loaded).toBe(false);
  });
});
