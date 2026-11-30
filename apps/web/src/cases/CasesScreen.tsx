import { useEffect, useState } from "react";
import { openLocalStore, type CaseSummary } from "@/store/local";

const QUEUE_LABEL: Record<CaseSummary["queueState"], string> = {
  local_only: "On this device only",
  queued: "Queued to send",
  sent: "Sent to your care team",
  rejected: "Not accepted — check with your care team",
};

export function CasesScreen({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  const [cases, setCases] = useState<readonly CaseSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    openLocalStore()
      .then((store) => store.listCases())
      .then((found) => { if (alive) setCases(found); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  return (
    <main className="mx-auto grid w-full max-w-2xl gap-6 px-4 py-8">
      <header className="grid gap-2">
        <button type="button" onClick={onBack} className="press w-fit rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted">
          Back
        </button>
        <h1 className="text-3xl font-semibold">Saved cases</h1>
        <p className="text-base leading-relaxed text-muted-foreground">
          Your saved intake records are kept on this device, encrypted at rest.
        </p>
      </header>

      {failed ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm leading-relaxed">
          <span className="font-medium">Nothing saved yet on this device.</span> Secure storage is unavailable in this
          browser, so Sancho can't read or keep cases here. Open Sancho over HTTPS to save a case.
        </p>
      ) : cases === null ? (
        <p role="status" className="text-sm text-muted-foreground">Loading your saved cases…</p>
      ) : cases.length === 0 ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm">
          Nothing saved yet. Finish an intake and it will appear here.
        </p>
      ) : (
        <ul className="grid gap-3">
          {cases.map((record) => (
            <li key={record.id} className="grid gap-1 rounded-xl border border-border bg-card p-4 shadow-soft">
              <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-muted-foreground">Case {record.id.slice(0, 8)}</span>
              <span className="text-base font-medium">{new Date(record.createdAt).toLocaleString()}</span>
              <span className="text-sm text-muted-foreground">{QUEUE_LABEL[record.queueState]}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
