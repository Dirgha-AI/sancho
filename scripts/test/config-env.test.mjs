import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkConfigEnv, parseComposeEnvs, parseEnvFileKeys } from "../check-config-env.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("check-config-env", () => {
  it("passes on the committed compose files and env examples", () => {
    expect(checkConfigEnv(repoRoot).problems).toEqual([]);
  });

  it("parses env-file keys ignoring comments and blanks", () => {
    expect([...parseEnvFileKeys("# DEMO_MODE=false\n\nAPI_PORT=4000\n#X=1\nHOST=0.0.0.0\n")].sort()).toEqual([
      "API_PORT",
      "HOST",
    ]);
  });

  it("parses compose service environments", () => {
    const services = parseComposeEnvs(
      "services:\n  sancho:\n    environment:\n      DEMO_MODE: \"true\"\n      API_PORT: \"4000\"\n  sancho-postgres:\n    environment:\n      POSTGRES_PASSWORD: \"${POSTGRES_PASSWORD:?set it}\"\n",
    );
    expect(services.get("sancho")?.get("DEMO_MODE")).toBe('"true"');
    expect(services.get("sancho-postgres")?.get("POSTGRES_PASSWORD")).toContain("${POSTGRES_PASSWORD:?");
  });
});
