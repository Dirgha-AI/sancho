import type { ConsentRecord } from "@sancho/core";
import { CONSENT_KINDS, type ConsentKind } from "./consent";
import {
  consentHistory,
  consentMatrix,
  latestByKind,
  type ConsentStatus,
} from "./history";
import {
  EIGHTH_SCHEDULE_LANGUAGES,
  NOTICE_CONTENT,
  NOTICE_GRIEVANCE,
  NOTICE_PURPOSES,
  NOTICE_VERSION,
  resolveNoticeLanguage,
  type NoticeBasis,
  type NoticeSnapshot,
} from "./notice";
import {
  DATA_CLASSES,
  RETENTION_POLICIES,
  RETENTION_POLICY_VERSION,
  type DataClass,
  type LegalBasisLabel,
  type RetentionPurpose,
} from "./retention/retentionPolicy";
import { Button } from "../ui/button";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";

const KIND_LABELS: Readonly<Record<ConsentKind, string>> = {
  microphone: "microphone",
  camera: "camera",
  cloud_processing: "sending to the clinic computer",
};

const STATUS_LABELS: Readonly<Record<ConsentStatus, string>> = {
  granted: "Allowed",
  declined: "Not allowed",
  withdrawn: "Turned off",
  expired: "Expired",
  not_yet_granted: "Not active yet",
  invalid: "Record could not be checked",
};

const DATA_CLASS_LABELS: Readonly<Record<DataClass, string>> = {
  intake_text: "Intake text",
  transcript: "Transcript",
  audio: "Audio",
  evidence_map: "Evidence map",
  receipt: "Receipt",
};

const PURPOSE_LABELS: Readonly<Record<RetentionPurpose, string>> = {
  care_delivery: "Care delivery",
  safety_review: "Safety review",
  audit: "Audit",
};

const BASIS_LABELS: Readonly<Record<LegalBasisLabel, string>> = {
  consent: "Your consent",
  care_contract: "Care relationship",
  legal_obligation: "Legal obligation",
};

const NOTICE_BASIS_LABELS: Readonly<Record<NoticeBasis, string>> = {
  consent: "your consent",
  care_contract: "care relationship",
  legal_obligation: "legal obligation",
};

const NOTICE_PURPOSE_TITLES: Readonly<Record<string, string>> = Object.fromEntries(
  NOTICE_PURPOSES.map((purpose) => [purpose.id, purpose.title]),
);

export interface PrivacyNoticeViewProps {
  readonly appLanguage: string;
  readonly noticeLanguage: string;
  readonly onNoticeLanguageChange?: (tag: string) => void;
  readonly snapshot: NoticeSnapshot;
  readonly consents: readonly ConsentRecord[];
  readonly nowISO: string;
  readonly busy?: boolean;
  readonly message?: string;
  readonly onSetConsent?: (kind: ConsentKind, granted: boolean) => void;
  readonly onExportHistory?: () => void;
  readonly onDownloadNotice?: () => void;
}

