import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowCounterClockwise, ShieldCheck, ShieldWarning, WarningCircle } from "@phosphor-icons/react";
import { caseIdFromSearch, fetchCaseReceipt } from "./case-receipt";
import demoReceipt from "./demo-receipt.json";
import {
  parseSignedReceipt,
  parseSignedReceiptJson,
  verifySignedReceipt,
  type SignedReceipt,
  type VerifyResult,
} from "./verify";

type Phase = "checking" | "done";

const DEMO_RECEIPT = parseSignedReceipt(demoReceipt);

/**
 * Shows a signed receipt, verifies it on the device with no network, and lets the
 * viewer flip one field to watch verification fail. The receipt shown is the one
 * pasted into the box when there is one, otherwise the receipt loaded for the
 * case named by `?caseId=` (or the load box), otherwise the bundled demo receipt.
 * Verification itself never uses the network: loading a case receipt is the only
 * request, and the check that follows runs entirely on this device.
 */
export function ReceiptVerifier({
  text,
}: {
  readonly text: (key: string) => string;
}): React.JSX.Element {
  const [tampered, setTampered] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [phase, setPhase] = useState<Phase>("checking");
  const [pasteText, setPasteText] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [caseIdInput, setCaseIdInput] = useState<string>(() =>
    typeof window === "undefined" ? "" : (caseIdFromSearch(window.location.search) ?? ""),
  );
  const [fetchedReceipt, setFetchedReceipt] = useState<SignedReceipt | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);

  const loadCase = useCallback(
    async (caseId: string): Promise<void> => {
      setLoadError(undefined);
      try {
        const token = accessToken.trim();
        const receipt = await fetchCaseReceipt(
          fetch,
          caseId,
          token === "" ? undefined : { accessToken: token },
        );
        setFetchedReceipt(receipt);
      } catch (error) {
        setFetchedReceipt(undefined);
        const known = ["invalid_case_id", "receipt_unavailable", "invalid_receipt"];
        setLoadError(
          error instanceof Error && known.includes(error.message) ? error.message : "receipt_unavailable",
        );
      }
    },
    [accessToken],
  );

  useEffect(() => {
    const caseId = typeof window === "undefined" ? undefined : caseIdFromSearch(window.location.search);
    if (caseId !== undefined) {
      void loadCase(caseId);
    }
  }, [loadCase]);

  const pastedReceipt = useMemo<SignedReceipt | undefined>(() => {
    const trimmed = pasteText.trim();
    return trimmed === "" ? undefined : parseSignedReceiptJson(trimmed);
  }, [pasteText]);
  const pasteInvalid = pasteText.trim() !== "" && pastedReceipt === undefined;

  const effectiveReceipt =
    pastedReceipt ??
    (pasteInvalid || loadError !== undefined ? undefined : (fetchedReceipt ?? DEMO_RECEIPT));

  const candidate = useMemo<SignedReceipt | undefined>(() => {
    if (effectiveReceipt === undefined) {
      return undefined;
    }
    return tampered
      ? { ...effectiveReceipt, receipt: { ...effectiveReceipt.receipt, payloadHash: "0".repeat(64) } }
      : effectiveReceipt;
  }, [effectiveReceipt, tampered]);

  useEffect(() => {
    if (candidate === undefined) {
      setResult(null);
      setPhase("done");
      return;
    }
    let cancelled = false;
    setPhase("checking");
    void verifySignedReceipt(candidate).then((verified) => {
      if (!cancelled) {
        setResult(verified);
        setPhase("done");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [candidate]);

  const blockingError = pasteInvalid
    ? "invalid_receipt_json"
    : pastedReceipt === undefined && loadError !== undefined
      ? loadError
      : undefined;
  const valid = blockingError === undefined && Boolean(result?.valid);
  const fields =
    candidate === undefined ? [] : (Object.entries(candidate.receipt) as [string, unknown][]);

  return (
    <section className="mx-auto grid max-w-3xl gap-4 px-4 py-6 sm:px-6">
      <header className="grid gap-1.5 border-b border-border/25 pb-4">
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-primary/25 bg-[var(--color-pastel-mint)] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
          <ShieldCheck size={14} weight="duotone" aria-hidden="true" />
          <span>Signed Approval Receipt · Offline Check</span>
        </span>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-ink">
          {text("receipt.title")}
        </h1>
        <p className="text-sm text-ink-muted">{text("receipt.subtitle")}</p>
      </header>

      {/* 4-Step Verification Flow */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-border/25 bg-surface p-3 text-xs sm:grid-cols-4">
        <div className="rounded-xl border border-border/20 bg-canvas p-2.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-muted">1 · Record</p>
          <p className="mt-0.5 font-semibold text-ink">7 Signed Fields</p>
        </div>
        <div className="rounded-xl border border-border/20 bg-canvas p-2.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-muted">2 · Fingerprint</p>
          <p className="mt-0.5 font-semibold text-ink">Tamper-Proof Hash</p>
        </div>
        <div className="rounded-xl border border-border/20 bg-canvas p-2.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-muted">3 · Issuer</p>
          <p className="mt-0.5 font-semibold text-ink">Clinician Signature</p>
        </div>
        <div className="rounded-xl border border-border/20 bg-canvas p-2.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-primary">4 · Device</p>
          <p className="mt-0.5 font-semibold text-ink">Verified Offline</p>
        </div>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`flex items-center gap-3 rounded-2xl border px-4 py-3 text-sm font-semibold shadow-soft ${
          valid
            ? "border-primary/35 bg-[var(--color-pastel-mint)] text-ink"
            : "border-danger/45 bg-danger/10 text-danger"
        }`}
      >
        {valid ? (
          <ShieldCheck size={22} weight="duotone" className="shrink-0 text-primary" aria-hidden="true" />
        ) : (
          <WarningCircle size={22} weight="duotone" className="shrink-0 text-danger" aria-hidden="true" />
        )}
        <span>
          {blockingError !== undefined
            ? `${text("receipt.notVerified")} — ${blockingError}`
            : phase === "checking"
              ? text("receipt.checking")
              : valid
                ? `${text("receipt.verified")} — ${result?.reason}`
                : `${text("receipt.notVerified")} — ${result?.reason ?? "unknown"}`}
        </span>
      </p>

      <div className="grid gap-3 rounded-3xl border border-border/30 bg-canvas p-4 shadow-soft">
        <h2 className="font-display text-lg font-semibold text-ink">Load a live receipt, or paste one</h2>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-56 flex-1 gap-1 text-sm font-medium text-ink" htmlFor="receipt-case-id">
            Case ID
            <input
              id="receipt-case-id"
              className="min-h-11 rounded-xl border border-border/40 bg-surface px-3 font-mono text-xs text-ink focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              value={caseIdInput}
              onChange={(event) => setCaseIdInput(event.target.value)}
              placeholder="UUID of an approved case"
              autoComplete="off"
            />
          </label>
          <label className="grid min-w-44 flex-1 gap-1 text-sm font-medium text-ink" htmlFor="receipt-bearer-token">
            Bearer token (live mode, optional)
            <input
              id="receipt-bearer-token"
              type="password"
              className="min-h-11 rounded-xl border border-border/40 bg-surface px-3 font-mono text-xs text-ink focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              value={accessToken}
              onChange={(event) => setAccessToken(event.target.value)}
              placeholder="Optional JWT for DEMO_MODE=false"
              autoComplete="off"
            />
          </label>
          <button
            type="button"
            className="press inline-flex min-h-11 items-center rounded-2xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => void loadCase(caseIdInput.trim())}
          >
            Load receipt
          </button>
        </div>
        <label className="grid gap-1 text-sm font-medium text-ink" htmlFor="receipt-paste">
          SignedReceipt JSON
          <textarea
            id="receipt-paste"
            className="min-h-28 rounded-xl border border-border/40 bg-surface px-3 py-2 font-mono text-xs text-ink focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
            placeholder='{"receipt": {"receiptId": "…", "timestamp": "…", "actor": {"type": "clinician", "id": "…"}, "action": "approve_instruction", "policyDigest": "…", "payloadHash": "…", "verdict": "ALLOW"}, "signature": "…", "publicKey": "-----BEGIN PUBLIC KEY-----…"}'
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="text-xs text-ink-muted">
          Pasting replaces the loaded receipt. Clearing the box returns to the loaded or demo receipt.
          {text("receipt.offlineNote")}
        </p>
      </div>

      {candidate !== undefined ? (
        <div className="rounded-3xl border border-border/30 bg-canvas p-4 shadow-soft">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/20 pb-2.5">
            <h2 className="font-display text-lg font-semibold text-ink">{text("receipt.fieldsHeading")}</h2>
            <span className="font-mono text-xs text-ink-muted">Ed25519 · Offline Browser Check</span>
          </div>
          <dl className="mt-3 grid gap-2 text-sm">
            {fields.map(([key, value]) => (
              <div
                key={key}
                className={`grid gap-1 rounded-xl border px-3 py-2 sm:grid-cols-[10rem_1fr] sm:items-baseline sm:gap-3 ${
                  tampered && key === "payloadHash"
                    ? "border-danger/45 bg-danger/5"
                    : "border-border/15 bg-surface"
                }`}
              >
                <dt className="font-mono text-xs font-medium text-ink-muted">{key}</dt>
                <dd className={`break-all font-mono text-xs ${tampered && key === "payloadHash" ? "font-semibold text-danger" : "text-ink"}`}>
                  {key === "actor" ? `${(value as { type: string }).type}:${(value as { id: string }).id}` : String(value)}
                </dd>
              </div>
            ))}
          </dl>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/20 pt-3">
            <button
              type="button"
              className={`press inline-flex min-h-14 items-center gap-2 rounded-2xl px-5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
                tampered
                  ? "bg-primary text-primary-foreground hover:bg-primary/90"
                  : "border border-danger/45 bg-danger/10 text-danger hover:bg-danger/15"
              }`}
              onClick={() => setTampered((current) => !current)}
            >
              {tampered ? (
                <ArrowCounterClockwise size={18} weight="duotone" aria-hidden="true" />
              ) : (
                <ShieldWarning size={18} weight="duotone" aria-hidden="true" />
              )}
              <span>{tampered ? text("receipt.restore") : text("receipt.tamper")}</span>
            </button>
            <p className="text-xs text-ink-muted">{text("receipt.offlineNote")}</p>
          </div>
        </div>
      ) : null}
    </section>
  );
}
