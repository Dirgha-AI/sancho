import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("defaults to live mode, port 8787, the local web origin and the JSON case store when DEMO_MODE is unset", () => {
    expect(loadConfig({ AUTH_JWT_SECRET: "synthetic-jwt-secret" })).toEqual({
      demoMode: false,
      apiPort: 8787,
      sarvamKeyPresent: false,
      webOrigin: "http://127.0.0.1:5173",
      caseStore: "json",
      dataDir: expect.stringMatching(/\.data[\\/]$/),
      sqlitePath: "./data/sancho.db",
      providerMode: "sarvam",
      whisperKeyPresent: false,
      wisprflowKeyPresent: false,
      geminiKeyPresent: false,
      geminiModel: "gemini-2.5-flash",
      nebiusKeyPresent: false,
      nebiusModel: "meta-llama/Meta-Llama-3.1-70B-Instruct",
      authJwtSecretPresent: true,
      authJwtIssuer: "sancho",
      oidcEnabled: false,
      oidcIssuerUrl: undefined,
      oidcAudience: undefined,
      oidcRolesClaim: "roles",
      oidcOrgClaim: "organizationId",
      oidcJwksPresent: false,
      oidcClientId: undefined,
      oidcClientSecretPresent: false,
      oidcRedirectUri: undefined,
      oidcScopes: "openid profile email",
      sessionTtlSeconds: 3600,
      mfaRequired: false,
      smartClientsJsonPresent: false,
      smartLaunchContextsJsonPresent: false,
      smartStandalonePatientId: undefined,
      smartIssuerUrl: undefined,
      smartFhirBaseUrl: undefined,
      databaseUrlPresent: false,
      deletionStorePostgresRequested: false,
      deletionPostgresConnectionStringPresent: false,
      cmekEnabled: false,
      cmekKeyIdPresent: false,
      trustProxy: false,
      metricsEnabled: false,
      receiptPinnedPublicKeyPresent: false,
      abdmClientIdPresent: false,
      abdmClientSecretPresent: false,
      dirghaCrewUrl: undefined,
      dirghaCrewUrlPresent: false,
      cspMode: "enforce",
      cspIdpOrigin: undefined,
    });
    // Unset DEMO_MODE is live, so it requires a JWT secret (fail closed, never implicit demo).
    expect(() => loadConfig({})).toThrow(/AUTH_JWT_SECRET/);
  });

  it("enables demo mode only for explicit true, ignoring case and spaces", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: " TRUE " }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: " FALSE ", AUTH_JWT_SECRET: "synthetic-jwt-secret" }).demoMode).toBe(false);
  });

  it("treats an empty DEMO_MODE as unset (live mode)", () => {
    expect(loadConfig({ DEMO_MODE: "", AUTH_JWT_SECRET: "synthetic-jwt-secret" }).demoMode).toBe(false);
    expect(() => loadConfig({ DEMO_MODE: "  " })).toThrow(/AUTH_JWT_SECRET/);
  });

  it.each(["0", "1", "yes", "on", "demo", "truthy"])(
    "rejects invalid DEMO_MODE %j with a ConfigError that names the variable",
    (value) => {
      expect(() => loadConfig({ DEMO_MODE: value })).toThrow(ConfigError);
      expect(() => loadConfig({ DEMO_MODE: value })).toThrow(/DEMO_MODE/);
    },
  );

  it("accepts a valid API_PORT", () => {
    expect(loadConfig({ DEMO_MODE: "true", API_PORT: "9000" }).apiPort).toBe(9000);
  });

  it.each(["", "0", "65536", "-1", "08787", "8787.5", "abc", " 8787"])(
    "rejects API_PORT %j with a ConfigError that names the variable",
    (value) => {
      expect(() => loadConfig({ API_PORT: value })).toThrow(ConfigError);
      expect(() => loadConfig({ API_PORT: value })).toThrow(/API_PORT/);
    },
  );

  it("reports a key as present only when it is not blank", () => {
    expect(loadConfig({ DEMO_MODE: "true", SARVAM_API_KEY: "" }).sarvamKeyPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SARVAM_API_KEY: "   " }).sarvamKeyPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SARVAM_API_KEY: ["synthetic", "test", "value"].join("-") }).sarvamKeyPresent).toBe(true);
  });

  it("never exposes the key value in the returned config", () => {
    const key = "synthetic-key-value-0123456789";
    const config = loadConfig({ DEMO_MODE: "true", SARVAM_API_KEY: key });

    expect(JSON.stringify(config)).not.toContain(key);
  });

  it("accepts a bare WEB_ORIGIN and rejects one with a path or a trailing slash", () => {
    expect(loadConfig({ DEMO_MODE: "true", WEB_ORIGIN: "http://localhost:4173" }).webOrigin).toBe("http://localhost:4173");
    expect(() => loadConfig({ WEB_ORIGIN: "http://localhost:4173/" })).toThrow(/WEB_ORIGIN/);
    expect(() => loadConfig({ WEB_ORIGIN: "not a url" })).toThrow(ConfigError);
  });

  it("accepts json, file, memory and sqlite case stores", () => {
    expect(loadConfig({ DEMO_MODE: "true", CASE_STORE: "json" }).caseStore).toBe("json");
    expect(loadConfig({ DEMO_MODE: "true", CASE_STORE: "file" }).caseStore).toBe("file");
    expect(loadConfig({ DEMO_MODE: "true", CASE_STORE: "memory" }).caseStore).toBe("memory");
    expect(loadConfig({ DEMO_MODE: "true", CASE_STORE: "sqlite", SQLITE_PATH: "./data/custom.db" })).toMatchObject({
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
    const config = loadConfig({ DEMO_MODE: "true", CASE_STORE: "postgres", DATABASE_URL: url });
    expect(config.caseStore).toBe("postgres");
    expect(config.databaseUrlPresent).toBe(true);
    expect(JSON.stringify(config)).not.toContain(password);
    expect(JSON.stringify(config)).not.toContain(url);

    const viaAlias = loadConfig({ DEMO_MODE: "true", CASE_STORE: "postgres", SANCHO_DATABASE_URL: "postgresql://db.example.test/sancho" });
    expect(viaAlias.caseStore).toBe("postgres");
    expect(viaAlias.databaseUrlPresent).toBe(true);
  });

  it("rejects malformed DATABASE_URL values when CASE_STORE=postgres, naming only the variable", () => {
    for (const value of ["not-a-url", "https://db.example.test/sancho", "postgres://db.example.test", "postgres:///sancho"]) {
      expect(() => loadConfig({ CASE_STORE: "postgres", DATABASE_URL: value })).toThrow(/DATABASE_URL/);
    }
    expect(loadConfig({ DEMO_MODE: "true", DATABASE_URL: "postgres://db.example.test/sancho" }).databaseUrlPresent).toBe(true);
  });

  it("defaults the deletion register to the case-store-derived store when SANCHO_DELETION_STORE is unset", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).deletionStorePostgresRequested).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_DELETION_STORE: "  " }).deletionStorePostgresRequested).toBe(false);
    // A connection string alone (store not requested) is reported present but does not select Postgres.
    expect(
      loadConfig({
        DEMO_MODE: "true",
        SANCHO_DELETION_PG_CONNECTION_STRING: "postgres://db.example.test/sancho",
      }),
    ).toMatchObject({ deletionStorePostgresRequested: false, deletionPostgresConnectionStringPresent: true });
  });

  it("accepts SANCHO_DELETION_STORE=postgres with a valid connection string without exposing it", () => {
    const password = ["synthetic", "deletion", "password"].join("-");
    const url = `postgresql://synthetic-user:${password}@db.example.test:5432/sancho`;
    const config = loadConfig({
      DEMO_MODE: "true",
      SANCHO_DELETION_STORE: "postgres",
      SANCHO_DELETION_PG_CONNECTION_STRING: url,
    });
    expect(config.deletionStorePostgresRequested).toBe(true);
    expect(config.deletionPostgresConnectionStringPresent).toBe(true);
    expect(JSON.stringify(config)).not.toContain(password);
    expect(JSON.stringify(config)).not.toContain(url);
  });

  it("fails closed when SANCHO_DELETION_STORE=postgres has no (or a malformed) connection string", () => {
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_DELETION_STORE: "postgres" })).toThrow(
      /SANCHO_DELETION_PG_CONNECTION_STRING is required when SANCHO_DELETION_STORE=postgres/,
    );
    expect(() =>
      loadConfig({
        DEMO_MODE: "true",
        SANCHO_DELETION_STORE: "postgres",
        SANCHO_DELETION_PG_CONNECTION_STRING: "   ",
      }),
    ).toThrow(/SANCHO_DELETION_PG_CONNECTION_STRING/);
    for (const value of ["not-a-url", "https://db.example.test/sancho", "postgres://db.example.test", "postgres:///sancho"]) {
      expect(() =>
        loadConfig({
          DEMO_MODE: "true",
          SANCHO_DELETION_STORE: "postgres",
          SANCHO_DELETION_PG_CONNECTION_STRING: value,
        }),
      ).toThrow(/SANCHO_DELETION_PG_CONNECTION_STRING must be a postgres:\/\//);
    }
  });

  it("rejects unknown SANCHO_DELETION_STORE values naming only the variable", () => {
    for (const value of ["json", "memory", "sqlite", "Postgres"]) {
      expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_DELETION_STORE: value })).toThrow(
        /SANCHO_DELETION_STORE must be postgres/,
      );
    }
  });

  it("parses SANCHO_CMEK_ENABLED strictly", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).cmekEnabled).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CMEK_ENABLED: "false" }).cmekEnabled).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CMEK_ENABLED: " TRUE " }).cmekEnabled).toBe(true);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_CMEK_ENABLED: "yes" })).toThrow(/SANCHO_CMEK_ENABLED/);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_CMEK_ENABLED: "1" })).toThrow(/SANCHO_CMEK_ENABLED/);
  });

  it("records CMEK_KEY_ID presence only, never its value (X16)", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).cmekKeyIdPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", CMEK_KEY_ID: "  " }).cmekKeyIdPresent).toBe(false);
    expect(
      loadConfig({ DEMO_MODE: "true", SANCHO_CMEK_ENABLED: "true", CMEK_KEY_ID: "abc123" }).cmekKeyIdPresent,
    ).toBe(true);
  });

  it("parses TRUST_PROXY strictly, defaulting to false (W6)", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).trustProxy).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", TRUST_PROXY: "  " }).trustProxy).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", TRUST_PROXY: " TRUE " }).trustProxy).toBe(true);
    expect(() => loadConfig({ DEMO_MODE: "true", TRUST_PROXY: "yes" })).toThrow(/TRUST_PROXY/);
    expect(() => loadConfig({ DEMO_MODE: "true", TRUST_PROXY: "1" })).toThrow(/TRUST_PROXY/);
  });

  it("parses SANCHO_METRICS_ENABLED strictly, defaulting to false (X3)", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).metricsEnabled).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_METRICS_ENABLED: "false" }).metricsEnabled).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_METRICS_ENABLED: "  " }).metricsEnabled).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_METRICS_ENABLED: " TRUE " }).metricsEnabled).toBe(true);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_METRICS_ENABLED: "yes" })).toThrow(/SANCHO_METRICS_ENABLED/);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_METRICS_ENABLED: "1" })).toThrow(/SANCHO_METRICS_ENABLED/);
  });

  it("validates RECEIPT_PINNED_PUBLIC_KEY_PEM as an Ed25519 public key, presence only (X15)", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).receiptPinnedPublicKeyPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", RECEIPT_PINNED_PUBLIC_KEY_PEM: "  " }).receiptPinnedPublicKeyPresent).toBe(
      false,
    );
    const { publicKeyPem } = generateSigningKeyPair();
    expect(
      loadConfig({ DEMO_MODE: "true", RECEIPT_PINNED_PUBLIC_KEY_PEM: publicKeyPem }).receiptPinnedPublicKeyPresent,
    ).toBe(true);
    // The literal-\n env spelling validates too.
    expect(
      loadConfig({
        DEMO_MODE: "true",
        RECEIPT_PINNED_PUBLIC_KEY_PEM: publicKeyPem.replaceAll("\n", "\\n"),
      }).receiptPinnedPublicKeyPresent,
    ).toBe(true);
    expect(() =>
      loadConfig({ DEMO_MODE: "true", RECEIPT_PINNED_PUBLIC_KEY_PEM: "not-a-pem" }),
    ).toThrow(/RECEIPT_PINNED_PUBLIC_KEY_PEM/);
  });

  it("records ABDM credential presence only, never the values (R5)", () => {
    const clientSecret = "synthetic-abdm-secret-0123456789abcdef";
    const config = loadConfig({
      DEMO_MODE: "true",
      ABDM_CLIENT_ID: "synthetic-abdm-client-id",
      ABDM_CLIENT_SECRET: clientSecret,
    });
    expect(config.abdmClientIdPresent).toBe(true);
    expect(config.abdmClientSecretPresent).toBe(true);
    expect(JSON.stringify(config)).not.toContain(clientSecret);
    expect(JSON.stringify(config)).not.toContain("synthetic-abdm-client-id");
    expect(loadConfig({ DEMO_MODE: "true", ABDM_CLIENT_ID: "  " }).abdmClientIdPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true" }).abdmClientSecretPresent).toBe(false);
  });

  it("validates ABDM base URL overrides as secure endpoints (R5)", () => {
    expect(loadConfig({ DEMO_MODE: "true", ABDM_ABHA_URL: "https://abhasbx.example.test" }).abdmClientIdPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", ABDM_GATEWAY_URL: "http://127.0.0.1:4000" }).abdmClientIdPresent).toBe(false);
    expect(() => loadConfig({ DEMO_MODE: "true", ABDM_ABHA_URL: "http://abhasbx.example.test" })).toThrow(/ABDM_ABHA_URL/);
    expect(() => loadConfig({ DEMO_MODE: "true", ABDM_HPR_URL: "https://hpr.example.test/v4?x=1" })).toThrow(/ABDM_HPR_URL/);
    expect(() => loadConfig({ DEMO_MODE: "true", ABDM_GATEWAY_URL: "https://user:pass@gateway.example.test" })).toThrow(
      /ABDM_GATEWAY_URL/,
    );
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
    expect(loadConfig({ DEMO_MODE: "true", PROVIDER_MODE: "sarvam" }).providerMode).toBe("sarvam");
    expect(() => loadConfig({ PROVIDER_MODE: "other" })).toThrow(/PROVIDER_MODE/);
    expect(
      loadConfig({ DEMO_MODE: "true", PROVIDER_MODE: "wisprflow", WISPRFLOW_API_KEY: "synthetic-wispr-key" }),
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
    expect(loadConfig({ DEMO_MODE: "true", PROVIDER_MODE: "gemini", GEMINI_API_KEY: "   " }).geminiKeyPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", PROVIDER_MODE: "gemini", GEMINI_MODEL: "  " }).geminiModel).toBe("gemini-2.5-flash");
    expect(loadConfig({ DEMO_MODE: "true", PROVIDER_MODE: "gemini", GEMINI_MODEL: "gemini-2.5-pro" }).geminiModel).toBe(
      "gemini-2.5-pro",
    );
  });

  it("accepts an optional DIRGHA_CREW_URL and rejects credentials, query, fragment or non-HTTP values", () => {
    expect(loadConfig({ DEMO_MODE: "true", DIRGHA_CREW_URL: "http://127.0.0.1:8100" })).toMatchObject({
      dirghaCrewUrl: "http://127.0.0.1:8100",
      dirghaCrewUrlPresent: true,
    });
    expect(loadConfig({ DEMO_MODE: "true", DIRGHA_CREW_URL: "  https://crew.example.test  " }).dirghaCrewUrl).toBe(
      "https://crew.example.test",
    );
    expect(loadConfig({ DEMO_MODE: "true", DIRGHA_CREW_URL: "   " })).toMatchObject({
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
      expect(() => loadConfig({ DEMO_MODE: "true", DIRGHA_CREW_URL: value })).toThrow(/DIRGHA_CREW_URL/);
    }
  });

  it("defaults SANCHO_CSP_MODE by demo mode, accepts explicit values, and rejects others", () => {
    expect(loadConfig({ DEMO_MODE: "true" }).cspMode).toBe("report-only");
    expect(loadConfig({ DEMO_MODE: "false", AUTH_JWT_SECRET: "synthetic-jwt-secret" }).cspMode).toBe("enforce");
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CSP_MODE: "enforce" }).cspMode).toBe("enforce");
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CSP_MODE: " REPORT-ONLY " }).cspMode).toBe("report-only");
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_CSP_MODE: "block" })).toThrow(/SANCHO_CSP_MODE/);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_CSP_MODE: "enforce;" })).toThrow(ConfigError);
  });

  it("validates SANCHO_CSP_IDP_ORIGIN as a bare secure origin placeholder", () => {
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CSP_IDP_ORIGIN: "https://idp.example.test" }).cspIdpOrigin).toBe(
      "https://idp.example.test",
    );
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CSP_IDP_ORIGIN: "http://127.0.0.1:8080" }).cspIdpOrigin).toBe("http://127.0.0.1:8080");
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_CSP_IDP_ORIGIN: "  " }).cspIdpOrigin).toBeUndefined();
    for (const value of [
      "http://idp.example.test",
      "https://idp.example.test/realms/sancho",
      "https://idp.example.test/",
      "https://user:pass@idp.example.test",
      "idp.example.test",
    ]) {
      expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_CSP_IDP_ORIGIN: value })).toThrow(/SANCHO_CSP_IDP_ORIGIN/);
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
    expect(() => loadConfig({ AUTH_JWT_SECRET: secret, AUTH_JWT_ISSUER: " " })).toThrow(/AUTH_JWT_ISSUER/);
  });
});
