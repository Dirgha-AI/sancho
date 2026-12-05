import { existsSync, mkdirSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createBackup, restoreBackup, verifyBackup, ClinicBackupError } from "./backup.js";
import { ClinicAccounts } from "./identity.js";
import { assertFreeSpace, assertStoreIntegrity } from "./preflight.js";
import { ReceiptStore, verifyReceipt } from "./receipts.js";

const USAGE = `usage:
  clinic account add --dir <box> --id <id> --name <name>
  clinic account list --dir <box>
  clinic backup --dir <box> [--out <file>] [--json]
  clinic verify --file <backup> [--json]
  clinic restore --dir <box> --file <backup> --yes [--json]
  clinic doctor --dir <box>
  clinic address [--port <port>]

Refusals print "<code>: <message>" on stderr and exit non-zero; --json prints
{"ok":false,"error":{"code","message"}} on stdout instead. Codes are the
library's own (clinic_backup_database_tampered, clinic_backup_receipt_invalid, …).`;

/** A refusal raised by the CLI itself, carrying the same kind of machine code as the library refusals. */
class CliRefusal extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CliRefusal";
    this.code = code;
  }
}

/** The machine-readable refusal report for any error that reaches the top level. */
export function refusalOf(error: unknown): { readonly code: string; readonly message: string } {
  if (error instanceof ClinicBackupError || error instanceof CliRefusal) {
    return { code: error.code, message: error.message };
  }
  return {
    code: "clinic_cli_failed",
    message: error instanceof Error ? error.message : String(error),
  };
}

class Args {
  private readonly values = new Map<string, string>();
  private readonly flags = new Set<string>();
  readonly command: readonly string[];

  constructor(argv: readonly string[]) {
    const command: string[] = [];
    for (let index = 0; index < argv.length; index += 1) {
      const item = argv[index] ?? "";
      if (item.startsWith("--")) {
        const [name, inline] = item.slice(2).split("=", 2);
        if (name === undefined || name.length === 0) continue;
        if (inline !== undefined) {
          this.values.set(name, inline);
        } else if (["yes", "help"].includes(name)) {
          this.flags.add(name);
        } else {
          const next = argv[index + 1];
          if (next === undefined || next.startsWith("--")) {
            this.flags.add(name);
          } else {
            this.values.set(name, next);
            index += 1;
          }
        }
      } else {
        command.push(item);
      }
    }
    this.command = command;
  }

  flag(name: string): boolean {
    return this.flags.has(name);
  }

  value(name: string): string | undefined {
    return this.values.get(name);
  }

  required(name: string): string {
    const value = this.values.get(name);
    if (value === undefined || value.trim().length === 0) {
      throw new CliRefusal("clinic_argument_missing", `--${name} is required`);
    }
    return value.trim();
  }
}

function boxDir(args: Args): string {
  return resolve(args.value("dir") ?? process.env.CLINIC_DIR ?? ".clinic");
}

function localAddress(port: number): string {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && entry.internal === false) {
        return `http://${entry.address}:${port}`;
      }
    }
  }
  return `http://127.0.0.1:${port}`;
}

function printReport(report: { readonly [key: string]: unknown }): void {
  for (const [key, value] of Object.entries(report)) {
    console.log(`${key}: ${String(value)}`);
  }
}

function commandAccount(args: Args, env: Readonly<Record<string, string | undefined>>): void {
  const dir = boxDir(args);
  const accounts = new ClinicAccounts(join(dir, "accounts"));
  const action = args.command[1];
  if (action === "list") {
    const rows = accounts.list();
    if (rows.length === 0) console.log("no clinician accounts");
    for (const row of rows) {
      console.log(`${row.id}\t${row.name}\tsigning key: ${row.hasSigningKey ? "yes" : "no"}`);
    }
    return;
  }
  if (action !== "add") throw new CliRefusal("clinic_usage", USAGE);
  const id = args.required("id");
  const name = args.required("name");
  const supplied = env.CLINIC_ACCOUNT_PASSWORD;
  const password = supplied !== undefined && supplied.length > 0 ? supplied : randomBytes(9).toString("base64url");
  const account = accounts.add({ id, name, password });
  console.log(`clinician: ${account.id}`);
  console.log(`name: ${account.name}`);
  console.log(`signing key: ${join(dir, "accounts", `${account.id}.key`)}`);
  if (supplied === undefined || supplied.length === 0) {
    console.log(`one-time password: ${password}`);
    console.log("Write this down now. It is not stored anywhere.");
  }
}

