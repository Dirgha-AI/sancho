import fc from "fast-check";
import { describe, it } from "vitest";
import { LARGE_TEXT_KEY, applyTextSize, readLargeText } from "./prefs";

// Property 6: readLargeText is true only when the stored value is exactly "true", and a storage exception is
// false. applyTextSize sets data-text to "large" only when the setting is on. Validates Requirement 1.2.
// Property 4 (document attributes) is tested in resolve.property.test.ts.
describe("Property 6: large-text reading and sizing", () => {
  it("reads on only for the exact string true, for any stored value", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const storage = { getItem: (key: string) => (key === LARGE_TEXT_KEY ? value : null) };
        return readLargeText(storage) === (value === "true");
      }),
    );
  });

  it("treats any storage exception as off", () => {
    fc.assert(
      fc.property(fc.string(), (message) => {
        const storage = {
          getItem: () => {
            throw new Error(message);
          },
        };
        return readLargeText(storage) === false;
      }),
    );
  });

  it("sets data-text to large only when the setting is on", () => {
    fc.assert(
      fc.property(fc.boolean(), (on) => {
        const attributes = new Map<string, string>();
        applyTextSize({ setAttribute: (name, value) => attributes.set(name, value) }, on);
        return attributes.get("data-text") === (on ? "large" : "default");
      }),
    );
  });
});
