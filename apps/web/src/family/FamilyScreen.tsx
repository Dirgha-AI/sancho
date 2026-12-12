import { useEffect, useState } from "react";
import type { FamilyMember, FamilyRelation } from "@sancho/core";
import { useStrings } from "../i18n/useStrings";
import "./strings";
import { Button } from "../ui/button";
import { PageHeader } from "../ui/PageHeader";
import { routePath } from "../ui/routes";
import type { FamilyClient } from "./client";

/**
 * Family screen (PR-3, patient face, calm surface): roster of people, each a
 * separate subject with their own private record. Adding a member shares
 * nothing by itself — sharing is a separate choice on the Share screen.
 */

const RELATIONS: readonly FamilyRelation[] = [
  "spouse",
  "parent",
  "child",
  "sibling",
  "friend-as-family",
  "other",
];

/** Catalog keys cannot contain hyphens; the friend-as-family relation maps to an underscore segment. */
function relationKey(relation: FamilyRelation): string {
  return `family.relation_${relation.replaceAll("-", "_")}`;
}

export interface FamilyViewProps {
  readonly members: readonly FamilyMember[];
  /** Stub prop (PR-3): per-member short voice-summary line when available upstream. */
  readonly voiceSummaries?: Readonly<Record<string, string>>;
  readonly name: string;
  readonly onNameChange: (value: string) => void;
  readonly relation: FamilyRelation;
  readonly onRelationChange: (relation: FamilyRelation) => void;
  readonly onAdd: () => void;
  readonly busy: boolean;
}

export function FamilyView({
  members,
  voiceSummaries,
  name,
  onNameChange,
  relation,
  onRelationChange,
  onAdd,
  busy,
}: FamilyViewProps): React.JSX.Element {
  const { text } = useStrings();
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <PageHeader
        title={text("family.title")}
        description={text("family.explainer")}
        back={routePath("settings")}
        backLabel={text("family.back_to_settings")}
      />

      <section aria-label={text("family.title")} className="grid gap-3">
        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">{text("family.empty")}</p>
        ) : (
          <ul className="grid gap-3">
            {members.map((member) => (
              <li key={member.id} className="rounded-2xl border border-border bg-card p-4 shadow-soft">
                <p className="font-medium">
                  {member.displayName}
                  <span className="text-muted-foreground"> · {text(relationKey(member.relation))}</span>
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {voiceSummaries?.[member.id] ?? text("family.voice_summary_pending")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="family-add-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="family-add-heading" className="text-lg font-semibold">{text("family.add_title")}</h2>
        <label className="grid gap-2 text-sm font-medium">
          {text("family.name_label")}
          <input
            value={name}
            onChange={(event) => onNameChange(event.target.value)}
            className="min-h-12 rounded-lg border border-border bg-background px-3 text-base"
          />
        </label>
        <div className="grid gap-2">
          <p className="text-sm font-medium">{text("family.relation_label")}</p>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={text("family.relation_label")}>
            {RELATIONS.map((candidate) => (
              <button
                key={candidate}
                type="button"
                role="radio"
                aria-checked={candidate === relation}
                onClick={() => onRelationChange(candidate)}
                className={`inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium ${
                  candidate === relation
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/50 bg-background text-ink hover:bg-muted"
                }`}
              >
                {text(relationKey(candidate))}
              </button>
            ))}
          </div>
        </div>
        <Button onClick={onAdd} disabled={busy || name.trim() === ""} className="min-h-12 justify-start">
          {text("family.add_button")}
        </Button>
      </section>
    </main>
  );
}

export function FamilyScreen({
  client,
  subjectIdForNewMember = "",
}: {
  client: FamilyClient;
  /** Host-supplied subject reference for the new member (never invented by the screen). */
  readonly subjectIdForNewMember?: string;
}): React.JSX.Element {
  const { text } = useStrings();
  const [members, setMembers] = useState<readonly FamilyMember[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<FamilyRelation>("spouse");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void client
      .getVault()
      .then((vault) => {
        if (!alive) return;
        setMembers(vault?.members ?? []);
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoadError(true);
      });
    return () => {
      alive = false;
    };
  }, [client]);

  if (loadError) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
          {text("family.load_error")}
        </p>
      </main>
    );
  }
  if (!loaded) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("family.loading")}
        </p>
      </main>
    );
  }

  return (
    <FamilyView
      members={members}
      name={name}
      onNameChange={setName}
      relation={relation}
      onRelationChange={setRelation}
      busy={busy}
      onAdd={() => {
        if (subjectIdForNewMember.trim() === "") return;
        setBusy(true);
        void client
          .addMember({ subjectId: subjectIdForNewMember, relation, displayName: name.trim() })
          .then(({ member }) => setMembers((current) => [...current, member]))
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    />
  );
}
