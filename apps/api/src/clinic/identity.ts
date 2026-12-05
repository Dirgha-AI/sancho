import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  type KeyObject,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const ACCOUNT_ID = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const MIN_PASSWORD_LENGTH = 8;
const SCRYPT_KEY_BYTES = 32;

const StoredAccount = z.strictObject({
  id: z.string().regex(ACCOUNT_ID),
  name: z.string().min(1).max(80),
  publicKeyPem: z.string().min(1),
  passwordSalt: z.string().regex(/^[a-f0-9]{32}$/),
  passwordHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAtISO: z.string().min(1),
});

export const StoredAccounts = z.strictObject({
  version: z.literal(1),
  clinicians: z.array(StoredAccount),
});

export type StoredAccount = z.infer<typeof StoredAccount>;

export interface AccountSummary {
  readonly id: string;
  readonly name: string;
  readonly createdAtISO: string;
  readonly hasSigningKey: boolean;
}

export class ClinicIdentityError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ClinicIdentityError";
    this.code = code;
  }
}

export class ClinicKeyMissingError extends ClinicIdentityError {
  constructor(clinicianId: string) {
    super(
      "clinic_key_missing",
      `clinician "${clinicianId}" has no signing key on this box; approval is refused`,
    );
    this.name = "ClinicKeyMissingError";
  }
}

function writePrivateFile(path: string, body: string, mode: number): void {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temporary, body, { encoding: "utf8", mode });
  chmodSync(temporary, mode);
  renameSync(temporary, path);
}

/**
 * Local clinician accounts. Each account has its own Ed25519 key pair, and the
 * private key never leaves `<box>/accounts`. A missing key is a refusal, never
 * an unsigned approval.
 */
export class ClinicAccounts {
  private readonly directory: string;
  private readonly file: string;
  private accounts: StoredAccount[];

  constructor(directory: string) {
    this.directory = directory;
    this.file = join(directory, "accounts.json");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    this.accounts = this.load();
  }

  private load(): StoredAccount[] {
    if (!existsSync(this.file)) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      throw new ClinicIdentityError("clinic_accounts_unreadable", "the clinic accounts file is unreadable");
    }
    const result = StoredAccounts.safeParse(parsed);
    if (!result.success) {
      throw new ClinicIdentityError("clinic_accounts_unreadable", "the clinic accounts file is invalid");
    }
    for (const account of result.data.clinicians) {
      const key = this.keyPath(account.id);
      if (existsSync(key)) {
        const derived = createPublicKey(createPrivateKey(readFileSync(key, "utf8"))).export({
          type: "spki",
          format: "pem",
        });
        if (derived !== account.publicKeyPem) {
          throw new ClinicIdentityError(
            "clinic_key_mismatch",
            `the signing key for "${account.id}" does not match the account record`,
          );
        }
      }
    }
    return [...result.data.clinicians];
  }

  private persist(next: readonly StoredAccount[]): void {
    const body = JSON.stringify({ version: 1, clinicians: next }, null, 2);
    writePrivateFile(this.file, `${body}\n`, 0o600);
    this.accounts = [...next];
  }

  private keyPath(id: string): string {
    return join(this.directory, `${id}.key`);
  }

  private find(id: string): StoredAccount | undefined {
    return this.accounts.find((account) => account.id === id);
  }

  list(): readonly AccountSummary[] {
    return this.accounts
      .map((account) => ({
        id: account.id,
        name: account.name,
        createdAtISO: account.createdAtISO,
        hasSigningKey: existsSync(this.keyPath(account.id)),
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  publicKeyFor(id: string): string | undefined {
    const account = this.find(id);
    if (account === undefined || !existsSync(this.keyPath(id))) return undefined;
    return account.publicKeyPem;
  }

  hasSigningKey(id: string): boolean {
    return this.find(id) !== undefined && existsSync(this.keyPath(id));
  }

  /** Creates the account and its key. Refuses a duplicate ID rather than rotating a key silently. */
  add(input: {
    readonly id: string;
    readonly name: string;
    readonly password: string;
    readonly now?: () => number;
  }): AccountSummary {
    const id = input.id.trim();
    if (!ACCOUNT_ID.test(id)) {
      throw new ClinicIdentityError(
        "clinic_account_invalid",
        "clinician ID must be 3-64 lowercase letters, digits, dots, dashes or underscores",
      );
    }
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      throw new ClinicIdentityError(
        "clinic_account_invalid",
        `clinician password must be at least ${MIN_PASSWORD_LENGTH} characters`,
      );
    }
    if (this.find(id) !== undefined) {
      throw new ClinicIdentityError("clinic_account_exists", `clinician "${id}" already exists`);
    }
    const name = input.name.trim();
    if (name.length === 0) {
      throw new ClinicIdentityError("clinic_account_invalid", "clinician name must not be blank");
    }

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const privatePem = String(privateKey.export({ type: "pkcs8", format: "pem" }));
    const publicPem = String(publicKey.export({ type: "spki", format: "pem" }));
    writePrivateFile(this.keyPath(id), privatePem, 0o600);

    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(input.password, salt, SCRYPT_KEY_BYTES).toString("hex");
    const account: StoredAccount = {
      id,
      name,
      publicKeyPem: publicPem,
      passwordSalt: salt,
      passwordHash: hash,
      createdAtISO: new Date((input.now ?? Date.now)()).toISOString(),
    };
    this.persist([...this.accounts, account]);
    return { id, name, createdAtISO: account.createdAtISO, hasSigningKey: true };
  }

  /** Constant-time password check. An unknown ID is still hashed against a dummy salt. */
  authenticate(id: string, password: string): boolean {
    const account = this.find(id);
    const salt = account?.passwordSalt ?? "00000000000000000000000000000000";
    const expected = Buffer.from(account?.passwordHash ?? "0".repeat(64), "hex");
    const supplied = scryptSync(password, salt, SCRYPT_KEY_BYTES);
    const equal = supplied.length === expected.length && timingSafeEqual(supplied, expected);
    return account !== undefined && equal;
  }

  /** The private key for one clinician, or a named refusal when it is missing. */
  signerFor(id: string): KeyObject {
    const account = this.find(id);
    if (account === undefined) throw new ClinicKeyMissingError(id);
    const path = this.keyPath(id);
    if (!existsSync(path)) throw new ClinicKeyMissingError(id);
    let key: KeyObject;
    try {
      key = createPrivateKey(readFileSync(path, "utf8"));
    } catch {
      throw new ClinicKeyMissingError(id);
    }
    const derived = createPublicKey(key).export({ type: "spki", format: "pem" });
    if (derived !== account.publicKeyPem) {
      throw new ClinicIdentityError(
        "clinic_key_mismatch",
        `the signing key for "${id}" does not match the account record`,
      );
    }
    return key;
  }
}
