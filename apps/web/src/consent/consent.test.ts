import { describe, expect, it } from "vitest";
import { DEMO_CLOUD_PROVIDER, makeConsent, mintedCloudProvider } from "./consent";

describe("F-02 web consent minting provider label", () => {
  it("stamps DEMO_MODE only for cloud_processing in demo mode", () => {
    expect(mintedCloudProvider("cloud_processing", true)).toBe(DEMO_CLOUD_PROVIDER);
    expect(mintedCloudProvider("cloud_processing", false)).toBeUndefined();
    expect(mintedCloudProvider("microphone", true)).toBeUndefined();
    expect(mintedCloudProvider("camera", true)).toBeUndefined();
  });

  it("mints a live cloud consent with no provider for the server to stamp", () => {
    const record = makeConsent("cloud_processing", true, "en", mintedCloudProvider("cloud_processing", false));
    expect(record).not.toHaveProperty("cloudProvider");
    const demo = makeConsent("cloud_processing", true, "en", mintedCloudProvider("cloud_processing", true));
    expect(demo.cloudProvider).toBe("DEMO_MODE");
  });
});
