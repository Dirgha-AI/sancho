import type { CaseRecord } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEMO_INBOX_CASES } from "../model/demoCases";
import {
  OFFLINE_SNAPSHOT_KEY,
  buildOfflineSnapshot,
  buildWorkflowFixture,
  createSoapNote,
  initialTwoStepApproval,
  type OfflineSnapshot,
} from "../model/workflow";
import { DEMO_CASE } from "./ClinicianQueue";
import { ClinicianHome } from "./ClinicianHome";
import { CasePage } from "./ClinicianScreens";
import {
  ClinicianWorkflow,
  FactReviewPanel,
  OfflineSnapshotPanel,
  RoleInboxPanel,
  SchedulingPanel,
  SectionsPanel,
  SoapPanel,
  TwoStepApprovalPanel,
} from "./ClinicianWorkflow";

const NOW = "2026-12-19T12:00:00.000Z";

function twoFactCase(): CaseRecord {
  const second = {
    ...DEMO_CASE.facts[0]!,
    id: "20000000-0000-4000-8000-000000000002",
    key: "duration",
    value: "Two days",
    originalText: "Two days",
    evidenceRef: {
      answerId: "30000000-0000-4000-8000-000000000002",
      sourceMessageId: "msg-synthetic-2",
      span: { start: 6, end: 14, text: "Two days" },
    },
  };
  return { ...DEMO_CASE, transcriptOriginal: "Cough Two days", facts: [...DEMO_CASE.facts, second] };
}

function countOccurrences(markup: string, needle: string): number {
  return markup.split(needle).length - 1;
}

describe("ClinicianWorkflow screen", () => {
  it("renders per-fact controls, SOAP templates, orders/labs/meds, scheduling, two-step approval and handoff summary", () => {
    const record = twoFactCase();
    const markup = renderToStaticMarkup(
      <ClinicianWorkflow
        record={record}
        onRecordChange={() => undefined}
        nowISO={NOW}
        newAuditId={() => "60000000-0000-4000-8000-000000000001"}
      />,
    );
    expect(markup).toContain('data-testid="clinician-workflow"');
    expect(markup).toContain("Fact review");
    expect(markup).toContain('aria-label="Facts for review"');
    expect(markup).toContain("Confirm fact: symptom");
    expect(markup).toContain("Edit fact: symptom");
    expect(markup).toContain("Reject fact: symptom");
    expect(markup).toContain("Confirm fact: duration");
    expect(markup).toContain("Edit fact: duration");
    expect(markup).toContain("Reject fact: duration");
    expect(countOccurrences(markup, ">Confirm fact<")).toBe(2);
    expect(markup).toContain("These actions preserve the original evidence");
    expect(markup).toContain("SOAP note");
    expect(markup).toContain("Apply template");
    for (const label of ["Subjective", "Objective", "Assessment", "Plan"]) expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).toContain("Orders");
    expect(markup).toContain("Labs");
    expect(markup).toContain("Meds");
    expect(markup).toContain("Add item: Orders");
    expect(markup).toContain("Add item: Labs");
    expect(markup).toContain("Add item: Meds");
    expect(markup).toContain("Scheduling");
    expect(markup).toContain("Book slot");
    expect(markup).toContain("Two-step approval");
    expect(markup).toContain("Request approval");
    expect(markup).toContain("Second clinician sign-off");
    expect(markup).toContain("Cancel approval");
    expect(markup).toContain('data-testid="two-step-status"');
    expect(markup).toContain("Handoff summary");
    expect(markup).toContain('data-testid="handoff-summary"');
    expect(markup).not.toContain("%");
  });

  it("redacts structured identifiers in the rendered handoff summary", () => {
    const record: CaseRecord = {
      ...DEMO_CASE,
      transcriptOriginal: "Call +91 98765 43210 or synthetic@example.test",
    };
    const markup = renderToStaticMarkup(
      <ClinicianWorkflow record={record} onRecordChange={() => undefined} nowISO={NOW} />,
    );
    expect(markup).toContain("[PHONE]");
    expect(markup).toContain("[EMAIL]");
    expect(markup).not.toContain("98765 43210");
    expect(markup).not.toContain("synthetic@example.test");
    expect(markup).toContain("names and addresses are not covered");
  });

  it("keyboard-only controls are native focusable elements with aria labels and roles", () => {
    const markup = renderToStaticMarkup(
      <ClinicianWorkflowForTest />,
    );
    // No click handlers on non-interactive elements; every button is explicit type=button.
    expect(markup).not.toContain('role="button"');
    expect(markup).not.toContain('tabindex="-1"');
    expect(markup).toContain('type="button"');
    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-label="Filter by role"');
    expect(markup).toContain('aria-pressed="true"');
    // Focus rings are declared on inputs/buttons via utility classes.
    expect(markup).toContain("focus-visible:outline");
  });

  it("320px layout: uses min-w-0, wrapping text and responsive grids without fixed wide widths", () => {
    const markup = renderToStaticMarkup(<ClinicianWorkflow record={DEMO_CASE} onRecordChange={() => undefined} nowISO={NOW} />);
    expect(markup).toContain("min-w-0");
    expect(markup).toContain("break-words");
    expect(markup).toContain("sm:grid-cols-2");
    expect(markup).toContain("lg:grid-cols-2");
    expect(markup).toContain("overflow-x-auto");
    expect(markup).not.toMatch(/w-\[[4-9]\d\dpx\]/);
    expect(markup).not.toContain("min-w-[");
  });

  it("exposes each panel as a standalone component for per-fact edit/reject and scheduling/cancel states", () => {
    const factMarkup = renderToStaticMarkup(
      <FactReviewPanel record={DEMO_CASE} onRecordChange={() => undefined} nowISO={NOW} />,
    );
    expect(factMarkup).toContain('data-fact-id="20000000-0000-4000-8000-000000000001"');
    expect(factMarkup).toContain("<q data-evidence-quote=\"true\">Cough</q>");

    const soapMarkup = renderToStaticMarkup(
      <SoapPanel note={createSoapNote("respiratory")} onNoteChange={() => undefined} onSave={() => undefined} message={null} />,
    );
    expect(soapMarkup).toContain("Respiratory review");

    const sectionsMarkup = renderToStaticMarkup(
      <SectionsPanel entries={[]} onAdd={() => undefined} message={null} />,
    );
    expect(sectionsMarkup).toContain("No items yet.");

    const scheduleMarkup = renderToStaticMarkup(
      <SchedulingPanel slots={[]} onBook={() => undefined} message={null} />,
    );
    expect(scheduleMarkup).toContain('type="date"');
    expect(scheduleMarkup).toContain('type="time"');

    const approvalMarkup = renderToStaticMarkup(
      <TwoStepApprovalPanel
        approval={initialTwoStepApproval(DEMO_CASE.id)}
        onAction={() => undefined}
        message={null}
      />,
    );
    expect(approvalMarkup).toContain('data-status="draft"');
    expect(approvalMarkup).toContain("Requesting clinician id");
    expect(approvalMarkup).toContain("Second clinician id");
  });
});

