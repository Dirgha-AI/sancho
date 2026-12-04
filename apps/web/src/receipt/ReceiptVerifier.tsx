import { useCallback, useEffect, useState } from "react";
import { ArrowCounterClockwise, ShieldCheck, ShieldWarning, WarningCircle } from "@phosphor-icons/react";
import demoReceipt from "./demo-receipt.json";
import { verifySignedReceipt, type SignedReceipt, type VerifyResult } from "./verify";

type Phase = "checking" | "done";

/**
 * Shows a signed receipt, verifies it on the device with no network, and lets the
 * viewer flip one field to watch verification fail. This is the "proof you can
 * carry" beat: the same check a clinic or a regulator can run offline.
 */
export function ReceiptVerifier({
  text,
}: {
  readonly text: (key: string) => string;
}): React.JSX.Element {
  const [tampered, setTampered] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [phase, setPhase] = useState<Phase>("checking");

  const candidate: SignedReceipt = tampered
    ? { ...(demoReceipt as SignedReceipt), receipt: { ...(demoReceipt as SignedReceipt).receipt, payloadHash: "0".repeat(64) } }
    : (demoReceipt as SignedReceipt);

  const run = useCallback(async () => {
    setPhase("checking");
    const verified = await verifySignedReceipt(candidate);
    setResult(verified);
    setPhase("done");
  }, [candidate]);

  useEffect(() => {
    void run();
  }, [run]);

  const fields = Object.entries(candidate.receipt) as [string, unknown][];
  const valid = Boolean(result?.valid);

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
          {phase === "checking"
            ? text("receipt.checking")
            : valid
              ? `${text("receipt.verified")} — ${result?.reason}`
              : `${text("receipt.notVerified")} — ${result?.reason ?? "unknown"}`}
        </span>
      </p>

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
    </section>
  );
}