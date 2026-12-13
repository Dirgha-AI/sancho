import { describe, expect, it } from "vitest";
import { checkProviders, formatProviderChecks, parseEnvFileValues } from "../check-providers.mjs";

const SECRET_MARKER = "SYNTHETIC-SECRET-VALUE-DO-NOT-PRINT";

function byProvider(report, name) {
  return report.providers.find((row) => row.provider === name);
}

describe("check-providers: booleans only", () => {
  it("reports a set key CONFIGURED and a missing key UNCONFIGURED", () => {
    const report = checkProviders({ OPENROUTER_API_KEY: SECRET_MARKER });
    expect(byProvider(report, "openrouter-chat")).toMatchObject({ configured: true, status: "CONFIGURED" });
    expect(byProvider(report, "openrouter-asr")).toMatchObject({ configured: true, status: "CONFIGURED" });
    expect(byProvider(report, "gemini")).toMatchObject({ configured: false, status: "UNCONFIGURED" });
  });

  it("never echoes a value, in text or JSON output", () => {
    const env = { OPENROUTER_API_KEY: SECRET_MARKER, ELEVENLABS_API_KEY: SECRET_MARKER };
    const report = checkProviders(env);
    expect(formatProviderChecks(report)).not.toContain(SECRET_MARKER);
    expect(JSON.stringify(report)).not.toContain(SECRET_MARKER);
  });

  it("treats whitespace-only and blank values as unconfigured, as the factory does", () => {
    const report = checkProviders({ OPENROUTER_API_KEY: "   ", SARVAM_API_KEY: "" });
    expect(byProvider(report, "openrouter-chat").configured).toBe(false);
    expect(byProvider(report, "sarvam").configured).toBe(false);
  });

  it("requires both the Whisper key and URL (factory whisper branch)", () => {
    expect(byProvider(checkProviders({ WHISPER_API_KEY: SECRET_MARKER }), "whisper-asr").configured).toBe(false);
    expect(byProvider(checkProviders({ WHISPER_API_URL: "https://example.invalid/stt" }), "whisper-asr").configured).toBe(false);
    const both = byProvider(
      checkProviders({ WHISPER_API_KEY: SECRET_MARKER, WHISPER_API_URL: "https://example.invalid/stt" }),
      "whisper-asr",
    );
    expect(both).toMatchObject({ configured: true, status: "CONFIGURED" });
    expect(both.present).toEqual({ WHISPER_API_KEY: true, WHISPER_API_URL: true });
  });

  it("does not treat the Nebius provider-docs name as the server env name", () => {
    // The standalone server reads NEBIUS_API_TOKEN; NEBIUS_API_KEY configures nothing.
    expect(byProvider(checkProviders({ NEBIUS_API_KEY: SECRET_MARKER }), "nebius-chat").configured).toBe(false);
    expect(byProvider(checkProviders({ NEBIUS_API_TOKEN: SECRET_MARKER }), "nebius-chat").configured).toBe(true);
  });

  it("reports the effective provider mode without any secret", () => {
    expect(checkProviders({ DEMO_MODE: "true" })).toMatchObject({ demoMode: true, providerMode: "demo", providerModeValid: true });
    expect(checkProviders({ DEMO_MODE: "false" })).toMatchObject({ demoMode: false, providerMode: "sarvam", providerModeValid: true });
    expect(checkProviders({ PROVIDER_MODE: "whisper" })).toMatchObject({ providerMode: "whisper", providerModeValid: true });
    expect(checkProviders({ PROVIDER_MODE: "bogus" })).toMatchObject({ providerMode: "invalid", providerModeValid: false });
  });
});

describe("check-providers: env-file parsing (values never formatted)", () => {
  it("parses names and quoted values, ignoring comments and blanks", () => {
    const values = parseEnvFileValues(`# comment\n\nOPENROUTER_API_KEY="${SECRET_MARKER}"\nexport DEMO_MODE=true\nBAD LINE\n1BAD=x\n`);
    expect(values.get("OPENROUTER_API_KEY")).toBe(SECRET_MARKER);
    expect(values.get("DEMO_MODE")).toBe("true");
    expect(values.has("BAD")).toBe(false);
    expect(values.has("1BAD")).toBe(false);
  });

  it("feeds parsed values into booleans that still hide the value", () => {
    const env = Object.fromEntries(parseEnvFileValues(`ELEVENLABS_API_KEY=${SECRET_MARKER}\nWHISPER_API_KEY=   \n`));
    const report = checkProviders(env);
    expect(byProvider(report, "elevenlabs-tts").configured).toBe(true);
    expect(byProvider(report, "whisper-asr").configured).toBe(false);
    expect(formatProviderChecks(report)).not.toContain(SECRET_MARKER);
  });
});
