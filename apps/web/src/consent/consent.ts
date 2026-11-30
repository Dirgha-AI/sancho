import { createConsentId, type ConsentRecord } from "@sancho/core";
export const CONSENT_KINDS = ["microphone", "camera", "cloud_processing"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];
export interface ConsentState { readonly granted: Readonly<Record<ConsentKind, boolean>>; readonly cloudProvider: string | null; readonly textVersion: string | null }
export function currentConsent(records: readonly ConsentRecord[]): ConsentState { const latest = new Map<ConsentKind, ConsentRecord>(); for (const r of records) latest.set(r.kind, r); const granted = Object.fromEntries(CONSENT_KINDS.map((k) => [k, latest.get(k)?.granted === true])) as Record<ConsentKind, boolean>; const cloud = latest.get("cloud_processing"); return { granted, cloudProvider: cloud?.granted ? cloud.cloudProvider ?? null : null, textVersion: cloud?.textVersion ?? null }; }
export const canOpenMicrophone = (s: ConsentState) => s.granted.microphone;
export const canSendToCloud = (s: ConsentState) => s.granted.cloud_processing;
export function withdraw(kind: ConsentKind, language: string, now = new Date()): ConsentRecord { return { id: createConsentId(), kind, granted: false, recordedAtISO: now.toISOString(), language, textVersion: "consent-v1" }; }
export function makeConsent(kind: ConsentKind, granted: boolean, language: string, provider?: string): ConsentRecord { return { id: createConsentId(), kind, granted, recordedAtISO: new Date().toISOString(), language, textVersion: "consent-v1", ...(provider ? { cloudProvider: provider } : {}) }; }
