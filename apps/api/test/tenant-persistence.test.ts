import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";

function bearer(organizationId: string, subjectId?: string): string {
  return `Bearer ${signJwtForTests({ secret: SECRET, organizationId, subjectId })}`;
}

describe("durable SQLite tenant ownership", () => {
  it("retains ownership and enforces it after closing and reopening the database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sancho-tenant-"));
    const path = join(directory, "cases.db");
    const record = makeSyntheticCase();
    const first = new SqliteCaseStore(path);
    try {
      const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store: first });
      const created = await app.request("/v1/cases", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: bearer("org-a") },
        body: JSON.stringify(record),
      });
      expect(created.status).toBe(201);
    } finally {
      first.close();
    }

    const second = new SqliteCaseStore(path);
    try {
      const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store: second });
      const allowed = await app.request(`/v1/cases/${record.id}`, {
        headers: { authorization: bearer("org-a") },
      });
      expect(allowed.status).toBe(200);

      const denied = await app.request(`/v1/cases/${record.id}`, {
        headers: { authorization: bearer("org-b") },
      });
      expect(denied.status).toBe(403);
      const list = await app.request("/v1/cases", { headers: { authorization: bearer("org-b") } });
      expect(await list.json()).toEqual({ items: [] });

      // The creating-subject binding also survives the reopen: another patient in the same
      // tenant gets the generic 404 and an empty list.
      const otherSubject = await app.request(`/v1/cases/${record.id}`, {
        headers: { authorization: bearer("org-a", "synthetic-other-subject") },
      });
      expect(otherSubject.status).toBe(404);
      const otherList = await app.request("/v1/cases", {
        headers: { authorization: bearer("org-a", "synthetic-other-subject") },
      });
      expect(await otherList.json()).toEqual({ items: [] });
    } finally {
      second.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
