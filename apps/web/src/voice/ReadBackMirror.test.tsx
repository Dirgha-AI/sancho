import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { CATALOGS } from "@/i18n/catalogs";
import { resolveString } from "@/i18n/resolve";
import {
  MAX_READBACK_RETRIES,
  decideReadBack,
  highRiskTokens,
  needsReadBackClinicianReview,
  shouldShowReadBackMirror,
  splitHighRiskTranscript,
  type ReadBackAnswerLike,
} from "@/intake/readback";
import { ReadBackClinicianReview, ReadBackMirror, type ReadBackMirrorLabels } from "./ReadBackMirror";

const LABELS: ReadBackMirrorLabels = {
  title: "You said:",
  confirm: "Yes, that's what I said",
  retry: "Didn't catch - say again",
  unsure: "Not sure",
  checkMedicines: "Check medicine names",
  mayStillMishear: "I may still have misheard something, so please check carefully.",
};

function spokenAnswer(overrides: Partial<ReadBackAnswerLike> = {}): ReadBackAnswerLike {
  return { inputMode: "voice", transcriptStatus: "done", transcriptOriginal: "mujhe khansi hai", readBackStatus: "pending", ...overrides };
}

function buttons(html: string): string[] {
  return html.match(/<button[\s\S]*?<\/button>/g) ?? [];
}

function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("read-back decision (ternary, never a number)", () => {
  it("confirm posts the answer as heard at any retry count", () => {
    expect(decideReadBack(0, "confirm")).toEqual({ outcome: "confirmed", retriesUsed: 0 });
    expect(decideReadBack(2, "confirm")).toEqual({ outcome: "confirmed", retriesUsed: 2 });
  });

  it("didn't-catch re-prompts up to the retry budget, then goes to clinician review", () => {
    expect(MAX_READBACK_RETRIES).toBe(2);
    expect(decideReadBack(0, "retry")).toEqual({ outcome: "reprompt", retriesUsed: 1 });
    expect(decideReadBack(1, "retry")).toEqual({ outcome: "reprompt", retriesUsed: 2 });
    expect(decideReadBack(2, "retry")).toEqual({ outcome: "clinician_review", retriesUsed: 2, reason: "didnt_catch_after_retries" });
    expect(decideReadBack(3, "retry").outcome).toBe("clinician_review");
  });

  it("not-sure goes straight to clinician review with its own plain reason", () => {
    expect(decideReadBack(0, "unsure")).toEqual({ outcome: "clinician_review", retriesUsed: 0, reason: "not_sure" });
    expect(decideReadBack(1, "unsure")).toEqual({ outcome: "clinician_review", retriesUsed: 1, reason: "not_sure" });
  });
});

describe("read-back mirror visibility", () => {
  it("shows for a spoken answer with a final transcript", () => {
    expect(shouldShowReadBackMirror(spokenAnswer())).toBe(true);
    expect(shouldShowReadBackMirror(spokenAnswer({ readBackStatus: undefined }))).toBe(true);
  });

  it("never shows for tap answers, which are deterministic and bypass the mirror", () => {
    expect(shouldShowReadBackMirror(spokenAnswer({ inputMode: "button", transcriptStatus: "none", transcriptOriginal: undefined }))).toBe(false);
    expect(needsReadBackClinicianReview(spokenAnswer({ inputMode: "button", readBackStatus: "clinician_review" }))).toBe(false);
  });

  it("does not show while the transcript is waiting, failed, empty, or already resolved", () => {
    expect(shouldShowReadBackMirror(spokenAnswer({ transcriptStatus: "waiting" }))).toBe(false);
    expect(shouldShowReadBackMirror(spokenAnswer({ transcriptStatus: "failed", transcriptOriginal: undefined }))).toBe(false);
    expect(shouldShowReadBackMirror(spokenAnswer({ transcriptOriginal: "  " }))).toBe(false);
    expect(shouldShowReadBackMirror(spokenAnswer({ readBackStatus: "confirmed" }))).toBe(false);
    expect(shouldShowReadBackMirror(spokenAnswer({ readBackStatus: "clinician_review" }))).toBe(false);
    expect(shouldShowReadBackMirror(undefined)).toBe(false);
  });
});

describe("high-risk token highlighting (visual only)", () => {
  it("highlights a medicine name with its dose and keeps the transcript intact", () => {
    const transcript = "I take paracetamol 500 mg daily";
    const segments = splitHighRiskTranscript(transcript);
    expect(segments.map((segment) => segment.text).join("")).toBe(transcript);
    expect(segments.filter((segment) => segment.highRisk).map((segment) => segment.text.trim())).toEqual(["paracetamol 500 mg"]);
    expect(highRiskTokens(segments)).toEqual(["paracetamol 500 mg"]);
  });

  it("highlights bare numbers without inventing a medicine name", () => {
    const segments = splitHighRiskTranscript("since 3 days and fever 102");
    expect(highRiskTokens(segments)).toEqual(["3", "102"]);
  });

  it("honours provider entity spans by text and by offset", () => {
    const byText = splitHighRiskTranscript("mujhe thyroid ki dawai leni hai", [{ text: "thyroid", kind: "medicine" }]);
    expect(highRiskTokens(byText)).toEqual(["thyroid"]);
    const byOffset = splitHighRiskTranscript("mujhe thyroid ki dawai leni hai", [{ text: "dawai", start: 17, end: 22 }]);
    expect(byOffset.filter((segment) => segment.highRisk).map((segment) => segment.text)).toEqual(["dawai"]);
    expect(byOffset.map((segment) => segment.text).join("")).toBe("mujhe thyroid ki dawai leni hai");
  });

  it("highlights nothing in a transcript with no numbers, doses or spans", () => {
    expect(highRiskTokens(splitHighRiskTranscript("mujhe khansi hai"))).toEqual([]);
    expect(splitHighRiskTranscript("")).toEqual([]);
  });
});

