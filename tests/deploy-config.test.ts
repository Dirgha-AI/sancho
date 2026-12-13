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

  it("keeps demo mode explicit and off in production-shaped configs", () => {
    // The image is live by default; demo is opt-in only via compose.
    expect(rootDockerfile).toMatch(/^ENV\s+DEMO_MODE=false\s*$/m);
    expect(rootDockerfile).not.toMatch(/^ENV\s+DEMO_MODE=true\s*$/m);
    expect(composeManifest).toMatch(/DEMO_MODE:\s*"true"/);
  });
});
