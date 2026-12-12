import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const repoRoot = new URL("../", import.meta.url);

function readRepoFile(path: string): string {
  return readFileSync(new URL(path, repoRoot), "utf8");
}

function copyLines(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^COPY\s/i.test(line));
}

const rootDockerfile = readRepoFile("Dockerfile");
const crewDockerfile = readRepoFile("services/dirgha-crew/Dockerfile");
const composeManifest = readRepoFile("docker-compose.yml");
const cloudRunManifest = readRepoFile("deploy/cloudrun-sancho.yaml");

const sensitiveKeys = ["GEMINI_API_KEY", "AUTH_JWT_SECRET", "CLINICIAN_TRUSTED_KEYS"];

describe("deployment artifacts", () => {
  it("drops root privileges in both Dockerfiles", () => {
    for (const content of [rootDockerfile, crewDockerfile]) {
      expect(content).toMatch(/^USER\s+(?!root(?:\s|$))\S+/m);
      expect(content).not.toMatch(/^USER\s+root(?:\s|$)/m);
    }
    expect(rootDockerfile).toMatch(/^USER\s+sancho\s*$/m);
    expect(crewDockerfile).toMatch(/^USER\s+dirgha\s*$/m);
  });

  it("copies no .env or secret files in either Dockerfile", () => {
    for (const content of [rootDockerfile, crewDockerfile]) {
      const copies = copyLines(content);
      expect(copies.length).toBeGreaterThan(0);
      for (const line of copies) {
        expect(line).not.toMatch(/\.env\b/i);
        expect(line).not.toMatch(/secret|credential|\.pem\b|\.key\b/i);
      }
    }
  });

  it("builds the dirgha-crew sidecar on verified Python 3.12 as unprivileged dirgha on port 8100", () => {
    expect(crewDockerfile).toContain("FROM python:3.12-slim");
    expect(crewDockerfile).toMatch(/^WORKDIR\s+\/app\s*$/m);
    expect(crewDockerfile).toMatch(/PYTHONUNBUFFERED=1/);
    expect(crewDockerfile).toContain("COPY services/dirgha-crew/requirements.txt");
    expect(crewDockerfile).toMatch(/pip install.*-r\s+requirements\.txt/);
    expect(crewDockerfile).toContain("COPY services/dirgha-crew/dirgha_crew");
    expect(crewDockerfile).toMatch(/useradd[^\n]*\bdirgha\b/);
    expect(crewDockerfile).toMatch(/^EXPOSE\s+8100\s*$/m);
    expect(crewDockerfile).toContain('CMD ["python", "-m", "dirgha_crew.http_server"]');
  });

  it("uses the Knative v1 schema for the sancho-dirgha Cloud Run service on port 4000", () => {
    expect(cloudRunManifest).toMatch(/^apiVersion:\s*serving\.knative\.dev\/v1\s*$/m);
    expect(cloudRunManifest).toMatch(/^kind:\s*Service\s*$/m);
    expect(cloudRunManifest).toMatch(/^metadata:\s*\n\s+name:\s*sancho-dirgha\s*$/m);
    expect(cloudRunManifest).toMatch(/containerPort:\s*4000\b/);
  });

  it("keeps demo mode explicit and off in production-shaped configs", () => {
    // The image and the Cloud Run manifest are live by default; demo is opt-in only via compose.
    expect(rootDockerfile).toMatch(/^ENV\s+DEMO_MODE=false\s*$/m);
    expect(rootDockerfile).not.toMatch(/^ENV\s+DEMO_MODE=true\s*$/m);
    expect(cloudRunManifest).toMatch(/- name:\s*DEMO_MODE\s*\n\s+value:\s*"false"/);
    expect(composeManifest).toMatch(/DEMO_MODE:\s*"true"/);
  });

  it("sets non-secret env config, keeping telemetry free of PHI", () => {
    expect(cloudRunManifest).toMatch(/- name:\s*DEMO_MODE\s*\n\s+value:\s*"false"/);
    expect(cloudRunManifest).toMatch(/- name:\s*PROVIDER_MODE\s*\n\s+value:\s*gemini\s*$/m);
    expect(cloudRunManifest).toMatch(/- name:\s*GEMINI_MODEL\s*\n\s+value:\s*gemini-2\.5-flash\s*$/m);
    expect(cloudRunManifest).toMatch(/- name:\s*SANCHO_TELEMETRY_NO_PHI\s*\n\s+value:\s*"true"/);
  });

  it("probes /v1/health for readiness and liveness", () => {
    expect(cloudRunManifest).toMatch(/readinessProbe:\s*\n\s+httpGet:\s*\n\s+path:\s*\/v1\/health/);
    expect(cloudRunManifest).toMatch(/livenessProbe:\s*\n\s+httpGet:\s*\n\s+path:\s*\/v1\/health/);
  });

  it("binds sensitive keys exclusively via secretKeyRef, never literal values", () => {
    for (const key of sensitiveKeys) {
      expect(cloudRunManifest).toMatch(
        new RegExp(`- name:\\s*${key}\\s*\\n\\s+valueFrom:\\s*\\n\\s+secretKeyRef:\\s*\\n\\s+name:\\s*${key}`),
      );
      // A literal `value:` entry for a sensitive key would embed a credential.
      expect(cloudRunManifest).not.toMatch(new RegExp(`- name:\\s*${key}\\s*\\n\\s+value:`));
    }
    expect(cloudRunManifest.match(/secretKeyRef:/g)).toHaveLength(sensitiveKeys.length);
  });

  it("documents how dirgha-crew connects alongside the gateway", () => {
    expect(cloudRunManifest).toContain("dirgha-crew");
    expect(cloudRunManifest).toContain("8100");
    expect(cloudRunManifest).toContain("services/dirgha-crew/Dockerfile");
  });
});
