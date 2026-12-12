import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { ApproveMirrorPanel, type DisputeRecord } from "./ApproveMirrorPanel";

const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;
const LABEL = "Approve reminder tomorrow morning for Kamla. It starts at 8 in the morning.";
const NOW = 1_700_000_000_000;

function countOccurrences(markup: string, needle: string): number {
  return markup.split(needle).length - 1;
}

const base = {
  caseId: "case-1",
  caseVersion: "v1",
  actionLabel: LABEL,
  factId: "fact-9",
  text: enTexts,
  nowMs: NOW,
} as const;

describe("ApproveMirrorPanel", () => {
  it("idle: exact action shown, Approve starts the mirror, no confirm affordance yet", () => {
    const markup = renderToStaticMarkup(<ApproveMirrorPanel {...base} />);
    expect(markup).toContain(LABEL);
    expect(markup).toContain('data-state="idle"');
    expect(markup).toContain(">Approve<");
    expect(markup).toContain("0 of 2 parts");
    // No confirm path exists before an intent is spoken, let alone mirrored.
    expect(markup).not.toContain(">Confirm<");
    expect(markup).not.toContain("Confirm by voice");
    expect(markup).not.toContain("Mark fact wrong");
    expect(markup).not.toContain("Confirmed");
    expect(markup).not.toContain("%");
  });

  it("mirrored via played path: progress full, confirm armed, dispute available", () => {
    const markup = renderToStaticMarkup(<ApproveMirrorPanel {...base} initialMirroredVia="played" />);
    expect(markup).toContain('data-state="mirrored"');
    expect(markup).toContain('data-mirror-path="played"');
    expect(markup).toContain("2 of 2 parts");
    expect(markup).toContain(">Confirm<");
    expect(markup).toContain("Confirm by voice");
    expect(markup).toContain("Mark fact wrong");
    expect(countOccurrences(markup, 'disabled=""')).toBe(0);
    expect(markup).toContain("min-h-14");
    expect(markup).not.toContain("%");
  });

  it("mirrored via read path is recorded distinctly", () => {
    const markup = renderToStaticMarkup(<ApproveMirrorPanel {...base} initialMirroredVia="read" />);
    expect(markup).toContain('data-mirror-path="read"');
    expect(markup).not.toContain('data-mirror-path="played"');
  });

  it("dispute record shape is the stub contract (case, fact, clinician role, ISO time)", () => {
    // Render-level: the dispute action exists in the mirrored panel; the record
    // shape itself is pinned by the DisputeRecord type and built in the click
    // handler from the injected clock.
    const record: DisputeRecord = {
      caseId: "case-1",
      factId: "fact-9",
      byRole: "clinician",
      atISO: new Date(NOW).toISOString(),
    };
    expect(record).toEqual({
      caseId: "case-1",
      factId: "fact-9",
      byRole: "clinician",
      atISO: "2023-11-14T22:13:20.000Z",
    });
    const markup = renderToStaticMarkup(<ApproveMirrorPanel {...base} initialMirroredVia="played" />);
    expect(markup).toContain("Mark fact wrong");
  });
});
