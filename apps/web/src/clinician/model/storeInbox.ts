import type { CaseRecord } from "@sancho/core";
import { isWebDemoModeValue } from "@/ui/DemoDataBadge";
import type { BriefCaseLike } from "./clinicianBrief";
import { DEMO_INBOX_CASES, type DemoClinicianCase } from "./demoCases";
import type { ClinicianInboxCase } from "../screens/ClinicianInbox";
import { createGatewaySource, type CaseSource } from "./source";

/**
 * Clinician inbox cases read from the case store (R3).
 *
 * A stored `CaseRecord` (from `GET /v1/cases?status=needs_review`, via the
 * gateway case source) is mapped onto the same inbox/brief shapes the
 * static demo cases use. Only stored fields are carried over: there is no
 * patient name on a case record, so `name` stays unset (the inbox card
 * falls back to its open-case label), and `unknowns`/`contradictions` —
 * which a case record does not carry — stay empty rather than invented.
 * `version` is a deterministic token for the approve mirror's stale-check,
 * derived from the stored audit trail length.
 */
export interface StoreClinicianCase extends ClinicianInboxCase, BriefCaseLike {
  readonly version: string;
  readonly facts: readonly {
    readonly id: string;
    readonly reviewStatus?: string;
    readonly confirmed?: boolean;
  }[];
}

/** The demo fixture cases also satisfy the store-case shape (name included). */
export type ClinicianHomeCase = StoreClinicianCase | DemoClinicianCase;

export function caseRecordToInboxCase(record: CaseRecord): StoreClinicianCase {
  const languageTag = record.languageDetected ?? record.languagesSpoken?.[0];
  return {
    id: record.id,
    ...(languageTag === undefined ? {} : { languageTag }),
    redFlagState: record.redFlagState,
    clinicianStatus: record.clinicianStatus,
    createdAtISO: record.createdAtISO,
    version: `v${record.auditEvents?.length ?? 0}`,
    transcriptOriginal: record.transcriptOriginal ?? "",
    facts: (record.facts ?? []).map((fact) => ({
      id: fact.id,
      reviewStatus: fact.reviewStatus,
      confirmed: fact.confirmed,
    })),
    unknowns: [],
    contradictions: [],
  };
}

export interface ResolveClinicianInboxCasesInput {
  /** Explicit cases (tests/embedders): always win, never fetched over. */
  readonly cases?: readonly ClinicianHomeCase[];
  /** Explicit case-store source (tests/embedders): always read through it. */
  readonly caseSource?: CaseSource;
  /** Build/demo flag override; defaults to the web `VITE_DEMO_MODE` convention. */
  readonly demoMode?: boolean;
  /** Fetch implementation for the gateway source (defaults to global `fetch`). */
  readonly fetchFn?: typeof fetch;
  /**
   * Bearer access token for the gateway read (live mode). Supplied by the
   * embedding session when one exists — the future OIDC integration point
   * (§8 in docs/ARCHITECTURE.md); omitted in demo mode / token-less sessions.
   */
  readonly accessToken?: string;
}

/**
 * True when the inbox must be populated from the case store (async) rather
 * than rendering synchronously: an explicit source was injected, or this is
 * a live (non-demo) build. Explicit `cases` always short-circuit to sync.
 */
export function clinicianInboxUsesStore(input: ResolveClinicianInboxCasesInput): boolean {
  if (input.cases !== undefined) return false;
  if (input.caseSource !== undefined) return true;
  const demo = input.demoMode ?? isWebDemoModeValue(import.meta.env.VITE_DEMO_MODE);
  return !demo;
}

/**
 * Resolve the clinician inbox list:
 * - explicit `cases` win as-is;
 * - an explicit `caseSource` is always read (mapped from stored records);
 * - demo builds (no source) keep the labelled static demo cases;
 * - live builds (no source) read `GET /v1/cases?status=needs_review` pages
 *   through the gateway source and map the stored records — the demo
 *   fixtures are never used as a live fallback, and a fetch failure rejects.
 */
export async function resolveClinicianInboxCases(
  input: ResolveClinicianInboxCasesInput,
): Promise<readonly ClinicianHomeCase[]> {
  if (input.cases !== undefined) return input.cases;
  if (input.caseSource !== undefined) {
    return (await input.caseSource.listNeedsReview()).map(caseRecordToInboxCase);
  }
  const demo = input.demoMode ?? isWebDemoModeValue(import.meta.env.VITE_DEMO_MODE);
  if (demo) return DEMO_INBOX_CASES;
  const baseFetch = input.fetchFn ?? fetch;
  const token = input.accessToken?.trim() ?? "";
  const fetchFn: typeof fetch =
    token === ""
      ? baseFetch
      : (url, init) => {
          const headers = new Headers(init?.headers);
          headers.set("authorization", `Bearer ${token}`);
          return baseFetch(url, { ...init, headers });
        };
  const source = createGatewaySource(fetchFn);
  return (await source.listNeedsReview()).map(caseRecordToInboxCase);
}
