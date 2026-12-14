import { describe, expect, it } from "vitest";
import {
  PgDriverMissingError,
  createPgPool,
  isPgConnectionString,
  loadPgModule,
  type PgModuleShape,
  type PgPoolLike,
} from "../src/store/pg-pool-factory.js";

// No live database: the driver module is injected, and the missing-driver
// branch is proven through the injectable importer. The real `pg` module
// (installed in apps/api) is only shape-checked, never connected to.

const VALID_URL = "postgresql://synthetic-user:synthetic-pass@db.example.test:5432/sancho_test";

function moduleNotFound(): Error {
  const error = new Error("Cannot find package 'pg'") as Error & { code?: string };
  error.code = "ERR_MODULE_NOT_FOUND";
  return error;
}

describe("loadPgModule", () => {
  it("maps a missing driver to the typed PgDriverMissingError naming the install step", async () => {
    const error = await loadPgModule(async () => {
      throw moduleNotFound();
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PgDriverMissingError);
    expect(error).toMatchObject({ code: "pg_driver_missing" });
    expect((error as Error).message).toContain("pg driver not installed");
    expect((error as Error).message).toContain("npm install pg@8.23.1 -w @sancho/api");
  });

  it("propagates non-not-found loader errors unchanged", async () => {
    const boom = new Error("loader boom");
    await expect(
      loadPgModule(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it("rejects a loaded module without a Pool constructor", async () => {
    await expect(loadPgModule(async () => ({ notAConstructor: 1 }))).rejects.toThrow(
      "does not export a Pool constructor",
    );
  });

  it("loads the installed pg driver and exposes its Pool constructor", async () => {
    const loaded = await loadPgModule();
    expect(typeof loaded.Pool).toBe("function");
  });
});

describe("isPgConnectionString", () => {
  it("accepts postgres URLs with host and database, rejects everything else", () => {
    expect(isPgConnectionString(VALID_URL)).toBe(true);
    expect(isPgConnectionString("postgres://db.example.test/sancho")).toBe(true);
    expect(isPgConnectionString("not-a-url")).toBe(false);
    expect(isPgConnectionString("https://db.example.test/sancho")).toBe(false);
    expect(isPgConnectionString("postgres://db.example.test")).toBe(false);
    expect(isPgConnectionString("postgres:///sancho")).toBe(false);
    expect(isPgConnectionString("")).toBe(false);
  });
});

describe("createPgPool", () => {
  it("refuses a malformed connection string without echoing it", async () => {
    const secret = "SUPER-SECRET-VALUE";
    const malformed = `postgres://user:${secret}@db.example.test`; // no database segment
    const error = await createPgPool(malformed).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("postgres://");
    expect((error as Error).message).not.toContain(secret);
  });

  it("adapts an injected driver module to the pool seam (connect/query/end, param copying)", async () => {
    const seen: { constructorString?: string; connectCalls: number; queries: string[]; ended: boolean } = {
      connectCalls: 0,
      queries: [],
      ended: false,
    };
    class FakeClient {
      async query(text: string, _params?: readonly unknown[]) {
        seen.queries.push(text);
        return { rows: [{ n: 1 }], rowCount: 1 };
      }
      release(): void {}
    }
    class FakePool implements PgPoolLike {
      constructor(config: { readonly connectionString: string }) {
        seen.constructorString = config.connectionString;
      }
      async connect() {
        seen.connectCalls += 1;
        return new FakeClient();
      }
      async query(text: string, _params?: readonly unknown[]) {
        seen.queries.push(text);
        return { rows: [], rowCount: null }; // driver may report null; the seam must not leak it
      }
      async end() {
        seen.ended = true;
      }
    }
    const fakeModule: PgModuleShape = { Pool: FakePool };

    const pool = await createPgPool(`  ${VALID_URL}  `, fakeModule);
    expect(seen.constructorString).toBe(VALID_URL); // trimmed before use

    const client = await pool.connect();
    expect(seen.connectCalls).toBe(1);
    const clientResult = await client.query("SELECT $1 AS n", [1]);
    expect(clientResult).toEqual({ rows: [{ n: 1 }], rowCount: 1 });
    client.release();

    const poolResult = await pool.query("SELECT 1");
    expect(poolResult.rowCount).toBe(0);

    await pool.end();
    expect(seen.ended).toBe(true);
    expect(seen.queries).toEqual(["SELECT $1 AS n", "SELECT 1"]);
  });

  it("adapts multi-statement array results (schema-apply path) to the last result", async () => {
    // node-postgres returns an array of per-statement results for a
    // multi-statement simple query; the seam must surface the last one.
    const multi = [
      { rows: [{ n: 1 }], rowCount: 1 },
      { rows: [], rowCount: null },
    ];
    class FakeClient {
      async query() {
        return multi as unknown as { rows: readonly unknown[]; rowCount: number };
      }
      release(): void {}
    }
    class FakePool {
      constructor(_config: { readonly connectionString: string }) {}
      async connect() {
        return new FakeClient();
      }
      async query() {
        return multi as unknown as { rows: readonly unknown[]; rowCount: number };
      }
      async end() {}
    }
    const pool = await createPgPool(VALID_URL, { Pool: FakePool as unknown as PgModuleShape["Pool"] });
    expect(await pool.query("DDL; DDL;")).toEqual({ rows: [], rowCount: 0 });
    const client = await pool.connect();
    expect(await client.query("DDL; DDL;")).toEqual({ rows: [], rowCount: 0 });
    client.release();
    await pool.end();
  });
});
