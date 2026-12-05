import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// Opens the clinic store, leaves an uncommitted write in the WAL, then waits to
// be killed. The parent asserts the database still opens and passes
// integrity_check afterwards.
const database = new DatabaseSync(process.argv[2]);
database.exec("PRAGMA journal_mode = WAL");
database.exec("PRAGMA synchronous = FULL");
database.exec("BEGIN IMMEDIATE");
database
  .prepare(
    "INSERT INTO cases (id, record_json, organization_id, created_at, clinician_status) VALUES (?, ?, ?, ?, ?)",
  )
  .run(randomUUID(), JSON.stringify({ interrupted: "x".repeat(4096) }), null, new Date().toISOString(), "needs_review");

process.stdout.write("ready\n");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
