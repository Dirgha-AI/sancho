import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCaseBrief } from "../model/clinicianBrief";
import { BriefPlaybackController, type BriefSpeechProvider } from "../model/briefSpeech";
import { DEMO_INBOX_CASES } from "../model/demoCases";
import {
  MemoryDisputeStore,
  deriveReaskItems,
  fileDispute,
  openDisputeCounts,
  projectFactWithDisputes,
} from "../model/disputeStore";
import { reduceApproveMirror, makeApprovalIntent } from "../model/approveMirror";
import { ClinicianHome } from "./ClinicianHome";
import { PatientReaskPanel } from "./PatientReaskPanel";

const NOW_ISO = "2026-12-13T12:00:00.000Z";

class ResolveProvider implements BriefSpeechProvider {
  readonly calls: string[] = [];
  speak(text: string): Promise<void> {
    this.calls.push(text);
    return Promise.resolve();
  }
  stop(): void {}
}

function enText(key: string): string {
  // ClinicianHome resolves strings internally via useStrings (en default in tests).
  return key;
}

describe("ClinicianHome role gate", () => {
  it("patient role sees only the plain denied line — no counts, names, or fixture words", () => {
    const markup = renderToStaticMarkup(<ClinicianHome role="patient" nowISO={NOW_ISO} />);
    expect(markup).toContain('data-testid="clinician-denied"');
    expect(markup).toContain("This area is for clinicians.");
    expect(markup).not.toContain("Asha demo");
    expect(markup).not.toContain("Emergency 1");
    expect(markup).not.toContain("Play brief");
    expect(markup).not.toContain("chest pain");
  });

  it("live mode (demoMode=false) shows the store-loading state, never the static demo cases", () => {
    const markup = renderToStaticMarkup(<ClinicianHome role="clinician" demoMode={false} nowISO={NOW_ISO} />);
    expect(markup).toContain('data-testid="clinician-inbox-loading"');
    expect(markup).not.toContain("Asha demo");
    expect(markup).not.toContain("Emergency 1");
    expect(markup).not.toContain("Play brief");
  });

  it("an injected case source also reads from the store, not the demo fixtures", () => {
    const markup = renderToStaticMarkup(
      <ClinicianHome
        role="clinician"
        nowISO={NOW_ISO}
        caseSource={{
          listNeedsReview: async () => [],
          get: async () => undefined,
          save: async () => {},
        }}
      />,
    );
    expect(markup).toContain('data-testid="clinician-inbox-loading"');
    expect(markup).not.toContain("Asha demo");
  });

  it("clinician role renders the inbox with demo cases and a counts pill", () => {
    const markup = renderToStaticMarkup(<ClinicianHome role="clinician" nowISO={NOW_ISO} />);
    expect(markup).toContain("Emergency 1");
    expect(markup).toContain("Needs review 1");
    expect(markup).toContain("Routine 1");
    expect(markup).toContain("Asha demo");
    expect(markup).toContain("Ravi demo");
    expect(markup).toContain("Meena demo");
    expect(markup.split("Play brief").length - 1).toBe(3);
    expect(markup).not.toContain("%");
    void enText;
  });
});

describe("full loop integration (inbox modules + fakes, no clicks in static render)", () => {
  it("brief play -> mirror confirm -> dispute -> send reask -> patient answer -> resolved", async () => {
    const emergency = DEMO_INBOX_CASES.find((c) => c.id === "demo-emergency-1")!;
    const segments = buildCaseBrief(emergency);
    const provider = new ResolveProvider();
    const progress: [number, number][] = [];
    const controller = new BriefPlaybackController(provider, {
      onProgress: (part, total) => progress.push([part, total]),
    });
    await controller.playSegments(segments.map((s) => s.text), { lang: emergency.languageTag });
    expect(provider.calls).toEqual(segments.map((s) => s.text));
    expect(progress.at(-1)).toEqual([segments.length, segments.length]);
    expect(controller.state).toBe("done");

    // Approve intent -> mirror (read path) -> voice confirm.
    const t0 = 1_700_000_000_000;
    let machine = reduceApproveMirror(
      { status: "idle" },
      {
        type: "intentSpoken",
        intent: { caseId: emergency.id, caseVersion: emergency.version, actionLabel: `Approve reminder tomorrow morning for ${emergency.name}` },
        nowMs: t0,
      },
    ).state;
    machine = reduceApproveMirror(machine, { type: "mirrorCompleted", path: "read", nowMs: t0 + 1_000 }).state;
    const confirmed = reduceApproveMirror(machine, {
      type: "confirm",
      via: "voice",
      nowMs: t0 + 2_000,
      currentCaseVersion: emergency.version,
    });
    expect(confirmed.effect).toBe("confirmed");
    expect(confirmed.state).toMatchObject({ status: "confirmed", via: "voice", mirrorPath: "read" });
    expect(makeApprovalIntent({ caseId: emergency.id, caseVersion: emergency.version, actionLabel: "x" }, t0).caseId).toBe(emergency.id);

    // Dispute one fact, chip counts it, send re-ask, patient answers.
    const store = new MemoryDisputeStore();
    const factId = emergency.facts[0]!.id;
    const dispute = fileDispute(store, {
      caseId: emergency.id,
      factId,
      byRole: "clinician",
      reasonText: "Did breathing get harder today?",
      atISO: "2026-12-13T11:00:00.000Z",
    });
    expect(openDisputeCounts(store.listByCase(emergency.id))).toEqual({ [emergency.id]: 1 });
    const homeMarkup = renderToStaticMarkup(
      <ClinicianHome role="clinician" nowISO={NOW_ISO} disputeStore={store} speechProvider={provider} />,
    );
    expect(homeMarkup).toContain('data-testid="dispute-chip"');
    expect(homeMarkup).toContain("1 fact to re-check");

    store.sendReask(dispute.id);
    const items = deriveReaskItems(store.listByCase(emergency.id), DEMO_INBOX_CASES);
    const patientMarkup = renderToStaticMarkup(<PatientReaskPanel items={items} text={(k) => k} />);
    expect(patientMarkup).toContain("Did breathing get harder today?");

    store.recordPatientAnswer(dispute.id, { kind: "confirmed", atISO: "2026-12-13T11:30:00.000Z" });
    const projection = projectFactWithDisputes(
      { id: factId, originalText: emergency.transcriptOriginal },
      store.listByCase(emergency.id),
    );
    expect(projection.disputeStatus).toBe("confirmed_by_patient");
    expect(projection.originalWords).toBe(emergency.transcriptOriginal);
    expect(deriveReaskItems(store.listByCase(emergency.id), DEMO_INBOX_CASES)).toEqual([]);
  });
});
