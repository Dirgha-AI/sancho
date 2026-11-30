import { createConsentId } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";

/** E08 regression: a missing stored cloud consent must prevent any provider call. */
describe("E08 provider consent boundary", () => {
  it("returns consent_required before the live provider fetch", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const secret = "synthetic-jwt-secret-0123456789abcdef";
    const app = createApp(
      { demoMode: false, jwtSecret: secret },
      { sarvamKey: "synthetic-test-value", fetch: fetchSpy },
    );
    const response = await app.request("/v1/tts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${signJwtForTests({ secret })}`,
      },
      body: JSON.stringify({
        consentId: createConsentId(),
        languageTag: "hi",
        text: "Synthetic reminder text.",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: "consent_required", message: "Cloud processing consent is required before this request." },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
