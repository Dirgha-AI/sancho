import { describe, expect, it } from "vitest";
import { createAvatarSettings } from "../settings";
import { EMERGENCY_SCREEN_ID, shouldMountAvatar } from "../guard";

function storage(value: string | null) {
  return { getItem: () => value, setItem: () => undefined };
}

describe("avatar host contracts", () => {
  it("defaults on and only disables for stored false", () => {
    expect(createAvatarSettings(storage(null)).read()).toBe(true);
    expect(createAvatarSettings(storage("true")).read()).toBe(true);
    expect(createAvatarSettings(storage("false")).read()).toBe(false);
    expect(createAvatarSettings(storage("garbage")).read()).toBe(true);
  });
  it("excludes the emergency screen", () => {
    expect(shouldMountAvatar({ enabled: true, screen: "home" })).toBe(true);
    expect(shouldMountAvatar({ enabled: true, screen: EMERGENCY_SCREEN_ID })).toBe(false);
    expect(shouldMountAvatar({ enabled: false, screen: "home" })).toBe(false);
  });
});