function formatInstant(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function PrivacyNoticeView({
  appLanguage,
  noticeLanguage,
  onNoticeLanguageChange,
  snapshot,
  consents,
  nowISO,
  busy = false,
  message = "",
  onSetConsent,
  onExportHistory,
  onDownloadNotice,
}: PrivacyNoticeViewProps): React.JSX.Element {
  const isHindi = appLanguage === "hi" || appLanguage.startsWith("hi-");
  const resolution = resolveNoticeLanguage(noticeLanguage);
  const latest = latestByKind(consents);
  const matrix = consentMatrix(consents, nowISO);
  const history = consentHistory(consents, nowISO);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-primary">
            {isHindi ? "गोपनीयता · Privacy" : "Privacy · DPDP notice"}
          </p>
          <h1 className="font-display text-3xl font-semibold">
            {isHindi ? "गोपनीयता सूचना" : "Privacy notice"}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {NOTICE_CONTENT.summary}
          </p>
        </div>
        <Link href={routePath("settings")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          {isHindi ? "सेटिंग्स पर वापस" : "Back to settings"}
        </Link>
      </div>

      <section
        data-testid="privacy-notice"
        aria-labelledby="notice-draft-heading"
        className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft"
      >
        <h2 id="notice-draft-heading" className="text-xl font-semibold">
          {isHindi ? "सूचना संस्करण" : "Notice version"}
        </h2>
        <p role="note" className="rounded-xl border border-border/60 bg-muted/40 px-4 py-3 text-sm">
          {NOTICE_CONTENT.legalReviewNote}
        </p>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-medium text-muted-foreground">Version</dt>
            <dd data-testid="notice-version">{snapshot.noticeVersion}</dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Effective date</dt>
            <dd>{snapshot.effectiveDate}</dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Snapshot captured</dt>
            <dd>{formatInstant(snapshot.capturedAtISO)}</dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Snapshot digest</dt>
            <dd className="break-all font-mono text-xs" data-notice-digest={snapshot.digest}>
              {snapshot.digest}
            </dd>
          </div>
        </dl>
        <p data-testid="notice-offline" className="text-sm text-muted-foreground">
          This notice is stored in the app and stays readable offline. It does not load any content from the internet.
        </p>
        {onDownloadNotice ? (
          <div>
            <Button type="button" variant="outline" onClick={onDownloadNotice} disabled={busy} className="min-h-12">
              Save notice copy
            </Button>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="notice-language-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="notice-language-heading" className="text-xl font-semibold">
          Notice language (Eighth Schedule)
        </h2>
        <label className="grid gap-2 text-sm font-medium">
          Choose a notice language
          <select
            value={resolution.requestedLanguage}
            onChange={(event) => onNoticeLanguageChange?.(event.target.value)}
            aria-label="Notice language (Eighth Schedule)"
            className="min-h-12 min-w-0 max-w-full rounded-lg border border-input bg-background px-3 text-base"
          >
            {EIGHTH_SCHEDULE_LANGUAGES.map((entry) => (
              <option key={entry.bcp47} value={entry.bcp47}>
                {entry.nativeName} · {entry.englishName}
              </option>
            ))}
          </select>
        </label>
        <p className="text-sm text-muted-foreground" data-testid="notice-language-status">
          Showing {resolution.shownLanguage === "en" ? "English" : resolution.shownLanguage}. {resolution.note}
        </p>
      </section>

      <section aria-labelledby="notice-data-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="notice-data-heading" className="text-xl font-semibold">
          What we collect and why
        </h2>
        <ul className="grid gap-3">
          {NOTICE_CONTENT.dataItems.map((item) => (
            <li key={item.id} className="rounded-xl border border-border/60 px-4 py-3 text-sm">
              <p className="font-medium">{item.label}</p>
              <p className="mt-1 text-muted-foreground">
                Used for: {item.purposes.map((purpose) => NOTICE_PURPOSE_TITLES[purpose] ?? purpose).join(", ")}. Basis: {NOTICE_BASIS_LABELS[item.basis]}.
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="notice-purposes-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="notice-purposes-heading" className="text-xl font-semibold">
          Purposes
        </h2>
        <ul className="grid gap-2 text-sm">
          {NOTICE_CONTENT.purposes.map((purpose) => (
            <li key={purpose.id}>
              <span className="font-medium">{purpose.title}:</span> {purpose.description}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="notice-rights-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="notice-rights-heading" className="text-xl font-semibold">
          Your rights
        </h2>
        <ul className="grid gap-3 text-sm">
          {NOTICE_CONTENT.rights.map((right) => (
            <li key={right.id} className="rounded-xl border border-border/60 px-4 py-3">
              <p className="font-medium">{right.title}</p>
              <p className="mt-1 text-muted-foreground">{right.description}</p>
              <p className="mt-1 text-xs text-muted-foreground">Where: {right.where}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="notice-withdraw-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="notice-withdraw-heading" className="text-xl font-semibold">
          {NOTICE_CONTENT.withdrawal.title}
        </h2>
        <p className="text-sm text-muted-foreground">{NOTICE_CONTENT.withdrawal.description}</p>
        <p className="text-sm font-medium">{NOTICE_CONTENT.withdrawal.sameEaseStatement}</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          {NOTICE_CONTENT.withdrawal.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <ul className="grid gap-3">
          {CONSENT_KINDS.map((kind) => {
            const active = matrix[kind].usable;
            const label = KIND_LABELS[kind];
            const latestRecord = latest[kind];
            return (
              <li key={kind} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 px-4 py-3">
                <div className="grid gap-1 text-sm">
                  <span className="font-medium capitalize">{label}</span>
                  <span className="text-muted-foreground" data-consent-status={kind}>
                    {STATUS_LABELS[matrix[kind].status]}
                    {latestRecord?.recordedAtISO ? ` · ${formatInstant(latestRecord.recordedAtISO)}` : ""}
                  </span>
                </div>
                <Button
                  type="button"
                  variant={active ? "outline" : "default"}
                  aria-pressed={active}
                  aria-label={`${active ? "Turn off" : "Allow"} ${label}`}
                  data-consent-toggle={kind}
                  disabled={busy || onSetConsent === undefined}
                  onClick={() => onSetConsent?.(kind, !active)}
                  className="min-h-12 shrink-0"
                >
                  {active ? "Turn off" : "Allow"}
                </Button>
              </li>
            );
          })}
        </ul>
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{message}</p>
      </section>

      <section aria-labelledby="notice-history-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="notice-history-heading" className="text-xl font-semibold">
            Consent history
          </h2>
          {onExportHistory ? (
            <Button type="button" variant="outline" onClick={onExportHistory} disabled={busy} className="min-h-12">
              Export consent history
            </Button>
          ) : null}
        </div>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">No permission choices are recorded on this device yet.</p>
        ) : (
          <ul className="grid gap-2 text-sm">
            {history.map((entry) => (
              <li key={entry.record.id} className="rounded-xl border border-border/60 px-4 py-3">
                <span className="font-medium capitalize">{KIND_LABELS[entry.record.kind]}</span>
                {" · "}
                {STATUS_LABELS[entry.status]}
                {" · "}
                {formatInstant(entry.record.recordedAtISO)}
                {" · "}
                {entry.record.language}
                {entry.record.textVersion ? ` · ${entry.record.textVersion}` : ""}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          Export includes the notice snapshot above and only permission metadata — never transcripts, names or recordings.
        </p>
      </section>

      <section
        id="grievance"
        aria-labelledby="notice-grievance-heading"
        className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft"
      >
        <h2 id="notice-grievance-heading" className="text-xl font-semibold">
          Grievance and Data Protection Officer (DPO)
        </h2>
        <p className="text-sm">
          <span className="font-medium">{NOTICE_GRIEVANCE.role}</span>
        </p>
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="font-medium text-muted-foreground">Name</dt>
            <dd>{NOTICE_GRIEVANCE.name}</dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Contact</dt>
            <dd>
              <a
                href={NOTICE_GRIEVANCE.href}
                className="font-medium text-primary underline underline-offset-4"
                data-testid="dpo-grievance-link"
              >
                {NOTICE_GRIEVANCE.email}
              </a>
            </dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Response target</dt>
            <dd>{NOTICE_GRIEVANCE.responseTargetDays} days (owner/legal to confirm)</dd>
          </div>
        </dl>
        <p className="text-sm text-muted-foreground">{NOTICE_GRIEVANCE.note}</p>
        <p className="text-sm text-muted-foreground">{NOTICE_CONTENT.children}</p>
        <p className="text-sm text-muted-foreground">{NOTICE_CONTENT.breach}</p>
      </section>

      <section aria-labelledby="notice-retention-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="notice-retention-heading" className="text-xl font-semibold">
          Retention policy
        </h2>
        <p className="text-sm text-muted-foreground">
          Policy version {RETENTION_POLICY_VERSION}. Windows are owner-set proposals, not legal promises; the clinic owner must confirm them before go-live.
        </p>
        <ul className="grid gap-2 text-sm">
          {DATA_CLASSES.map((dataClass) => {
            const policy = RETENTION_POLICIES[dataClass];
            return (
              <li key={dataClass} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl border border-border/60 px-4 py-3">
                <span className="font-medium">{DATA_CLASS_LABELS[dataClass]}</span>
                <span className="text-muted-foreground">
                  {policy.retentionDays} days · {PURPOSE_LABELS[policy.purpose]} · {BASIS_LABELS[policy.legalBasis]}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted-foreground">
          Notice version {NOTICE_VERSION}. Delete all data or export your data from Settings.
        </p>
      </section>
    </main>
  );
}
