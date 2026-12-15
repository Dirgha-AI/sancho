import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MENU_SECTIONS } from "@/ui/MobileNav";
import { routePath } from "@/ui/routes";
import { DEFAULT_DEMO_CONSENT_ID } from "@/audio/tts";
import { RESEARCH_BRIEF_DEMO } from "./researchBrief";
import { ResearchPlanScreen, researchBriefGuard, summarySpeechOptions } from "./ResearchPlanScreen";

describe("Research plan reachability", () => {
  it("is listed in the mobile Menu, two taps from Home", () => {
    const names = MENU_SECTIONS.flatMap((section) => section.items.map((item) => item.name));
    expect(names).toContain("research");
    expect(routePath("research")).toBe("/research");
  });
});

describe("summarySpeechOptions", () => {
  it("passes the demo consent and the snapshot case to the speech request", () => {
    const options = summarySpeechOptions(RESEARCH_BRIEF_DEMO, "en", () => undefined);
    expect(options.consentId).toBe(DEFAULT_DEMO_CONSENT_ID);
    expect(options.caseId).toBe(RESEARCH_BRIEF_DEMO.snapshot.wouldLeave.caseReference);
    expect(options.text).toBe(RESEARCH_BRIEF_DEMO.summaryForPatient);
  });
});

describe("researchBriefGuard", () => {
  it("refuses create_research_brief while research consent is off", () => {
    const guard = researchBriefGuard(false);
    expect(guard.decision).toBe("refuse");
    expect(guard.reasons).toContain("research_consent_missing_or_declined");
  });

  it("holds the brief at clinician review (never allow) once consent is on", () => {
    const guard = researchBriefGuard(true);
    expect(guard.decision).toBe("clinician_review");
    expect(guard.reasons).toContain("model_draft_requires_clinician_review");
  });
});

describe("ResearchPlanScreen (consent off by default)", () => {
  const markup = renderToStaticMarkup(
    <ResearchPlanScreen text={(key) => key} languageTag="en" />,
  );

  it("shows the guard refusal and blocks the brief", () => {
    // Wave 0: raw guard codes stay out of patient-facing markup.
    expect(markup).not.toContain("research_consent_missing_or_declined");
    expect(markup).not.toContain("create_research_brief");
    expect(markup).toContain('data-testid="research-guard-decision"');
    expect(markup).toContain(">refuse<");
    // The brief body must not render while blocked.
    expect(markup).not.toContain("synthetic-t2d-001");
    expect(markup).not.toContain("Research synthesis - non-diagnostic");
  });

  it("shows the scrubbed snapshot and the never-leave list", () => {
    expect(markup).toContain("case_7f3a");
    // Labels now resolve through the catalog; the mock text() returns keys.
    expect(markup).toContain("research.notRecorded");
    expect(markup).toContain("medicine name removed");
    expect(markup).toContain("name");
    expect(markup).toContain("research.off");
  });

  it("shows the neutral duration, never the invented one", () => {
    expect(markup).not.toContain("about three months");
    expect(markup).toContain("for some time now - doctor will confirm duration");
  });

  it("labels the screen as a recorded synthetic replay", () => {
    expect(markup).toContain("REPLAY - recorded synthetic example");
  });

  it("keeps the research consent toggle unchecked by default", () => {
    expect(markup).toContain('type="checkbox"');
    expect(markup).not.toContain('checked=""');
  });

  it("shows the brief when tab-session research consent was already granted, with the guided demo button", () => {
    vi.stubGlobal("window", { sessionStorage: { getItem: () => "1" } });
    try {
      const restored = renderToStaticMarkup(<ResearchPlanScreen text={(key) => key} languageTag="en" />);
      expect(restored).not.toContain("research_consent_missing_or_declined");
      expect(restored).toContain("synthetic-t2d-001");
      expect(restored).toContain("research.playGuidedDemo");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the honest unavailable-board state for the replay fixture (no boardId, no fake board)", () => {
    expect(markup).toContain('data-testid="evidence-board-unavailable"');
    expect(markup).toContain("research.board.unavailableReplayTitle");
    expect(markup).toContain("research.board.step4Title");
  });
});

describe("ResearchPlanScreen (board wiring)", () => {
  it("renders a released board panel when the brief response carries a boardId", () => {
    const markup = renderToStaticMarkup(
      <ResearchPlanScreen
        text={(key) => key}
        languageTag="en"
        boardTier="clinician"
        brief={{
          status: "released",
          boardId: "board-lab-0123456789abcdef",
          claims: [
            {
              id: "claim-1",
              claim: "Structured review improved follow-up attendance in the fictional cohort.",
              grade: "B",
              status: "supported",
              citations: ["syn-trial-003"],
              counterexamples: ["Single fictional cohort."],
            },
          ],
        }}
      />,
    );
    expect(markup).toContain("Structured review improved follow-up attendance");
    expect(markup).toContain('data-testid="evidence-board-grade-distribution"');
    expect(markup).toContain('data-testid="evidence-board-stance-counts"');
    expect(markup).not.toContain('data-testid="evidence-board-unavailable"');
    expect(markup).not.toContain("<mark");
  });

  it("shows the withheld empty state, with no claims, for a withheld brief", () => {
    const markup = renderToStaticMarkup(
      <ResearchPlanScreen
        text={(key) => key}
        languageTag="en"
        brief={{
          status: "withheld_instability",
          claims: [
            {
              id: "claim-1",
              claim: "SECRETCLAIMTEXT must never render",
              grade: "A",
              status: "supported",
              citations: ["syn-trial-003"],
              counterexamples: [],
            },
          ],
        }}
      />,
    );
    expect(markup).toContain('data-testid="evidence-board-withheld"');
    expect(markup).not.toContain("SECRETCLAIMTEXT");
  });
});
