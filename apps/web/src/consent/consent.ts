import { createConsentId, type ConsentRecord } from "@sancho/core";
import { NOTICE_VERSION } from "./notice";
export const CONSENT_KINDS = ["microphone", "camera", "cloud_processing"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];
export interface ConsentState { readonly granted: Readonly<Record<ConsentKind, boolean>>; readonly cloudProvider: string | null; readonly textVersion: string | null }
export function currentConsent(records: readonly ConsentRecord[]): ConsentState { const latest = new Map<ConsentKind, ConsentRecord>(); for (const r of records) latest.set(r.kind, r); const granted = Object.fromEntries(CONSENT_KINDS.map((k) => [k, latest.get(k)?.granted === true])) as Record<ConsentKind, boolean>; const cloud = latest.get("cloud_processing"); return { granted, cloudProvider: cloud?.granted ? cloud.cloudProvider ?? null : null, textVersion: cloud?.textVersion ?? null }; }
export const canOpenMicrophone = (s: ConsentState) => s.granted.microphone;
export const canSendToCloud = (s: ConsentState) => s.granted.cloud_processing;
export function withdraw(kind: ConsentKind, language: string, now = new Date()): ConsentRecord { const at = now.toISOString(); return { id: createConsentId(), kind, granted: false, recordedAtISO: at, language, textVersion: NOTICE_VERSION, withdrawnAtISO: at }; }
/** Provider label minted by the demo web only. The server never accepts it as a live provider identity (F-02). */
export const DEMO_CLOUD_PROVIDER = "DEMO_MODE";
/**
 * Provider to stamp on a freshly minted consent. Only the cloud-processing kind carries a provider, and only in
 * demo mode (`VITE_DEMO_MODE !== "false"`, the flag the rest of the web already uses). In live mode the provider is
 * left unset: the server stamps its configured provider on upsert, so the web must not forge that identity.
 */
export function mintedCloudProvider(kind: ConsentKind, demoMode: boolean): string | undefined { return kind === "cloud_processing" && demoMode ? DEMO_CLOUD_PROVIDER : undefined; }
export function makeConsent(kind: ConsentKind, granted: boolean, language: string, provider?: string): ConsentRecord { const at = new Date().toISOString(); return { id: createConsentId(), kind, granted, recordedAtISO: at, language, textVersion: NOTICE_VERSION, ...(provider ? { cloudProvider: provider } : {}) }; }
