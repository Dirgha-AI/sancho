import { describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const DEMO = { DEMO_MODE: "true" } as const;
const SECRET = "synthetic-jwt-secret-0123456789abcdef";

describe("loadConfig", () => {
  it("defaults to live mode when DEMO_MODE is unset and requires AUTH_JWT_SECRET", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/AUTH_JWT_SECRET/);
    const config = loadConfig({ AUTH_JWT_SECRET: SECRET });
    expect(config.demoMode).toBe(false);
    expect(config.clinicEnabled).toBe(false);
    expect(config.apiPort).toBe(8787);
    expect(config.webOrigin).toBe("http://127.0.0.1:5173");
    expect(config.caseStore).toBe("json");
    expect(config.sqlitePath).toBe("./data/sancho.db");
    expect(config.providerMode).toBe("sarvam");
    expect(config.authJwtIssuer).toBe("sancho");
  });

  it("explicit DEMO_MODE=true gives demo defaults (port 8787, local origin, JSON store)", () => {
    expect(loadConfig({ DEMO_MODE: "true" })).toEqual({
      demoMode: true,
      clinicEnabled: false,
      apiPort: 8787,
      sarvamKeyPresent: false,
      webOrigin: "http://127.0.0.1:5173",
      caseStore: "json",
      dataDir: expect.stringMatching(/\.data[\\/]$/),
      sqlitePath: "./data/sancho.db",
      providerMode: "demo",
      whisperKeyPresent: false,
      authJwtSecretPresent: false,
      authJwtIssuer: "sancho",
    });
  });

  it("treats an empty DEMO_MODE as live mode, not demo", () => {
    expect(() => loadConfig({ DEMO_MODE: "" })).toThrow(/AUTH_JWT_SECRET/);
    expect(loadConfig({ DEMO_MODE: "", AUTH_JWT_SECRET: SECRET }).demoMode).toBe(false);
  });

  it("enables demo mode only for the exact value true, ignoring case and spaces", () => {
    expect(loadConfig({ DEMO_MODE: " TRUE " }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: "True" }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: " FALSE ", AUTH_JWT_SECRET: SECRET }).demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: "0", AUTH_JWT_SECRET: SECRET }).demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: "yes", AUTH_JWT_SECRET: SECRET }).demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: "truex", AUTH_JWT_SECRET: SECRET }).demoMode).toBe(false);
  });

  it("prints a loud warning at load when demo mode is active, and not in live mode", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      loadConfig({ DEMO_MODE: "true" });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/WARNING:.*DEMO_MODE is active/));
      warn.mockClear();
      loadConfig({ DEMO_MODE: "false", AUTH_JWT_SECRET: SECRET });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("rejects DEMO_MODE=true with clinic enabled, and forces live for clinic configs", () => {
    expect(() => loadConfig({ DEMO_MODE: "true", CLINIC_ENABLED: "true", AUTH_JWT_SECRET: SECRET })).toThrow(ConfigError);
    expect(() => loadConfig({ DEMO_MODE: "true", CLINIC_ENABLED: "true", AUTH_JWT_SECRET: SECRET })).toThrow(/CLINIC_ENABLED/);
    expect(() => loadConfig({ DEMO_MODE: " TRUE ", CLINIC_ENABLED: " TRUE " })).toThrow(/DEMO_MODE=true is not allowed/);
    const clinic = loadConfig({ CLINIC_ENABLED: "true", AUTH_JWT_SECRET: SECRET });
    expect(clinic.clinicEnabled).toBe(true);
    expect(clinic.demoMode).toBe(false);
    const clinicLive = loadConfig({ CLINIC_ENABLED: "true", DEMO_MODE: "false", AUTH_JWT_SECRET: SECRET });
    expect(clinicLive.demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", CLINIC_ENABLED: "false" }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: "true" }).clinicEnabled).toBe(false);
  });

  it("accepts a valid API_PORT", () => {
    expect(loadConfig({ ...DEMO, API_PORT: "9000" }).apiPort).toBe(9000);
  });

  it.each(["", "0", "65536", "-1", "08787", "8787.5", "abc", " 8787"])(
    "rejects API_PORT %j with a ConfigError that names the variable",
    (value) => {
      expect(() => loadConfig({ ...DEMO, API_PORT: value })).toThrow(ConfigError);
      expect(() => loadConfig({ ...DEMO, API_PORT: value })).toThrow(/API_PORT/);
    },
  );

  it("reports a key as present only when it is not blank", () => {
    expect(loadConfig({ ...DEMO, SARVAM_API_KEY: "" }).sarvamKeyPresent).toBe(false);
    expect(loadConfig({ ...DEMO, SARVAM_API_KEY: "   " }).sarvamKeyPresent).toBe(false);
    expect(loadConfig({ ...DEMO, SARVAM_API_KEY: ["synthetic", "test", "value"].join("-") }).sarvamKeyPresent).toBe(true);
  });

  it("never exposes the key value in the returned config", () => {
    const key = "synthetic-key-value-0123456789";
    const config = loadConfig({ ...DEMO, SARVAM_API_KEY: key });

    expect(JSON.stringify(config)).not.toContain(key);
  });

  it("accepts a bare WEB_ORIGIN and rejects one with a path or a trailing slash", () => {
    expect(loadConfig({ ...DEMO, WEB_ORIGIN: "http://localhost:4173" }).webOrigin).toBe("http://localhost:4173");
    expect(() => loadConfig({ ...DEMO, WEB_ORIGIN: "http://localhost:4173/" })).toThrow(/WEB_ORIGIN/);
    expect(() => loadConfig({ ...DEMO, WEB_ORIGIN: "not a url" })).toThrow(ConfigError);
  });

  it("accepts json, file, memory and sqlite case stores", () => {
    expect(loadConfig({ ...DEMO, CASE_STORE: "json" }).caseStore).toBe("json");
    expect(loadConfig({ ...DEMO, CASE_STORE: "file" }).caseStore).toBe("file");
    expect(loadConfig({ ...DEMO, CASE_STORE: "memory" }).caseStore).toBe("memory");
    expect(loadConfig({ ...DEMO, CASE_STORE: "sqlite", SQLITE_PATH: "./data/custom.db" })).toMatchObject({
      caseStore: "sqlite",
      sqlitePath: "./data/custom.db",
    });
    expect(() => loadConfig({ ...DEMO, CASE_STORE: "postgres" })).toThrow(/CASE_STORE/);
    expect(() => loadConfig({ ...DEMO, SQLITE_PATH: "  " })).toThrow(/SQLITE_PATH/);
  });

  it("selects and validates provider modes without exposing provider keys", () => {
    const whisperKey = "synthetic-whisper-key-0123456789";
    const config = loadConfig({
      DEMO_MODE: "false",
      AUTH_JWT_SECRET: "synthetic-jwt-secret-0123456789abcdef",
      PROVIDER_MODE: "whisper",
      WHISPER_API_KEY: whisperKey,
      WHISPER_API_URL: "https://asr.example.test/v1/audio/transcriptions",
    });
    expect(config.providerMode).toBe("whisper");
    expect(config.whisperKeyPresent).toBe(true);
    expect(JSON.stringify(config)).not.toContain(whisperKey);
    expect(loadConfig({ ...DEMO, PROVIDER_MODE: "sarvam" }).providerMode).toBe("sarvam");
    expect(() => loadConfig({ ...DEMO, PROVIDER_MODE: "other" })).toThrow(/PROVIDER_MODE/);
    expect(() => loadConfig({ ...DEMO, WHISPER_API_URL: "file:///tmp/audio" })).toThrow(/WHISPER_API_URL/);
    expect(() => loadConfig({ ...DEMO, WHISPER_API_URL: "https://user:pass@example.test/asr" })).toThrow(/WHISPER_API_URL/);
    expect(() => loadConfig({ ...DEMO, WHISPER_API_URL: "https://example.test/asr?key=synthetic" })).toThrow(/WHISPER_API_URL/);
  });

  it("requires a JWT secret outside demo mode and never returns its value", () => {
    expect(() => loadConfig({ DEMO_MODE: "false" })).toThrow(/AUTH_JWT_SECRET/);
    expect(() => loadConfig({ DEMO_MODE: "false", AUTH_JWT_SECRET: "  " })).toThrow(/AUTH_JWT_SECRET/);
    expect(() => loadConfig({})).toThrow(/AUTH_JWT_SECRET/);
    const secret = "synthetic-jwt-secret-0123456789abcdef";
    const config = loadConfig({ DEMO_MODE: "false", AUTH_JWT_SECRET: secret, AUTH_JWT_ISSUER: "synthetic-issuer" });
    expect(config.authJwtSecretPresent).toBe(true);
    expect(config.authJwtIssuer).toBe("synthetic-issuer");
    expect(JSON.stringify(config)).not.toContain(secret);
    expect(() => loadConfig({ ...DEMO, AUTH_JWT_ISSUER: " " })).toThrow(/AUTH_JWT_ISSUER/);
  });
});
