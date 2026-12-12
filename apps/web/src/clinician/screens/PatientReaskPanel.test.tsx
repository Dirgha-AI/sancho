import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { deriveReaskItems, MemoryDisputeStore, fileDispute } from "../model/disputeStore";
import { PatientReaskPanel } from "./PatientReaskPanel";

const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;
const FACT = { id: "fact-1", originalText: "I stopped the tablet last week because of a cough." };

describe("PatientReaskPanel (PR3)", () => {
  it("renders only sent items with big plain answer buttons", () => {
    const store = new MemoryDisputeStore();
    const record = fileDispute(store, {
      caseId: "case-1",
      factId: "fact-1",
      byRole: "clinician",
      reasonText: "Did you stop the tablet last Tuesday?",
      atISO: "2026-12-13T10:00:00.000Z",
    });
    // Unsent: derivation is empty, so the patient panel shows nothing to answer.
    const unsent = renderToStaticMarkup(
      <PatientReaskPanel items={deriveReaskItems(store.listByCase("case-1"), [FACT])} text={enTexts} />,
    );
    expect(unsent).toContain("Nothing to check right now");
    expect(unsent).not.toContain("Did you stop the tablet");

    store.sendReask(record.id);
    const markup = renderToStaticMarkup(
      <PatientReaskPanel
        items={deriveReaskItems(store.listByCase("case-1"), [FACT])}
        text={enTexts}
        onAnswer={() => undefined}
        onVoiceAnswer={() => undefined}
      />,
    );
    expect(markup).toContain("Did you stop the tablet last Tuesday?");
    expect(markup).toContain("Yes, it is correct");
    expect(markup).toContain("Something changed");
    expect(markup).toContain("Answer by voice");
    expect(markup).toContain("min-h-14");
    expect(markup).not.toContain("%");
  });

  it("empty items render the plain empty line and no buttons", () => {
    const markup = renderToStaticMarkup(<PatientReaskPanel items={[]} text={enTexts} />);
    expect(markup).toContain('data-testid="reask-empty"');
    expect(markup).toContain("Nothing to check right now");
    expect(markup).not.toContain("<button");
  });

  it("voice stub button is absent when no onVoiceAnswer prop is wired", () => {
    const markup = renderToStaticMarkup(
      <PatientReaskPanel
        items={[{ disputeId: "d1", factId: "fact-1", questionText: "Is this still correct?", status: "reask_sent" }]}
        text={enTexts}
      />,
    );
    expect(markup).toContain("Is this still correct?");
    expect(markup).not.toContain("Answer by voice");
  });
});
