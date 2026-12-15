import { DeveloperShell } from "@/developer/DeveloperShell";
import { SYNTHETIC_DEVELOPER_SNAPSHOT, SYNTHETIC_SNAPSHOT_LABEL } from "@/developer/demoSnapshot";
import { SYNTHETIC_CASE_REF_HASH, SYNTHETIC_TRACE_EVENTS } from "@/regulator/demoTrace";
import type { SessionRoleSource } from "@/sessionRole";
import verify from "./demoVerify.json";

/**
 * /showcase - the open, no-login developer showcase.
 *
 * This is deliberately NOT a new authorization surface: it mounts the existing
 * role-gated DeveloperShell with an explicit synthetic developer session, on
 * synthetic demo data only (never a real patient or session). The default
 * session stub stays fail-safe (`patient`), so nothing else becomes open.
 * Client-side only: static JSON, no network calls, no model calls.
 */
const SHOWCASE_SESSION: SessionRoleSource = {
  role: () => "developer",
  sessionId: () => "showcase-session",
};

interface Tier {
  readonly name: string;
  readonly price: string;
  readonly detail: string;
  readonly action: string;
}

const TIERS: readonly Tier[] = [
  {
    name: "Open / Community",
    price: "Free",
    detail: "Self-hosted, Apache-2.0, community support. The public Science repo and this showcase.",
    action: "Read the docs",
  },
  {
    name: "Clinic Pilot",
    price: "Contact",
    detail: "90-day pilot with pre-registered metrics, stop rules and a 90-day review. Hosted or on-prem.",
    action: "Request a pilot",
  },
  {
    name: "Enterprise / Hospital",
    price: "Contact",
    detail: "On-prem deployment, SSO/MFA, DPA, audit export, SLA. Purchased by contract, not checkout.",
    action: "Talk to us",
  },
];

function VerifierPanel(): React.JSX.Element {
  const style = { color: verify.passed ? "#2f6b3f" : "#963d2b" };
  return (
    <section aria-labelledby="verifier-heading" className="mx-auto mt-8 max-w-3xl rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
      <h2 id="verifier-heading" className="text-base font-semibold text-ink">
        Citation verifier - recorded run
      </h2>
      <p className="mt-1 font-mono text-[11px] uppercase tracking-wider text-ink-muted">
        opencode/subq-savant-1.4-free - 1,521,736 input tokens - $0 via OpenCode
      </p>
      <p className="mt-3 text-sm text-ink" data-testid="verifier-counts" style={style}>
        kept {verify.kept} - corrected {verify.corrected} - dropped {verify.dropped} - unresolved {verify.unresolved_after}
        {verify.passed ? " - PASS" : " - FAIL"}
      </p>
      <ul className="mt-3 space-y-1 text-xs text-ink-muted">
        {verify.verdicts.filter((v) => v.action !== "kept").slice(0, 4).map((v) => (
          <li key={v.evidence_id} className="font-mono">
            {v.evidence_id} {v.action}: {v.reason}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-ink-muted">
        Every quote is re-checked against its source record before a clinician sees it. Nothing unverified is accepted.
      </p>
    </section>
  );
}

function Pricing(): React.JSX.Element {
  return (
    <section aria-labelledby="pricing-heading" className="mx-auto mt-8 max-w-3xl px-4 pb-16 sm:px-6">
      <h2 id="pricing-heading" className="text-base font-semibold text-ink">Plans</h2>
      <p className="mt-1 text-xs text-ink-muted">
        Indicative, not a checkout. Hospital purchases run through procurement (PO / invoice), so the paid tiers are contact-only.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {TIERS.map((tier) => (
          <article key={tier.name} className="rounded-xl border border-line bg-surface p-4">
            <h3 className="text-sm font-semibold text-ink">{tier.name}</h3>
            <p className="mt-1 font-mono text-lg text-ink">{tier.price}</p>
            <p className="mt-2 text-xs leading-relaxed text-ink-muted">{tier.detail}</p>
            {tier.price === "Free" ? (
              <a className="mt-3 inline-block text-xs font-semibold underline" href="https://github.com/Dirgha-AI/science">
                {tier.action}
              </a>
            ) : (
              <a className="mt-3 inline-block text-xs font-semibold underline" href="mailto:hello@dirgha.ai?subject=Sancho%20pilot">
                {tier.action}
              </a>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

export function ShowcasePage(): React.JSX.Element {
  return (
    <main>
      <header className="mx-auto max-w-3xl px-4 pt-6 sm:px-6">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          Open showcase - no login - synthetic data only
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-ink">Sancho developer showcase</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-muted">
          The same read-only developer shell, sessions and traces a Dirgha engineer sees, running on
          synthetic fixture data in your browser. No account, no server work.
        </p>
      </header>
      <p className="mx-auto max-w-3xl px-4 pt-4 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-muted sm:px-6">
        {SYNTHETIC_SNAPSHOT_LABEL} - demo data, not live.
      </p>
      <DeveloperShell
        role="developer"
        snapshot={SYNTHETIC_DEVELOPER_SNAPSHOT}
        events={SYNTHETIC_TRACE_EVENTS}
        traceSessionId={SHOWCASE_SESSION.sessionId()}
        caseRefHash={SYNTHETIC_CASE_REF_HASH}
      />
      <VerifierPanel />
      <Pricing />
    </main>
  );
}
