import { scanForPhi } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SharedDeviceScreen } from "./SharedDeviceScreen";
import { lockSharedDevice, startSharedDevice, subjectRefForCode, type StorageLike } from "./session";

const NOW = "2026-12-19T10:00:00.000Z";

class MemoryStorage implements StorageLike {
  readonly #map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }
  removeItem(key: string): void {
    this.#map.delete(key);
  }
}

function textOf(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

describe("SharedDeviceScreen", () => {
  it("renders the setup form with labels, 56px targets and accessible headings", () => {
    const markup = renderToStaticMarkup(<SharedDeviceScreen storage={new MemoryStorage()} nowISO={() => NOW} />);
    expect(markup).toContain('aria-labelledby="shared-device-heading"');
    expect(markup).toContain('id="shared-device-heading"');
    expect(markup).toContain('for="device-label"');
    expect(markup).toContain('for="first-patient-code"');
    expect(markup).toContain("Start shared phone");
    expect(markup).toContain("min-h-14");
    expect(markup).toContain("not a name");
  });

  it("renders the lock screen with no previous patient data and an accessible handover form", () => {
    const storage = new MemoryStorage();
    const subjectA = subjectRefForCode("synthetic-patient-a");
    startSharedDevice({ storage, label: "Synthetic shared phone", subjectId: subjectA, nowISO: NOW });
    lockSharedDevice({ storage, nowISO: NOW });
    const markup = renderToStaticMarkup(<SharedDeviceScreen storage={storage} nowISO={() => NOW} />);
    expect(markup).toContain('aria-labelledby="device-locked-heading"');
    expect(markup).toContain("This phone is locked");
    expect(markup).toContain('for="next-patient-code"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain("Hand over to next patient");
    expect(markup).not.toContain("Export my data");
    expect(markup).not.toContain(subjectA);
    expect(markup).not.toContain("synthetic-patient-a");
    expect(markup).not.toContain("SYNTHETIC-SHARED-DEVICE");
    expect(scanForPhi(textOf(markup)).clean).toBe(true);
  });

  it("renders the unlocked device controls and explicit caregiver/minor consent flags", () => {
    const storage = new MemoryStorage();
    const subjectA = subjectRefForCode("synthetic-patient-a");
    startSharedDevice({ storage, label: "Synthetic shared phone", subjectId: subjectA, nowISO: NOW });
    const markup = renderToStaticMarkup(<SharedDeviceScreen storage={storage} nowISO={() => NOW} />);
    for (const label of [
      "Lock phone",
      "Export my data",
      "Delete this patient's data",
      "Caregiver proxy consent",
      "Minor guardian consent",
      "I give explicit consent for this caregiver to act as my proxy",
      "I am the patient and I am granting this consent myself",
      "I am the guardian and I consent explicitly",
      "The child assented to this",
      "This consent is explicit and recorded",
    ]) {
      expect(textOf(markup)).toContain(label);
    }
    expect(markup).toContain('for="caregiver-code"');
    expect(markup).toContain('for="minor-code"');
    expect(markup).toContain('for="minor-dob"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).not.toContain(subjectA);
    expect(markup).not.toContain("synthetic-patient-a");
    expect(scanForPhi(textOf(markup)).clean).toBe(true);
  });
});
