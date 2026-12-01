import { useCallback, useEffect, useState } from "react";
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

  return (
    <section className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-xl font-semibold">{text("receipt.title")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{text("receipt.subtitle")}</p>

      <p
        role="status"
        aria-live="polite"
        className={`mt-6 rounded-md border p-3 text-sm font-medium ${
          result?.valid ? "border-emerald-500/40 bg-emerald-500/10" : "border-red-500/40 bg-red-500/10"
        }`}
      >
        {phase === "checking"
          ? text("receipt.checking")
          : result?.valid
            ? `${text("receipt.verified")} — ${result.reason}`
            : `${text("receipt.notVerified")} — ${result?.reason ?? "unknown"}`}
      </p>

      <h2 className="mt-6 text-sm font-semibold">{text("receipt.fieldsHeading")}</h2>
      <dl className="mt-2 grid gap-2 rounded-md border p-3 text-sm">
        {fields.map(([key, value]) => (
          <div key={key} className="grid grid-cols-[10rem_1fr] gap-2">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="break-all font-mono">
              {key === "actor" ? `${(value as { type: string }).type}:${(value as { id: string }).id}` : String(value)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 flex gap-3">
        <button
          type="button"
          className="rounded-md border px-4 py-2 text-sm font-medium"
          onClick={() => setTampered((current) => !current)}
        >
          {tampered ? text("receipt.restore") : text("receipt.tamper")}
        </button>
      </div>

      <p className="mt-4 text-xs text-muted-foreground">{text("receipt.offlineNote")}</p>
    </section>
  );
}
