import { useEffect, useState } from "react";
import {
  defaultContributeOptIns,
  type ContributeOptIns,
  type ContributeTier,
} from "@sancho/core";
import { useStrings } from "../i18n/useStrings";
import "./strings";
import { PageHeader } from "../ui/PageHeader";
import { routePath } from "../ui/routes";
import type { FamilyClient } from "./client";

/**
 * Contribute screen (PR-3): three separate choices, each its own yes/no.
 * Turning one off confirms immediately in plain words. The "what we never
 * do" list is design copy marked as awaiting owner approval (design §1.5).
 */

const TIERS: readonly { readonly tier: ContributeTier; readonly titleKey: string; readonly descKey: string }[] = [
  { tier: "careResearch", titleKey: "contribute.care_research_title", descKey: "contribute.care_research_desc" },
  { tier: "screeningTest", titleKey: "contribute.screening_title", descKey: "contribute.screening_desc" },
  { tier: "familyCascadeInvite", titleKey: "contribute.cascade_title", descKey: "contribute.cascade_desc" },
];

const NEVER_DO_KEYS: readonly string[] = [
  "contribute.never_sell",
  "contribute.never_insurer",
  "contribute.never_send",
  "contribute.never_bundle",
  "contribute.never_ads",
  "contribute.never_voice",
];

export interface ContributeViewProps {
  readonly optIns: ContributeOptIns;
  readonly lastToggle: string | null;
  readonly lastValue: boolean | null;
  readonly onToggle: (tier: ContributeTier, value: boolean) => void;
  readonly busy: boolean;
}

export function ContributeView({ optIns, lastToggle, lastValue, onToggle, busy }: ContributeViewProps): React.JSX.Element {
  const { text } = useStrings();
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <PageHeader
        title={text("contribute.title")}
        description={text("contribute.intro")}
        back={routePath("settings")}
        backLabel={text("contribute.back_to_settings")}
      />

      <section aria-label={text("contribute.title")} className="grid gap-3">
        {TIERS.map(({ tier, titleKey, descKey }) => (
          <div key={tier} className="flex items-start justify-between gap-4 rounded-2xl border border-border bg-card p-4 shadow-soft">
            <div>
              <p className="font-medium">{text(titleKey)}</p>
              <p className="mt-1 text-sm text-muted-foreground">{text(descKey)}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={optIns[tier]}
              aria-label={text(titleKey)}
              disabled={busy}
              onClick={() => onToggle(tier, !optIns[tier])}
              className={`inline-flex min-h-11 min-w-16 shrink-0 items-center justify-center rounded-full border px-4 text-sm font-semibold ${
                optIns[tier]
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/50 bg-background text-ink hover:bg-muted"
              }`}
            >
              {optIns[tier] ? text("choice.yes") : text("choice.no")}
            </button>
          </div>
        ))}
        {lastToggle !== null && lastValue !== null ? (
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            {lastValue ? text("contribute.turned_on") : text("contribute.turned_off")}
          </p>
        ) : null}
      </section>

      <section aria-labelledby="contribute-never-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="contribute-never-heading" className="text-lg font-semibold">{text("contribute.never_do_title")}</h2>
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{text("contribute.never_do_marker")}</p>
        <ul className="grid gap-2 text-sm">
          {NEVER_DO_KEYS.map((key) => (
            <li key={key}>{text(key)}</li>
          ))}
        </ul>
      </section>
    </main>
  );
}

export function ContributeScreen({ client }: { client: FamilyClient }): React.JSX.Element {
  const { text } = useStrings();
  const [optIns, setOptIns] = useState<ContributeOptIns>(defaultContributeOptIns());
  const [loaded, setLoaded] = useState(false);
  const [lastToggle, setLastToggle] = useState<string | null>(null);
  const [lastValue, setLastValue] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void client
      .getOptIns()
      .then((current) => {
        if (!alive) return;
        setOptIns(current);
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoaded(true); // defaults (all off) remain the honest state
      });
    return () => {
      alive = false;
    };
  }, [client]);

  if (!loaded) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("contribute.loading")}
        </p>
      </main>
    );
  }

  return (
    <ContributeView
      optIns={optIns}
      lastToggle={lastToggle}
      lastValue={lastValue}
      busy={busy}
      onToggle={(tier, value) => {
        setBusy(true);
        void client
          .setOptIn(tier, value)
          .then((receipt) => {
            setOptIns(receipt.optIns);
            setLastToggle(receipt.toggle);
            setLastValue(receipt.value);
          })
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    />
  );
}