function ClinicianWorkflowForTest(): React.JSX.Element {
  return (
    <div>
      <RoleInboxPanel items={buildWorkflowFixture(2, NOW)} nowISO={NOW} />
      <ClinicianWorkflow record={DEMO_CASE} onRecordChange={() => undefined} nowISO={NOW} />
    </div>
  );
}

describe("RoleInboxPanel", () => {
  it("renders a role filter group, aria-pressed state, handoff controls and no PHI", () => {
    const markup = renderToStaticMarkup(<RoleInboxPanel nowISO={NOW} />);
    expect(markup).toContain('data-testid="role-inbox"');
    expect(markup).toContain("Role inbox");
    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-label="Filter by role"');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain("Hand off to supervisor");
    expect(markup).toContain("aria-label=\"Hand off to supervisor: 10000000-0000-4000-8000-");
    expect(markup).not.toContain("transcript");
    expect(markup).not.toContain("%");
  });

  it("filters by role: supervisor inbox is empty until a case is handed off", () => {
    const clinician = renderToStaticMarkup(<RoleInboxPanel items={buildWorkflowFixture(2, NOW)} initialRole="clinician" nowISO={NOW} />);
    expect(clinician).toContain('data-queue-item="fixture-case-0001"');
    expect(clinician).toContain('data-queue-item="fixture-case-0002"');
    const supervisor = renderToStaticMarkup(<RoleInboxPanel items={buildWorkflowFixture(2, NOW)} initialRole="supervisor" nowISO={NOW} />);
    expect(supervisor).toContain("No cases in this role inbox.");
    expect(supervisor).not.toContain('data-queue-item=');
  });

  it("renders a 300-item queue fixture within the performance budget", () => {
    const fixture = buildWorkflowFixture(300, NOW);
    const started = performance.now();
    const markup = renderToStaticMarkup(<RoleInboxPanel items={fixture} nowISO={NOW} />);
    const elapsed = performance.now() - started;
    expect(countOccurrences(markup, "data-queue-item=")).toBe(300);
    expect(elapsed).toBeLessThan(1500);
  });
});

