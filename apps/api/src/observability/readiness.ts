import { UNAUTHENTICATED_TENANT_ID, type AuditLedgerStore } from "../audit/audit-ledger.js";
import type { CaseStore } from "../store/case-store.js";

/**
 * Readiness probes (X3).
 *
 * `storeWritable` / `ledgerWritable` prefer each backend's own
 * `probeWritable()` (a real write rolled back / rewritten atomically — see the
 * store implementations). A store without a probe falls back to a read probe
 * (`list` limit 1 / sentinel-chain verify): weaker evidence, but never a throw
 * and never a mutation. Probe errors are swallowed to `false` — error text,
 * paths and values never reach the readiness response. Each probe is bounded
 * by a timeout so a hung backend reports not-ready instead of hanging the probe.
 */

export const READINESS_PROBE_TIMEOUT_MS = 2_000;

export interface ReadinessProbes {
  readonly storeWritable?: () => Promise<boolean>;
  readonly ledgerWritable?: () => Promise<boolean>;
}

export interface ReadinessResult {
  readonly ready: boolean;
  readonly checks: {
    readonly storeWritable: boolean;
    readonly ledgerWritable: boolean;
    readonly providers: { readonly configured: boolean };
  };
}

async function withTimeout(work: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("readiness probe timed out")), timeoutMs);
    });
    return await Promise.race([work(), timeout]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function probeStoreWritable(
  store: CaseStore,
  override?: (() => Promise<boolean>) | undefined,
  timeoutMs: number = READINESS_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  return withTimeout(async () => {
    if (override !== undefined) return override();
    if (store.probeWritable !== undefined) return store.probeWritable();
    await store.list({ limit: 1 });
    return true;
  }, timeoutMs);
}

export async function probeLedgerWritable(
  ledger: AuditLedgerStore,
  override?: (() => Promise<boolean>) | undefined,
  timeoutMs: number = READINESS_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  return withTimeout(async () => {
    if (override !== undefined) return override();
    if (ledger.probeWritable !== undefined) return ledger.probeWritable();
    return (await ledger.verify(UNAUTHENTICATED_TENANT_ID)).ok;
  }, timeoutMs);
}

/**
 * Evaluates readiness. Ready iff the case store and the audit ledger are both
 * writable. Provider configuration is *reported* (booleans only) but does not
 * gate readiness: provider routes already fail closed per-route with 503, and
 * an operator may legitimately run with providers unconfigured (offline demo),
 * so pulling the service from rotation for that alone would be wrong.
 */
export async function evaluateReadiness(args: {
  readonly store: CaseStore;
  readonly ledger: AuditLedgerStore;
  readonly providersConfigured: boolean;
  readonly probes?: ReadinessProbes;
  readonly probeTimeoutMs?: number;
}): Promise<ReadinessResult> {
  const timeoutMs = args.probeTimeoutMs ?? READINESS_PROBE_TIMEOUT_MS;
  const [storeWritable, ledgerWritable] = await Promise.all([
    probeStoreWritable(args.store, args.probes?.storeWritable, timeoutMs),
    probeLedgerWritable(args.ledger, args.probes?.ledgerWritable, timeoutMs),
  ]);
  return {
    ready: storeWritable && ledgerWritable,
    checks: {
      storeWritable,
      ledgerWritable,
      providers: { configured: args.providersConfigured },
    },
  };
}