describe("ReadBackMirror rendering", () => {
  const markup = renderToStaticMarkup(<ReadBackMirror transcript="I said paracetamol 500 mg" labels={LABELS} onChoice={() => undefined} />);

  it("renders the heard words under the You-said title", () => {
    expect(markup).toContain("data-readback-mirror");
    expect(markup).toContain("You said:");
    expect(markup).toContain("data-readback-transcript");
    expect(visibleText(markup)).toContain("I said paracetamol 500 mg");
  });

  it("offers exactly the three ternary choices, confirm first, each at least 56 px", () => {
    const found = buttons(markup);
    expect(found.map((button) => button.match(/data-readback-choice="([^"]+)"/)?.[1])).toEqual(["confirm", "retry", "unsure"]);
    expect(found.map((button) => button.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'").trim())).toEqual([LABELS.confirm, LABELS.retry, LABELS.unsure]);
    for (const button of found) {
      expect(button).toContain('type="button"');
      expect(button).toContain("min-h-14");
      expect(button).toContain("min-w-14");
    }
  });

  it("marks medicine/dose tokens and shows the check-medicine-names line", () => {
    expect(markup).toContain("data-high-risk-token");
    expect(markup).toContain("data-readback-check");
    expect(visibleText(markup)).toContain("Check medicine names: paracetamol 500 mg");
    expect(visibleText(markup)).toContain("I may still have misheard");
  });

  it("shows entity spans in the check line when a provider supplies them", () => {
    const html = renderToStaticMarkup(
      <ReadBackMirror transcript="mujhe thyroid ki dawai" entitySpans={[{ text: "thyroid", kind: "medicine" }]} labels={LABELS} onChoice={() => undefined} />,
    );
    expect(html).toContain("data-high-risk-token");
    expect(visibleText(html)).toContain("Check medicine names: thyroid");
  });

  it("shows no check line when nothing high-risk was found", () => {
    const html = renderToStaticMarkup(<ReadBackMirror transcript="mujhe khansi hai" labels={LABELS} onChoice={() => undefined} />);
    expect(html).not.toContain("data-readback-check");
    expect(html).not.toContain("data-high-risk-token");
  });

  it("never shows a score of any kind to the patient", () => {
    const text = visibleText(markup);
    expect(text).not.toMatch(/confidence|probability|score/i);
    expect(text).not.toMatch(/\d+\s*%/);
    const source = readFileSync(resolve(__dirname, "ReadBackMirror.tsx"), "utf8");
    expect(source.toLowerCase()).not.toContain("confidence");
    const logic = readFileSync(resolve(__dirname, "../intake/readback.ts"), "utf8");
    expect(logic.toLowerCase()).not.toContain("confidence");
  });
});

describe("ReadBackClinicianReview panel", () => {
  const labels = {
    title: "Saved for your care team",
    reasonNotSure: "You said you were not sure about this, so your clinician will check it.",
    reasonDidntCatch: "We could not confirm what you said after trying twice, so your clinician will check it.",
    continueLabel: "Continue",
  };

  it("shows the plain didn't-catch reason after the retries are exhausted", () => {
    const html = renderToStaticMarkup(<ReadBackClinicianReview reason="didnt_catch_after_retries" labels={labels} onContinue={() => undefined} />);
    expect(html).toContain('data-readback-clinician-review');
    expect(html).toContain('data-reason="didnt_catch_after_retries"');
    expect(visibleText(html)).toContain(labels.reasonDidntCatch);
    const found = buttons(html);
    expect(found).toHaveLength(1);
    expect(found[0]!).toContain("min-h-14");
    expect(found[0]!).toContain('data-readback-continue');
  });

  it("shows the plain not-sure reason", () => {
    const html = renderToStaticMarkup(<ReadBackClinicianReview reason="not_sure" labels={labels} onContinue={() => undefined} />);
    expect(html).toContain('data-reason="not_sure"');
    expect(visibleText(html)).toContain(labels.reasonNotSure);
  });
});

describe("readback catalog", () => {
  const keys = [
    "readback.title",
    "readback.confirm",
    "readback.retry",
    "readback.checkMedicines",
    "readback.mayStillMishear",
    "readback.clinicianReviewTitle",
    "readback.reasonNotSure",
    "readback.reasonDidntCatch",
  ];

  it("has machine_draft en and hi text in every catalog key", () => {
    for (const key of keys) {
      expect(CATALOGS.get("en")?.[key]?.review).toBe("machine_draft");
      expect(CATALOGS.get("en")?.[key]?.text).not.toBe("");
      const hi = CATALOGS.get("hi")?.[key];
      expect(hi?.review).toBe("machine_draft");
      expect(hi?.text).not.toBe("");
    }
    expect(CATALOGS.get("en")?.["readback.title"]?.text).toBe("You said:");
    expect(CATALOGS.get("hi")?.["readback.confirm"]?.text).toContain("\u0939\u093e\u0901");
  });

  it("has machine_draft localized text in ta/ar instead of English stubs", () => {
    for (const key of keys) {
      for (const tag of ["ta", "ar"]) {
        const entry = CATALOGS.get(tag)?.[key];
        expect(entry?.review, `${tag}:${key}`).toBe("machine_draft");
        expect(entry?.text, `${tag}:${key}`).not.toBe("");
      }
    }
    const ta = lookupLanguage(bundledRegistry, "ta");
    const resolved = resolveString("readback.retry", ta, bundledRegistry, CATALOGS, () => undefined);
    expect(resolved.text).not.toBe("Didn't catch - say again");
    expect(resolved.source).toBe("active");
    expect(resolved.draft).toBe(true);
  });
});