describe("offline read", () => {
  const snapshot: OfflineSnapshot = buildOfflineSnapshot(
    [
      {
        id: "fixture-offline-1",
        caseId: "fixture-offline-1",
        role: "clinician",
        status: "waiting",
        redFlagState: "unclear",
        createdAtISO: NOW,
        languageTag: "en",
        handoffNote: "Call +91 98765 43210",
      },
    ],
    NOW,
  );

  it("renders the offline snapshot panel with metadata and redacted notes", () => {
    const markup = renderToStaticMarkup(<OfflineSnapshotPanel snapshot={snapshot} />);
    expect(markup).toContain('data-testid="clinician-offline"');
    expect(markup).toContain("Offline snapshot");
    expect(markup).toContain("Showing the last saved queue snapshot");
    expect(markup).toContain('data-offline-item="fixture-offline-1"');
    expect(markup).toContain("[PHONE]");
    expect(markup).not.toContain("98765");
    const empty = renderToStaticMarkup(<OfflineSnapshotPanel snapshot={{ version: 1, savedAtISO: NOW, items: [] }} />);
    expect(empty).toContain("No saved snapshot available.");
  });

  it("ClinicianHome falls back to the offline snapshot instead of demo fixtures when the store fails", () => {
    const markup = renderToStaticMarkup(
      <ClinicianHome role="clinician" demoMode={false} initialStoreError offlineSnapshot={snapshot} nowISO={NOW} />,
    );
    expect(markup).toContain('data-testid="clinician-offline"');
    expect(markup).toContain('data-offline-item="fixture-offline-1"');
    expect(markup).not.toContain("Asha demo");
    expect(markup).not.toContain("Ravi demo");
    expect(markup).not.toContain('data-testid="clinician-inbox-error"');
    expect(markup).toContain("Call [PHONE]");
  });

  it("ClinicianHome keeps the plain error when no snapshot is saved", () => {
    const markup = renderToStaticMarkup(
      <ClinicianHome role="clinician" demoMode={false} initialStoreError nowISO={NOW} />,
    );
    expect(markup).toContain('data-testid="clinician-inbox-error"');
    expect(markup).not.toContain("Asha demo");
  });

  it("offline snapshot key is stable", () => {
    expect(OFFLINE_SNAPSHOT_KEY).toBe("sancho.clinician.offline.v1");
  });
});

describe("CasePage integration", () => {
  it("keeps existing case sections and labels workflow audit events", () => {
    const record: CaseRecord = {
      ...DEMO_CASE,
      auditEvents: [
        {
          id: "60000000-0000-4000-8000-000000000001",
          atISO: NOW,
          actorType: "clinician",
          actorId: "00000000-0000-4000-8000-000000000007",
          action: "soap_note_updated",
          caseId: DEMO_CASE.id,
          metadata: { filled_sections: 4 },
        },
        {
          id: "60000000-0000-4000-8000-000000000002",
          atISO: NOW,
          actorType: "clinician",
          actorId: "00000000-0000-4000-8000-000000000007",
          action: "approval_second_signed",
          caseId: DEMO_CASE.id,
          metadata: { two_step: true },
        },
      ],
    };
    const markup = renderToStaticMarkup(<CasePage record={record} onBack={() => undefined} />);
    expect(markup).toContain("Clinician evidence workspace");
    expect(markup).toContain("Structured prescription");
    expect(markup).toContain("Audit timeline");
    expect(markup).toContain("SOAP note updated");
    expect(markup).toContain("Second clinician sign-off recorded");
    expect(markup).toContain('data-testid="clinician-workflow"');
    expect(markup).toContain("Confirm fact: symptom");
  });

  it("inbox fixtures stay synthetic and role-gated", () => {
    const markup = renderToStaticMarkup(<ClinicianHome role="patient" nowISO={NOW} />);
    expect(markup).toContain('data-testid="clinician-denied"');
    expect(markup).not.toContain(DEMO_INBOX_CASES[0]!.name);
  });
});
