import { useEffect, useState } from "react";
import {
  grantStatus,
  type GrantStatus,
  type ShareGrant,
  type ShareScope,
  type WhoViewedEntry,
} from "@sancho/core";
import { useStrings } from "../i18n/useStrings";
import "./strings";
import { Button } from "../ui/button";
import { PageHeader } from "../ui/PageHeader";
import { routePath } from "../ui/routes";
import type { FamilyClient } from "./client";

/**
 * Share screen (PR-3): create a scoped sharing permission, see who it was
 * shared with, stop sharing (with a confirm step), and see who viewed.
 * Patient words only — scopes are described by what the person can see.
 */

const SCOPES: readonly ShareScope[] = ["caregiver", "friend", "consultant"];

export interface ShareViewProps {
  readonly grants: readonly ShareGrant[];
  readonly whoViewed: readonly WhoViewedEntry[];
  readonly nowISO: string;
  readonly granteeName: string;
  readonly onGranteeNameChange: (value: string) => void;
  readonly scope: ShareScope;
  readonly onScopeChange: (scope: ShareScope) => void;
  readonly onCreate: () => void;
  readonly confirmingRevokeId: string | null;
  readonly onAskRevoke: (grantId: string) => void;
  readonly onCancelRevoke: () => void;
  readonly onConfirmRevoke: (grantId: string) => void;
  /** PR-5 emergency revoke-all (optional for fixture views). */
  readonly onRevokeAll?: () => void;
  readonly confirmingRevokeAll?: boolean;
  readonly onAskRevokeAll?: () => void;
  readonly onCancelRevokeAll?: () => void;
  readonly busy: boolean;
}

function scopeLabelKey(scope: ShareScope): string {
  return `share.scope_${scope}_title`;
}

