import { renderToStaticMarkup } from "react-dom/server";
import type { ConsentRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { PrivacyNoticeView } from "./PrivacyNoticeView";
import { NOTICE_GRIEVANCE, NOTICE_VERSION, createNoticeSnapshot } from "./notice";

const NOW = "2026-12-19T10:00:00.000Z";
const T0 = "2026-12-18T09:00:00.000Z";

function record(overrides: Partial<ConsentRecord> = {}): ConsentRecord {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    kind: "microphone",
    granted: true,
    recordedAtISO: T0,
    language: "en",
    textVersion: NOTICE_VERSION,
    ...overrides,
  };
}

function render(consents: readonly ConsentRecord[], noticeLanguage = "en"): string {
  return renderToStaticMarkup(
    <PrivacyNoticeView
      appLanguage="en"
      noticeLanguage={noticeLanguage}
      onNoticeLanguageChange={() => undefined}
      snapshot={createNoticeSnapshot(noticeLanguage, new Date(NOW))}
      consents={consents}
      nowISO={NOW}
      onSetConsent={() => undefined}
      onExportHistory={() => undefined}
      onDownloadNotice={() => undefined}
    />,
  );
}

describe("standalone privacy notice view", () => {
  it("renders the notice, itemised data, rights, withdrawal and offline copy", () => {
    const markup = render([]);
    expect(markup).toContain("Privacy notice");
    expect(markup).toContain(NOTICE_VERSION);
    expect(markup).toContain("What we collect and why");
    expect(markup).toContain("Your rights");
    expect(markup).toContain("Withdrawing a permission");
    expect(markup).toContain("Turning a permission off takes the same one tap as turning it on.");
    expect(markup).toContain('data-testid="notice-offline"');
    expect(markup).toContain("stays readable offline");
    expect(markup).toContain("not a certification");
    expect(markup).toContain("legal review");
  });

  it("renders DPO and grievance contact link and owner-set note", () => {
    const markup = render([]);
    expect(markup).toContain("Grievance and Data Protection Officer (DPO)");
    expect(markup).toContain(NOTICE_GRIEVANCE.role);
    expect(markup).toContain(`href="${NOTICE_GRIEVANCE.href}"`);
    expect(markup).toContain(NOTICE_GRIEVANCE.email);
    expect(markup).toContain("OWNER-SET");
    expect(markup).toContain("owner/legal to confirm");
  });

  it("offers all 22 Eighth Schedule language options and labels fallback honestly", () => {
    const markup = render([], "ta");
    expect((markup.match(/<option /g) ?? []).length).toBe(22);
    expect(markup).toContain("தமிழ்");
    expect(markup).toContain("Tamil");
    expect(markup).toContain("Showing English");
    expect(markup).toContain("reviewed Tamil translation is not available yet");
  });

  it("gives withdrawal the same single tap as granting for every permission", () => {
    const markup = render([record({ kind: "microphone", granted: true }), record({ id: "10000000-0000-4000-8000-000000000002", kind: "camera", granted: false })]);
    const micButton = markup.match(/<button[^>]*data-consent-toggle="microphone"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    const cameraButton = markup.match(/<button[^>]*data-consent-toggle="camera"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(micButton).toContain('aria-label="Turn off microphone"');
    expect(micButton).toContain('aria-pressed="true"');
    expect(micButton).toContain("Turn off");
    expect(cameraButton).toContain('aria-label="Allow camera"');
    expect(cameraButton).toContain('aria-pressed="false"');
    expect(cameraButton).toContain("Allow");
    // Both directions use one direct button — no dialog or details wrapper between the user and the change.
    expect(markup).not.toContain("<details");
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain("Are you sure");
    expect(markup).toContain('data-consent-status="microphone">Allowed');
    expect(markup).toContain('data-consent-status="camera">Not allowed');
  });

  it("renders consent history and export control without leaking extra PHI", () => {
    const polluted = {
      ...record({ kind: "cloud_processing", cloudProvider: "DEMO_MODE" }),
      patientName: "SYNTH-PATIENT-NAME",
      phone: "SYNTH-PHONE-9876543210",
      transcript: "SYNTH-TRANSCRIPT",
    } as unknown as ConsentRecord;
    const markup = render([polluted]);
    expect(markup).toContain("Consent history");
    expect(markup).toContain("Export consent history");
    expect(markup).toContain("sending to the clinic computer");
    expect(markup).toContain(NOTICE_VERSION);
    expect(markup).not.toContain("SYNTH-");
  });

  it("renders the retention policy surface with owner-set windows", () => {
    const markup = render([]);
    expect(markup).toContain("Retention policy");
    expect(markup).toContain("retention-v1-proposed");
    expect(markup).toContain("Audio");
    expect(markup).toContain("30 days");
    expect(markup).toContain("Receipt");
    expect(markup).toContain("2555 days");
    expect(markup).toContain("owner-set proposals");
  });
});