function commandBackup(args: Args): void {
  const dir = boxDir(args);
  mkdirSync(join(dir, "backups"), { recursive: true, mode: 0o700 });
  const report = createBackup({ clinicDir: dir, outFile: args.value("out") });
  console.log(`backup: ${report.file}`);
  console.log(`created: ${report.createdAtISO}`);
  console.log(`database bytes: ${report.databaseBytes}`);
  console.log(`fhir database bytes: ${report.fhirDatabaseBytes}`);
  console.log(`fhir records: ${report.fhirRecords}`);
  console.log(`receipts: ${report.receipts}`);
  console.log("Move this file off the box as well as keeping it on a second drive.");
}

function commandVerify(args: Args): void {
  const report = verifyBackup(args.required("file"));
  console.log("backup is valid");
  printReport({ ...report });
}

function commandRestore(args: Args): void {
  if (!args.flag("yes")) {
    throw new CliRefusal(
      "clinic_restore_not_confirmed",
      "restore rewrites the box; re-run with --yes after reading the runbook",
    );
  }
  const report = restoreBackup({ clinicDir: boxDir(args), file: args.required("file") });
  console.log("restore complete");
  console.log(`receipts verified: ${report.receiptsVerified}`);
  console.log(`cases: ${report.cases}`);
  console.log(`fhir records: ${report.fhirRecords}`);
  console.log("Start the box again with: scripts/clinic-box.sh start");
}

function commandDoctor(args: Args): void {
  const dir = boxDir(args);
  const available = assertFreeSpace(dir, 0);
  const database = join(dir, "data", "sancho.db");
  let integrity = "no store yet";
  let cases = 0;
  if (existsSync(database)) {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const check = db.prepare("PRAGMA integrity_check").get();
      integrity = check === undefined ? "invalid" : String(Object.values(check)[0] ?? "invalid");
      const count = db.prepare("SELECT COUNT(*) AS count FROM cases").get();
      cases = Number(count?.["count"] ?? 0);
    } finally {
      db.close();
    }
  }
  const fhirDatabase = join(dir, "data", "fhir.db");
  let fhirIntegrity = "no store yet";
  let fhirRecords = 0;
  if (existsSync(fhirDatabase)) {
    const db = new DatabaseSync(fhirDatabase, { readOnly: true });
    try {
      const check = db.prepare("PRAGMA integrity_check").get();
      fhirIntegrity = check === undefined ? "invalid" : String(Object.values(check)[0] ?? "invalid");
      const count = db.prepare("SELECT COUNT(*) AS count FROM (SELECT DISTINCT resource_type, id FROM fhir_resources)").get();
      fhirRecords = Number(count?.["count"] ?? 0);
    } finally {
      db.close();
    }
  }
  const accounts = new ClinicAccounts(join(dir, "accounts"));
  const receipts = new ReceiptStore(join(dir, "receipts"));
  let verified = 0;
  const keys = new Map(
    accounts
      .list()
      .map((account) => [account.id, accounts.publicKeyFor(account.id)])
      .filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  for (const receipt of receipts.list()) {
    if (verifyReceipt(receipt, keys.get(receipt.kid)).ok) verified += 1;
  }
  const store = { integrityCheck: () => integrity };
  if (integrity !== "ok" && integrity !== "no store yet") assertStoreIntegrity(store);
  const fhirStore = { integrityCheck: () => fhirIntegrity };
  if (fhirIntegrity !== "ok" && fhirIntegrity !== "no store yet") assertStoreIntegrity(fhirStore, "FHIR store");
  console.log(`box: ${dir}`);
  console.log(`free bytes: ${available}`);
  console.log(`database integrity: ${integrity}`);
  console.log(`cases: ${cases}`);
  console.log(`fhir database integrity: ${fhirIntegrity}`);
  console.log(`fhir records: ${fhirRecords}`);
  console.log(`clinicians: ${accounts.list().length}`);
  console.log(`receipts: ${receipts.count()} (valid signatures: ${verified})`);
  if (verified !== receipts.count()) {
    throw new Error("one or more receipts failed verification");
  }
}

export function runCli(argv: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): void {
  if (argv.includes("--help") || argv.length === 0) {
    console.log(USAGE);
    return;
  }
  const args = new Args(argv);
  const [group, ...rest] = args.command;
  if (group === "account") {
    if (rest.length === 0) throw new CliRefusal("clinic_usage", USAGE);
    commandAccount(args, env);
    return;
  }
  if (group === "backup") return commandBackup(args);
  if (group === "verify") return commandVerify(args);
  if (group === "restore") return commandRestore(args);
  if (group === "doctor") return commandDoctor(args);
  if (group === "address") {
    const raw = args.value("port") ?? env.API_PORT ?? "4000";
    console.log(localAddress(Number(raw)));
    return;
  }
  throw new CliRefusal("clinic_usage", USAGE);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  try {
    runCli(argv);
  } catch (error) {
    const refusal = refusalOf(error);
    if (json) {
      console.log(JSON.stringify({ ok: false, error: refusal }));
    } else {
      console.error(`${refusal.code}: ${refusal.message}`);
    }
    process.exitCode = 1;
  }
}
