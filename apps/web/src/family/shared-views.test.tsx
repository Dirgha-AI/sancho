import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConsultantEvidenceView, SharedSummaryView } from "./SharedViews";
import { ShareView } from "./ShareScreen";
import type { ConsultantEvidenceProjection, SharedSummaryProjection } from "./client";

const summary: SharedSummaryProjection = {
  kind: "summary",
  scope: "caregiver",
  patientWordsSummary: "Plain summary for the family.",
  timelineLabels: ["Visit booked", "Test done"],
  watchFors: ["New fever"],
  doctorQuestions: ["When should we return?"],
};

const evidence: ConsultantEvidenceProjection = {
  kind: "evidence",
  scope: "consultant",
  expiresAtISO: "2026-01-08T00:00:00.000Z",
  claims: [{ text: "Claim with support", spanDigest: "abc123def4567890", grade: "strong" }],
};

describe("SharedSummaryView", () => {
  it("renders plain summary sections and no evidence/digest material", () => {
    const markup = renderToStaticMarkup(<SharedSummaryView summary={summary} />);
    expect(markup).toContain("Plain summary for the family.");
    expect(markup).toContain("Visit booked");
    expect(markup).toContain("New fever");
    expect(markup).toContain("When should we return?");
    expect(markup).not.toContain("spanDigest");
    expect(markup).not.toContain("abc123def456");
  });
});

describe("ConsultantEvidenceView", () => {
  it("renders claims with grades, states days left, and has NO download/export control", () => {
    const markup = renderToStaticMarkup(
      <ConsultantEvidenceView evidence={evidence} nowISO="2026-01-02T00:00:00.000Z" />,
    );
    expect(markup).toContain("Claim with support");
    expect(markup).toContain("strong");
    expect(markup).toContain("Sharing ends in 6 days");
    expect(markup).not.toMatch(/download/i);
    expect(markup).not.toMatch(/export/i);
    expect(markup).not.toMatch(/<a[^>]+download/i);
    expect(markup).not.toContain("Plain summary");
  });

  it("uses the singular ICU plural arm for one day left", () => {
    const markup = renderToStaticMarkup(
      <ConsultantEvidenceView
        evidence={{ ...evidence, expiresAtISO: "2026-01-03T00:00:00.000Z" }}
        nowISO="2026-01-02T12:00:00.000Z"
      />,
    );
    expect(markup).toContain("Sharing ends in 1 day");
    expect(markup).not.toContain("Sharing ends in 1 days");
  });

  it("expired deep-link renders only the plain ended line (no claims, no reason)", () => {
    const markup = renderToStaticMarkup(
      <ConsultantEvidenceView evidence={evidence} nowISO="2026-01-08T00:00:00.000Z" />,
    );
    expect(markup).toContain("This sharing has ended");
    expect(markup).not.toContain("Claim with support");
    expect(markup).not.toContain("expired");
  });

  it("revoke-all button asks first with mirror-style confirm copy", () => {
    const base = {
      grants: [{
        id: "22222222-2222-4222-8222-222222222222",
        subjectId: "synthetic-patient",
        granteeId: "synthetic-caregiver",
        scope: "caregiver" as const,
        createdAtISO: "2026-01-01T00:00:00.000Z",
      }],
      whoViewed: [],
      nowISO: "2026-01-02T00:00:00.000Z",
      granteeName: "",
      onGranteeNameChange: () => undefined,
      scope: "caregiver" as const,
      onScopeChange: () => undefined,
      onCreate: () => undefined,
      confirmingRevokeId: null,
      onAskRevoke: () => undefined,
      onCancelRevoke: () => undefined,
      onConfirmRevoke: () => undefined,
      onRevokeAll: () => undefined,
      onAskRevokeAll: () => undefined,
      onCancelRevokeAll: () => undefined,
      busy: false,
    };
    const calm = renderToStaticMarkup(<ShareView {...base} confirmingRevokeAll={false} />);
    expect(calm).toContain("Stop sharing with everyone");
    expect(calm).not.toContain("Stop sharing with everyone?");
    const armed = renderToStaticMarkup(<ShareView {...base} confirmingRevokeAll />);
    expect(armed).toContain("Stop sharing with everyone?");
    expect(armed).toContain("They may already have seen what was on their screen");
    expect(armed).toContain("Keep sharing");
  });

  it("no % or jargon in rendered shared views", () => {
    const markup = [
      renderToStaticMarkup(<SharedSummaryView summary={summary} />),
      renderToStaticMarkup(<ConsultantEvidenceView evidence={evidence} nowISO="2026-01-02T00:00:00.000Z" />),
    ].join("\n");
    expect(markup).not.toContain("%");
    expect(markup).not.toMatch(/\bgrant\b/i);
    expect(markup).not.toMatch(/\bscope\b/i);
    expect(markup).not.toMatch(/\btoken\b/i);
  });
});