export function ShareView({
  grants,
  whoViewed,
  nowISO,
  granteeName,
  onGranteeNameChange,
  scope,
  onScopeChange,
  onCreate,
  confirmingRevokeId,
  onAskRevoke,
  onCancelRevoke,
  onConfirmRevoke,
  onRevokeAll,
  confirmingRevokeAll = false,
  onAskRevokeAll,
  onCancelRevokeAll,
  busy,
}: ShareViewProps): React.JSX.Element {
  const { language, text } = useStrings();
  const locale = language.bcp47 === "hi" || language.bcp47 === "hi-Latn" ? "hi-IN" : "en-IN";
  const formatDate = (iso: string): string => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(date);
  };
  const statusKey = (status: GrantStatus): string => `share.status_${status}`;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <PageHeader
        title={text("share.title")}
        description={text("share.intro")}
        back={routePath("settings")}
        backLabel={text("share.back_to_settings")}
      />

      <section aria-labelledby="share-create-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <div className="grid gap-2" role="radiogroup" aria-label={text("share.title")}>
          {SCOPES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              role="radio"
              aria-checked={candidate === scope}
              onClick={() => onScopeChange(candidate)}
              className={`min-h-12 rounded-xl border px-4 py-3 text-left ${
                candidate === scope
                  ? "border-primary bg-primary/10 text-ink"
                  : "border-border/50 bg-background text-ink hover:bg-muted"
              }`}
            >
              <span className="block font-medium">{text(`share.scope_${candidate}_title`)}</span>
              <span className="block text-sm text-muted-foreground">{text(`share.scope_${candidate}_desc`)}</span>
            </button>
          ))}
        </div>
        <label className="grid gap-2 text-sm font-medium">
          {text("share.who_label")}
          <input
            value={granteeName}
            onChange={(event) => onGranteeNameChange(event.target.value)}
            className="min-h-12 rounded-lg border border-border bg-background px-3 text-base"
          />
        </label>
        <Button onClick={onCreate} disabled={busy || granteeName.trim() === ""} className="min-h-12 justify-start">
          {text("share.create_button")}
        </Button>
      </section>

      <section aria-labelledby="share-active-heading" className="grid gap-3">
        <h2 id="share-active-heading" className="text-lg font-semibold">{text("share.active_title")}</h2>
        {grants.length === 0 ? (
          <p className="text-sm text-muted-foreground">{text("share.active_none")}</p>
        ) : (
          <ul className="grid gap-3">
            {grants.map((grant) => {
              const status = grantStatus(grant, nowISO);
              const confirming = confirmingRevokeId === grant.id;
              return (
                <li key={grant.id} className="rounded-2xl border border-border bg-card p-4 shadow-soft">
                  <p className="font-medium">
                    {grant.granteeId}
                    <span className="text-muted-foreground"> · {text(scopeLabelKey(grant.scope))} · {text(statusKey(status))}</span>
                  </p>
                  {status === "active" && !confirming ? (
                    <Button variant="outline" onClick={() => onAskRevoke(grant.id)} className="mt-3 min-h-11">
                      {text("share.stop_button")}
                    </Button>
                  ) : null}
                  {confirming ? (
                    <div className="mt-3 grid gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3">
                      <p className="font-medium">{text("share.revoke_confirm_title")}</p>
                      <p className="text-sm">{text("share.revoke_confirm_body")}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="destructive" onClick={() => onConfirmRevoke(grant.id)} disabled={busy} className="min-h-11">
                          {text("share.stop_button")}
                        </Button>
                        <Button variant="ghost" onClick={onCancelRevoke} disabled={busy} className="min-h-11">
                          {text("share.keep_button")}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {onRevokeAll !== undefined && grants.length > 0 ? (
        <section className="grid gap-3">
          {!confirmingRevokeAll ? (
            <Button variant="outline" onClick={onAskRevokeAll} disabled={busy} className="min-h-11 justify-start">
              {text("share.revoke_all_button")}
            </Button>
          ) : (
            <div className="grid gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3">
              <p className="font-medium">{text("share.revoke_all_confirm_title")}</p>
              <p className="text-sm">{text("share.revoke_confirm_body")}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="destructive" onClick={onRevokeAll} disabled={busy} className="min-h-11">
                  {text("share.revoke_all_button")}
                </Button>
                <Button variant="ghost" onClick={onCancelRevokeAll} disabled={busy} className="min-h-11">
                  {text("share.keep_button")}
                </Button>
              </div>
            </div>
          )}
        </section>
      ) : null}

      <section aria-labelledby="share-who-heading" className="grid gap-3">
        <h2 id="share-who-heading" className="text-lg font-semibold">{text("share.who_viewed_title")}</h2>
        {whoViewed.length === 0 ? (
          <p className="text-sm text-muted-foreground">{text("share.who_viewed_empty")}</p>
        ) : (
          <ul className="grid gap-2">
            {whoViewed.map((entry, index) => (
              <li key={`${entry.viewerId}:${entry.atISO}:${index}`} className="rounded-xl border border-border/60 bg-card px-4 py-3 text-sm">
                {entry.viewerId} · {text(scopeLabelKey(entry.scope))} · {formatDate(entry.atISO)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

export function ShareScreen({ client }: { client: FamilyClient }): React.JSX.Element {
  const { text } = useStrings();
  const [grants, setGrants] = useState<readonly ShareGrant[]>([]);
  const [whoViewed, setWhoViewed] = useState<readonly WhoViewedEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [granteeName, setGranteeName] = useState("");
  const [scope, setScope] = useState<ShareScope>("caregiver");
  const [confirmingRevokeId, setConfirmingRevokeId] = useState<string | null>(null);
  const [confirmingRevokeAll, setConfirmingRevokeAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nowISO] = useState(() => new Date().toISOString());

  useEffect(() => {
    let alive = true;
    void Promise.all([client.listGrants(), client.listWhoViewed()])
      .then(([nextGrants, entries]) => {
        if (!alive) return;
        setGrants(nextGrants);
        setWhoViewed(entries);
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
          {text("share.load_error")}
        </p>
      </main>
    );
  }
  if (!loaded) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("share.loading")}
        </p>
      </main>
    );
  }

  return (
    <ShareView
      grants={grants}
      whoViewed={whoViewed}
      nowISO={nowISO}
      granteeName={granteeName}
      onGranteeNameChange={setGranteeName}
      scope={scope}
      onScopeChange={setScope}
      busy={busy}
      confirmingRevokeId={confirmingRevokeId}
      confirmingRevokeAll={confirmingRevokeAll}
      onAskRevokeAll={() => setConfirmingRevokeAll(true)}
      onCancelRevokeAll={() => setConfirmingRevokeAll(false)}
      onRevokeAll={() => {
        setBusy(true);
        void client
          .revokeAllGrants()
          .then(() => client.listGrants())
          .then((next) => {
            setGrants(next);
            setConfirmingRevokeAll(false);
          })
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
      onAskRevoke={setConfirmingRevokeId}
      onCancelRevoke={() => setConfirmingRevokeId(null)}
      onCreate={() => {
        setBusy(true);
        void client
          .createGrant({ granteeId: granteeName.trim(), scope })
          .then((grant) => {
            setGrants((current) => [...current, grant]);
            setGranteeName("");
          })
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
      onConfirmRevoke={(grantId) => {
        setBusy(true);
        void client
          .revokeGrant(grantId)
          .then((revoked) => {
            setGrants((current) => current.map((grant) => (grant.id === revoked.id ? revoked : grant)));
            setConfirmingRevokeId(null);
          })
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    />
  );
}
