import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalise, type SigningKeyPair } from "@sancho/governance";

/**
 * Signed regulator bundle (Dual-Surface PR5a).
 *
 * The bundle core is canonicalised (governance `canonicalise`) and signed with
 * Ed25519. `rowsHash` is sha256 over the canonical guardrail decision rows
 * (spec §3.5), computed from the injected/loaded decision table — never from
 * client input. Verification is offline and fail-closed: any shape, key, or
 * signature problem is `false`.
 */

export interface GuardrailDecisionRow {
  readonly ruleId: string;
  readonly decision: string;
  readonly context: string;
}

export interface GuardrailDecisionTable {
  readonly tableVersion: string;
  readonly rows: readonly GuardrailDecisionRow[];
}

export interface RegulatorBundleCore {
  readonly caseRefHash: string;
  readonly events: readonly unknown[];
  readonly receipts: readonly unknown[];
  readonly tableVersion: string;
  readonly rowsHash: string;
}

export interface SignedRegulatorBundle {
  readonly bundle: RegulatorBundleCore;
  readonly signature: string;
  readonly publicKey: string;
  readonly keyLabel: string;
}

export const EPHEMERAL_BUNDLE_KEY_LABEL = "ephemeral-dev (not pinned)";

/** Generic failure for pinned-key loading: never carries file content or key material. */
export class BundleKeyError extends Error {
  constructor() {
    super("bundle signing key unavailable");
    this.name = "BundleKeyError";
  }
}

/**
 * Loads a pinned Ed25519 bundle-signing key from `path`: either a PKCS#8 PEM
 * private key or a 64-hex-char Ed25519 seed. The label is
 * `pinned:<basename-of-path>` — the basename is operator-chosen metadata, the
 * file content never appears in labels or errors. Any read/parse failure
 * throws `BundleKeyError` with a generic message (the endpoint maps it to a
 * generic 500). Ephemeral fallback is the caller's choice when no path is set.
 */
export function loadPinnedBundleKey(path: string): { readonly keys: SigningKeyPair; readonly label: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    throw new BundleKeyError();
  }
  const label = `pinned:${basename(path)}`;
  try {
    if (text.includes("BEGIN PRIVATE KEY")) {
      const privateKey = createPrivateKey(text);
      if (privateKey.asymmetricKeyType !== "ed25519") throw new BundleKeyError();
      const exported = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
      return {
        keys: {
          privateKeyPem: text,
          publicKeyPem: typeof exported === "string" ? exported : exported.toString("utf8"),
        },
        label,
      };
    }
    if (/^[0-9a-fA-F]{64}$/.test(text)) {
      // PKCS#8 DER prefix for an Ed25519 seed (RFC 8410): 302e020100300506032b657004220420 || seed
      const der = Buffer.concat([
        Buffer.from("302e020100300506032b657004220420", "hex"),
        Buffer.from(text, "hex"),
      ]);
      const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
      const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString("utf8");
      const exported = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
      return {
        keys: {
          privateKeyPem,
          publicKeyPem: typeof exported === "string" ? exported : exported.toString("utf8"),
        },
        label,
      };
    }
  } catch (error) {
    if (error instanceof BundleKeyError) throw error;
    throw new BundleKeyError();
  }
  throw new BundleKeyError();
}

/** `sha256:<hex>` over the canonical rows, in table order (spec §3.5). */
export function computeRowsHash(rows: readonly GuardrailDecisionRow[]): string {
  const hex = createHash("sha256").update(canonicalise(rows)).digest("hex");
  return `sha256:${hex}`;
}

export function signRegulatorBundle(
  bundle: RegulatorBundleCore,
  keys: SigningKeyPair,
  keyLabel: string,
): SignedRegulatorBundle {
  const signature = edSign(null, Buffer.from(canonicalise(bundle)), keys.privateKeyPem).toString("hex");
  return { bundle, signature, publicKey: keys.publicKeyPem, keyLabel };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Fail-closed offline check: shape + Ed25519 signature over the canonical bundle. */
export function verifyRegulatorBundle(input: unknown): boolean {
  try {
    if (!isRecord(input) || !isRecord(input.bundle)) return false;
    if (typeof input.signature !== "string" || typeof input.publicKey !== "string") return false;
    if (typeof input.keyLabel !== "string") return false;
    const { caseRefHash, events, receipts, tableVersion, rowsHash } = input.bundle;
    if (
      typeof caseRefHash !== "string" ||
      !Array.isArray(events) ||
      !Array.isArray(receipts) ||
      typeof tableVersion !== "string" ||
      typeof rowsHash !== "string"
    ) {
      return false;
    }
    return edVerify(
      null,
      Buffer.from(canonicalise(input.bundle)),
      input.publicKey,
      Buffer.from(input.signature, "hex"),
    );
  } catch {
    return false;
  }
}

const DECISION_TABLE_PATH = new URL("../../../../fixtures/guardrail-decision-table.json", import.meta.url);

/**
 * Loads the bundled fixture decision table. Throws on malformed content without
 * echoing it (values never reach error messages). Callers may inject a table
 * instead; this default exists so the endpoint works in the scratch/demo wiring.
 */
export function loadGuardrailDecisionTable(path: URL = DECISION_TABLE_PATH): GuardrailDecisionTable {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(fileURLToPath(path), "utf8")) as unknown;
  } catch {
    throw new Error("guardrail decision table fixture is unavailable");
  }
  if (!isRecord(parsed) || typeof parsed.tableVersion !== "string" || !Array.isArray(parsed.rows)) {
    throw new Error("guardrail decision table fixture is malformed");
  }
  const rows: GuardrailDecisionRow[] = [];
  for (const row of parsed.rows) {
    if (
      !isRecord(row) ||
      typeof row.ruleId !== "string" ||
      typeof row.decision !== "string" ||
      typeof row.context !== "string"
    ) {
      throw new Error("guardrail decision table fixture is malformed");
    }
    rows.push({ ruleId: row.ruleId, decision: row.decision, context: row.context });
  }
  return { tableVersion: parsed.tableVersion, rows };
}
