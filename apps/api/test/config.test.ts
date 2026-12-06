import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("defaults to demo mode, port 8787, the local web origin and the JSON case store when unset", () => {
    expect(loadConfig({})).toEqual({
      demoMode: true,
      apiPort: 8787,
      sarvamKeyPresent: false,
      webOrigin: "http://127.0.0.1:5173",
      caseStore: "json",
      dataDir: expect.stringMatching(/\.data[\\/]$/),
      sqlitePath: "./data/sancho.db",
      providerMode: "demo",
      whisperKeyPresent: false,
      wisprflowKeyPresent: false,
      geminiKeyPresent: false,
      geminiModel: "gemini-2.5-flash",
      authJwtSecretPresent: false,
      authJwtIssuer: "sancho",
      databaseUrlPresent: false,
      cmekEnabled: false,
      dirghaCrewUrl: undefined,
      dirghaCrewUrlPresent: false,
    });
  });

  it("treats an empty DEMO_MODE as demo mode", () => {
    expect(loadConfig({ DEMO_MODE: "" }).demoMode).toBe(true);
  });

  it("turns demo mode off only for the value false, ignoring case and spaces", () => {
    expect(loadConfig({ DEMO_MODE: " FALSE ", AUTH_JWT_SECRET: "synthetic-jwt-secret" }).demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: "0" }).demoMode).toBe(true);
  });

  it("accepts a valid API_PORT", () => {
    expect(loadConfig({ API_PORT: "9000" }).apiPort).toBe(9000);
  });

  it.each(["", "0", "65536", "-1", "08787", "8787.5", "abc", " 8787"])(
    "rejects API_PORT %j with a ConfigError that names the variable",
    (value) => {
      expect(() => loadConfig({ API_PORT: value })).toThrow(ConfigError);
      expect(() => loadConfig({ API_PORT: value })).toThrow(/API_PORT/);
    },
  );

  it("reports a key as present only when it is not blank", () => {
    expect(loadConfig({ SARVAM_API_KEY: "" }).sarvamKeyPresent).toBe(false);
    expect(loadConfig({ SARVAM_API_KEY: "   " }).sarvamKeyPresent).toBe(false);
    expect(loadConfig({ SARVAM_API_KEY: ["synthetic", "test", "value"].join("-") }).sarvamKeyPresent).toBe(true);
  });

  it("never exposes the key value in the returned config", () => {
    const key = "synthetic-key-value-0123456789";
    const config = loadConfig({ SARVAM_API_KEY: key });

    expect(JSON.stringify(config)).not.toContain(key);
  });

  it("accepts a bare WEB_ORIGIN and rejects one with a path or a trailing slash", () => {
    expect(loadConfig({ WEB_ORIGIN: "http://localhost:4173" }).webOrigin).toBe("http://localhost:4173");
    expect(() => loadConfig({ WEB_ORIGIN: "http://localhost:4173/" })).toThrow(/WEB_ORIGIN/);
    expect(() => loadConfig({ WEB_ORIGIN: "not a url" })).toThrow(ConfigError);
  });

  it("accepts json, file, memory and sqlite case stores", () => {
    expect(loadConfig({ CASE_STORE: "json" }).caseStore).toBe("json");
    expect(loadConfig({ CASE_STORE: "file" }).caseStore).toBe("file");
    expect(loadConfig({ CASE_STORE: "memory" }).caseStore).toBe("memory");
    expect(loadConfig({ CASE_STORE: "sqlite", SQLITE_PATH: "./data/custom.db" })).toMatchObject({
      caseStore: "sqlite",
      sqlitePath: "./data/custom.db",
    });
    expect(() => loadConfig({ SQLITE_PATH: "  " })).toThrow(/SQLITE_PATH/);
  });

  it("fails closed when CASE_STORE=postgres has no DATABASE_URL", () => {
    expect(() => loadConfig({ CASE_STORE: "postgres" })).toThrow(ConfigError);
    expect(() => loadConfig({ CASE_STORE: "postgres" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ CASE_STORE: "postgres", DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ CASE_STORE: "postgres", DATABASE_URL: "   " })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ CASE_STORE: "postgres", DATABASE_URL: "  ", SANCHO_DATABASE_URL: "\t" })).toThrow(
      /DATABASE_URL/,
    );
  });

  it("accepts CASE_STORE=postgres with a valid DATABASE_URL without exposing it", () => {
    const password = ["synthetic", "pg", "password"].join("-");
    const url = `postgres://synthetic-user:${password}@db.example.test:5432/sancho`;
    const config = loadConfig({ CASE_STORE: "postgres", DATABASE_URL: url });
    expect(config.caseStore).toBe("postgres");
    expect(config.databaseUrlPresent).toBe(true);
    expect(JSON.stringify(config)).not.toContain(password);
    expect(JSON.stringify(config)).not.toContain(url);

    const viaAlias = loadConfig({ CASE_STORE: "postgres", SANCHO_DATABASE_URL: "postgresql://db.example.test/sancho" });
    expect(viaAlias.caseStore).toBe("postgres");
    expect(viaAlias.databaseUrlPresent).toBe(true);
  });

  it("rejects malformed DATABASE_URL values when CASE_STORE=postgres, naming only the variable", () => {
    for (const value of ["not-a-url", "https://db.example.test/sancho", "postgres://db.example.test", "postgres:///sancho"]) {
      expect(() => loadConfig({ CASE_STORE: "postgres", DATABASE_URL: value })).toThrow(/DATABASE_URL/);
    }
    expect(loadConfig({ DATABASE_URL: "postgres://db.example.test/sancho" }).databaseUrlPresent).toBe(true);
  });

  it("parses SANCHO_CMEK_ENABLED strictly", () => {
    expect(loadConfig({}).cmekEnabled).toBe(false);
    expect(loadConfig({ SANCHO_CMEK_ENABLED: "false" }).cmekEnabled).toBe(false);
    expect(loadConfig({ SANCHO_CMEK_ENABLED: " TRUE " }).cmekEnabled).toBe(true);
    expect(() => loadConfig({ SANCHO_CMEK_ENABLED: "yes" })).toThrow(/SANCHO_CMEK_ENABLED/);
    expect(() => loadConfig({ SANCHO_CMEK_ENABLED: "1" })).toThrow(/SANCHO_CMEK_ENABLED/);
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
    expect(loadConfig({ PROVIDER_MODE: "sarvam" }).providerMode).toBe("sarvam");
    expect(() => loadConfig({ PROVIDER_MODE: "other" })).toThrow(/PROVIDER_MODE/);
    expect(
      loadConfig({ PROVIDER_MODE: "wisprflow", WISPRFLOW_API_KEY: "synthetic-wispr-key" }),
    ).toMatchObject({ providerMode: "wisprflow", wisprflowKeyPresent: true });
    expect(() => loadConfig({ WISPRFLOW_API_URL: "file:///tmp/audio" })).toThrow(/WISPRFLOW_API_URL/);
    expect(() => loadConfig({ WHISPER_API_URL: "file:///tmp/audio" })).toThrow(/WHISPER_API_URL/);
    expect(() => loadConfig({ WHISPER_API_URL: "https://user:pass@example.test/asr" })).toThrow(/WHISPER_API_URL/);
    expect(() => loadConfig({ WHISPER_API_URL: "https://example.test/asr?key=synthetic" })).toThrow(/WHISPER_API_URL/);
  });

  it("accepts PROVIDER_MODE=gemini, reports the key only as present, and defaults the model", () => {
    const geminiKey = "synthetic-gemini-key-0123456789";
    const config = loadConfig({
      DEMO_MODE: "false",
      AUTH_JWT_SECRET: "synthetic-jwt-secret-0123456789abcdef",
      PROVIDER_MODE: "gemini",
      GEMINI_API_KEY: geminiKey,
    });
    expect(config.providerMode).toBe("gemini");
    expect(config.geminiKeyPresent).toBe(true);
    expect(config.geminiModel).toBe("gemini-2.5-flash");
    expect(JSON.stringify(config)).not.toContain(geminiKey);
    expect(loadConfig({ PROVIDER_MODE: "gemini", GEMINI_API_KEY: "   " }).geminiKeyPresent).toBe(false);
    expect(loadConfig({ PROVIDER_MODE: "gemini", GEMINI_MODEL: "  " }).geminiModel).toBe("gemini-2.5-flash");
    expect(loadConfig({ PROVIDER_MODE: "gemini", GEMINI_MODEL: "gemini-2.5-pro" }).geminiModel).toBe(
      "gemini-2.5-pro",
    );
  });

  it("accepts an optional DIRGHA_CREW_URL and rejects credentials, query, fragment or non-HTTP values", () => {
    expect(loadConfig({ DIRGHA_CREW_URL: "http://127.0.0.1:8100" })).toMatchObject({
      dirghaCrewUrl: "http://127.0.0.1:8100",
      dirghaCrewUrlPresent: true,
    });
    expect(loadConfig({ DIRGHA_CREW_URL: "  https://crew.example.test  " }).dirghaCrewUrl).toBe(
      "https://crew.example.test",
    );
    expect(loadConfig({ DIRGHA_CREW_URL: "   " })).toMatchObject({
      dirghaCrewUrl: undefined,
      dirghaCrewUrlPresent: false,
    });
    for (const value of [
      "file:///tmp/crew",
      "https://user:pass@crew.example.test/run",
      "http://crew.example.test/run?key=synthetic",
      "http://crew.example.test/run#fragment",
      "not a url",
    ]) {
      expect(() => loadConfig({ DIRGHA_CREW_URL: value })).toThrow(/DIRGHA_CREW_URL/);
    }
  });

  it("requires a JWT secret outside demo mode and never returns its value", () => {
    expect(() => loadConfig({ DEMO_MODE: "false" })).toThrow(/AUTH_JWT_SECRET/);
    expect(() => loadConfig({ DEMO_MODE: "false", AUTH_JWT_SECRET: "  " })).toThrow(/AUTH_JWT_SECRET/);
    const secret = "synthetic-jwt-secret-0123456789abcdef";
    const config = loadConfig({ DEMO_MODE: "false", AUTH_JWT_SECRET: secret, AUTH_JWT_ISSUER: "synthetic-issuer" });
    expect(config.authJwtSecretPresent).toBe(true);
    expect(config.authJwtIssuer).toBe("synthetic-issuer");
    expect(JSON.stringify(config)).not.toContain(secret);
    expect(() => loadConfig({ AUTH_JWT_ISSUER: " " })).toThrow(/AUTH_JWT_ISSUER/);
  });
});
