import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertStoreIntegrity, freeBytes, runClinicPreflight } from "../src/clinic/preflight.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const here = dirname(fileURLToPath(import.meta.url));
const childScript = join(here, "helpers", "power-cut-child.mjs");

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), "sancho-durability-"));
}

describe("clinic device reality", () => {
  it("refuses to start below the stated free-space threshold and names both numbers", () => {
    const directory = temporaryDirectory();
    try {
      expect(() =>
        runClinicPreflight({ dir: directory, minFreeBytes: Number.MAX_SAFE_INTEGER }),
      ).toThrow(/clinic_low_disk/);
      expect(() =>
        runClinicPreflight({ dir: directory, minFreeBytes: Number.MAX_SAFE_INTEGER }),
      ).toThrow(/at least 9007199254740991 required/);
      expect(freeBytes(directory)).toBeGreaterThan(0);
      expect(runClinicPreflight({ dir: directory, minFreeBytes: 0 })).toBeGreaterThan(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses a clinic box whose session secret is missing", () => {
    const directory = temporaryDirectory();
    try {
      expect(() => runClinicPreflight({ dir: directory, minFreeBytes: 0, jwtSecret: "  " })).toThrow(
        /clinic_auth_secret_missing/,
      );
      expect(() => runClinicPreflight({ dir: directory, minFreeBytes: 0, jwtSecret: "secret" })).not.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses a store whose integrity check is not ok", () => {
    expect(() =>
      assertStoreIntegrity({ integrityCheck: () => "*** in database main ***" }),
    ).toThrow(/clinic_store_corrupt/);
    expect(() => assertStoreIntegrity({ integrityCheck: () => "ok" })).not.toThrow();
  });

  it("survives a killed writer with an intact store (power-cut simulation)", async () => {
    const directory = temporaryDirectory();
    const database = join(directory, "sancho.db");
    const store = new SqliteCaseStore(database);
    const record = makeSyntheticCase();
    await store.upsert(record);
    expect(store.integrityCheck()).toBe("ok");
    store.close();

    const child = spawn(process.execPath, [childScript, database], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        let buffer = "";
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => {
          buffer += chunk;
          if (buffer.includes("ready")) resolve();
        });
        child.on("error", reject);
      });
      child.kill(process.platform === "win32" ? "SIGTERM" : "SIGKILL");
      await once(child, "exit");
    } finally {
      if (child.exitCode === null) child.kill();
    }

    const reopened = new SqliteCaseStore(database);
    try {
      expect(reopened.integrityCheck()).toBe("ok");
      const restored = await reopened.get(record.id);
      expect(restored?.id).toBe(record.id);

      const next = makeSyntheticCase();
      await reopened.upsert(next);
      expect(await reopened.get(next.id)).toBeDefined();
      expect(reopened.integrityCheck()).toBe("ok");
    } finally {
      reopened.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
