import { describe, expect, it } from "vitest";
import { LARGE_TEXT_KEY, applyTextSize, readLargeText, writeLargeText } from "./prefs";

/** A fake Storage that keeps values in a Map. */
function fakeStorage(initial: Record<string, string> = {}): Storage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

/** A Storage whose every call throws, as in some private browsing modes. */
const throwingStorage: Storage = {
  length: 0,
  clear: () => {
    throw new Error("blocked");
  },
  getItem: () => {
    throw new Error("blocked");
  },
  key: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("large-text preference", () => {
  it("uses the key vc.largeText", () => {
    expect(LARGE_TEXT_KEY).toBe("vc.largeText");
  });

  it("reads on only for the exact value true", () => {
    expect(readLargeText(fakeStorage({ [LARGE_TEXT_KEY]: "true" }))).toBe(true);
    expect(readLargeText(fakeStorage({ [LARGE_TEXT_KEY]: "TRUE" }))).toBe(false);
    expect(readLargeText(fakeStorage({ [LARGE_TEXT_KEY]: "1" }))).toBe(false);
    expect(readLargeText(fakeStorage())).toBe(false);
  });

  it("treats a storage exception as off, both when reading and when writing", () => {
    expect(readLargeText(throwingStorage)).toBe(false);
    expect(() => writeLargeText(throwingStorage, true)).not.toThrow();
  });

  it("treats a missing storage as off and ignores writes to it", () => {
    expect(readLargeText(undefined)).toBe(false);
    expect(() => writeLargeText(undefined, true)).not.toThrow();
  });

  it("round-trips the setting through storage", () => {
    const storage = fakeStorage();
    writeLargeText(storage, true);
    expect(readLargeText(storage)).toBe(true);
    writeLargeText(storage, false);
    expect(readLargeText(storage)).toBe(false);
  });
});

describe("applyTextSize", () => {
  it("sets data-text to large when on and default when off", () => {
    const attributes = new Map<string, string>();
    const root = { setAttribute: (name: string, value: string) => attributes.set(name, value) };
    applyTextSize(root, true);
    expect(attributes.get("data-text")).toBe("large");
    applyTextSize(root, false);
    expect(attributes.get("data-text")).toBe("default");
  });
});
