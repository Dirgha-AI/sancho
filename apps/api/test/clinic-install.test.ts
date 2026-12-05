import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const script = join(root, "scripts", "clinic-box.sh");
const cli = join(root, "apps", "api", "dist", "clinic", "cli.js");

function ensureApiBuild(): void {
  if (existsSync(cli)) return;
  execFileSync("npm", ["run", "build", "-w", "apps/api"], {
    cwd: root,
    stdio: "pipe",
    shell: true,
    timeout: 180_000,
  });
}

describe.skipIf(process.platform === "win32")("clinic box install", () => {
  it("prepares a box with a store, a clinician key, an env file and a scannable address", () => {
    ensureApiBuild();
    const box = mkdtempSync(join(tmpdir(), "sancho-clinic-install-"));
    try {
      const output = execFileSync(
        "bash",
        [
          script,
          "install",
          "--no-start",
          "--skip-build",
          "--dir",
          box,
          "--admin-id",
          "dr-test",
          "--admin-name",
          "Dr Test",
          "--admin-password",
          "synthetic-test-password",
        ],
        { cwd: root, encoding: "utf8", timeout: 60_000 },
      );

      for (const directory of ["data", "accounts", "receipts", "backups"]) {
        expect(existsSync(join(box, directory)), directory).toBe(true);
        expect(statSync(join(box, directory)).mode & 0o777).toBe(0o700);
      }

      const env = readFileSync(join(box, ".env"), "utf8");
      expect(env).toContain("CLINIC_BOX=1");
      expect(env).toContain("AIR_GAPPED=1");
      expect(env).toContain("CASE_STORE=sqlite");
      expect(statSync(join(box, ".env")).mode & 0o777).toBe(0o600);

      const accounts = JSON.parse(readFileSync(join(box, "accounts", "accounts.json"), "utf8")) as {
        clinicians: Array<{ id: string }>;
      };
      expect(accounts.clinicians.map((clinician) => clinician.id)).toEqual(["dr-test"]);
      expect(statSync(join(box, "accounts", "dr-test.key")).mode & 0o777).toBe(0o600);

      expect(output).toContain("clinician device");
      expect(output).toContain("Scan this");
      expect(/[\u2580\u2584\u2588]/.test(output)).toBe(true);

      const doctor = execFileSync("node", [cli, "doctor", "--dir", box], {
        cwd: root,
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(doctor).toContain("database integrity: no store yet");
      expect(doctor).toContain("clinicians: 1");
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  }, 180_000);
});
