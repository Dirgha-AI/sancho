import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { resolveString } from "@/i18n/resolve";
import { SRC_ROOT, readSourceFiles } from "@/ui/source-scan";
import { ChoiceCards } from "./ChoiceCards";
import { CLINICIAN_APPROVED_CONTENT_REQUIRED, SYNTHETIC_APPROVED_BRIEF, fixtureTexts } from "./fixture";
import { checkPlainText, findNumberFormatViolations, findPlainWordViolations } from "./guard";
import { TimelineBar } from "./TimelineBar";
import { validateApprovedBrief } from "./validate";
import { WatchForList } from "./WatchForList";
import { buildExplainerSegments } from "./segments";
import { ExplainerPlayer } from "./ExplainerPlayer";
import { buildApprovedDemoBrief, DEMO_CLINICIAN_APPROVAL } from "./fixture";
import { DemoExplainerEntryButton, ExplainerScreen } from "./ExplainerScreen";
import { PrescriptionForm } from "@/clinician/screens/ClinicianScreens";
import { DEMO_CASE } from "@/clinician/screens/ClinicianQueue";
import type { CaseSource } from "@/clinician/model/source";
import { SegmentQueue } from "./segmentQueue";
import { SpeechAbortedError, SpeechUnavailableError, WebSpeechProvider, type SpeechProvider } from "./speechProvider";

const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;

function cloneFixture(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(SYNTHETIC_APPROVED_BRIEF)) as Record<string, unknown>;
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return value as Record<string, unknown>[];
}

function countOccurrences(markup: string, needle: string): number {
  return markup.split(needle).length - 1;
}

describe("approved-brief validator (fail-closed)", () => {
  it("accepts the synthetic fixture", () => {
    const result = validateApprovedBrief(SYNTHETIC_APPROVED_BRIEF);
    expect(result.ok).toBe(true);
  });

  it("refuses a choice missing approval provenance", () => {
    const bad = cloneFixture();
    const choices = asRecordArray(bad["choices"]);
    delete choices[1]?.["approval"];
    const result = validateApprovedBrief(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toContainEqual(expect.objectContaining({ path: "choices[1].approval", code: "MISSING_PROVENANCE" }));
    }
  });

  it("refuses a meaning block missing approval provenance", () => {
    const bad = cloneFixture();
    delete (bad["meaning"] as Record<string, unknown>)["approval"];
    const result = validateApprovedBrief(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toContainEqual(expect.objectContaining({ path: "meaning.approval", code: "MISSING_PROVENANCE" }));
    }
  });

  it("refuses an unparseable approval timestamp", () => {
    const bad = cloneFixture();
    const watchFors = asRecordArray(bad["watchFors"]);
    (watchFors[0]!["approval"] as Record<string, unknown>)["approvedAtISO"] = "not-a-date";
    const result = validateApprovedBrief(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toContainEqual(expect.objectContaining({ path: "watchFors[0].approval.approvedAtISO", code: "INVALID_TIMESTAMP" }));
    }
  });

  it("refuses fewer than 2 and more than 3 choices", () => {
    const one = cloneFixture();
    one["choices"] = asRecordArray(one["choices"]).slice(0, 1);
    const oneResult = validateApprovedBrief(one);
    expect(oneResult.ok).toBe(false);
    if (!oneResult.ok) {
      expect(oneResult.issues).toContainEqual(expect.objectContaining({ path: "choices", code: "COUNT_OUT_OF_RANGE" }));
    }

    const four = cloneFixture();
    const choices = asRecordArray(four["choices"]);
    choices.push({ ...choices[0], label: "Choice C extra card" });
    choices.push({ ...choices[1], label: "Choice D extra card" });
    const fourResult = validateApprovedBrief(four);
    expect(fourResult.ok).toBe(false);
    if (!fourResult.ok) {
      expect(fourResult.issues).toContainEqual(expect.objectContaining({ path: "choices", code: "COUNT_OUT_OF_RANGE" }));
    }
  });

  it("refuses a timeline item with no time and a non-boolean done flag", () => {
    const bad = cloneFixture();
    const timeline = asRecordArray(bad["timeline"]);
    delete timeline[1]?.["whenISO"];
    delete timeline[1]?.["relativeLabel"];
    timeline[0]!["done"] = "yes";
    const result = validateApprovedBrief(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toContainEqual(expect.objectContaining({ path: "timeline[1]", code: "MISSING_TIME" }));
      expect(result.issues).toContainEqual(expect.objectContaining({ path: "timeline[0].done", code: "NOT_A_BOOLEAN" }));
    }
  });

  it("refuses banned plain words and percent numbers in clinical text", () => {
    const bad = cloneFixture();
    (bad["meaning"] as Record<string, unknown>)["text"] = "The diagnosis is hypertension.";
    const meaningResult = validateApprovedBrief(bad);
    expect(meaningResult.ok).toBe(false);
    if (!meaningResult.ok) {
      expect(meaningResult.issues).toContainEqual(expect.objectContaining({ path: "meaning.text", code: "PLAIN_WORD" }));
    }

    const badNumber = cloneFixture();
    const choices = asRecordArray(badNumber["choices"]);
    choices[0]!["benefit"] = "Helps 50% of people.";
    const numberResult = validateApprovedBrief(badNumber);
    expect(numberResult.ok).toBe(false);
    if (!numberResult.ok) {
      expect(numberResult.issues).toContainEqual(expect.objectContaining({ path: "choices[0].benefit", code: "NUMBER_FORMAT" }));
    }
  });
});

describe("plain-word and number-format guards", () => {
  it("passes every synthetic fixture string and every explainer catalog string", () => {
    for (const text of fixtureTexts(SYNTHETIC_APPROVED_BRIEF)) {
      expect(checkPlainText(text)).toEqual({ plainWords: [], numbers: [] });
    }
    const en = CATALOGS.get("en") ?? {};
    for (const [key, entry] of Object.entries(en)) {
      if (key.startsWith("explainer.")) {
        expect(checkPlainText(entry.text), key).toEqual({ plainWords: [], numbers: [] });
      }
    }
  });

  it("marks every clinical fixture string CLINICIAN-APPROVED-CONTENT-REQUIRED", () => {
    const marked = [
      ...SYNTHETIC_APPROVED_BRIEF.yourWords.map((line) => line.text),
      SYNTHETIC_APPROVED_BRIEF.meaning.text,
      ...SYNTHETIC_APPROVED_BRIEF.choices.flatMap((c) => [c.label, c.benefit, c.effort, c.watchouts]),
      ...SYNTHETIC_APPROVED_BRIEF.timeline.map((item) => item.label),
      ...SYNTHETIC_APPROVED_BRIEF.watchFors.map((line) => line.text),
      ...SYNTHETIC_APPROVED_BRIEF.doctorQuestions.map((line) => line.text),
    ];
    for (const text of marked) {
      expect(text).toContain(CLINICIAN_APPROVED_CONTENT_REQUIRED);
    }
  });

  it("catches planted jargon: plain terms and every number-format kind", () => {
    const planted = "diagnosis prognosis dose 10 mg hypertension hyperglycemia percentage 50% 2.5 times more likely";
    const plainTerms = findPlainWordViolations(planted).map((v) => v.term);
    expect(plainTerms).toContain("diagnosis");
    expect(plainTerms).toContain("prognosis");
    expect(plainTerms).toContain("dose");
    expect(plainTerms).toContain("mg");
    expect(plainTerms).toContain("hypertension");
    expect(plainTerms).toContain("hyperglycemia");
    expect(plainTerms).toContain("percentage");
    expect(plainTerms).toContain("%");

    const numberKinds = findNumberFormatViolations(planted).map((v) => v.kind);
    expect(numberKinds).toContain("percent-sign");
    expect(numberKinds).toContain("percent-word");
    expect(numberKinds).toContain("relative-risk");
    expect(numberKinds).toContain("decimal");
  });

  it("allows frequencies as 'X out of Y' in English and Hinglish words", () => {
    expect(checkPlainText("3 out of 10 people")).toEqual({ plainWords: [], numbers: [] });
    expect(checkPlainText("10 logo me se 3 logo ko")).toEqual({ plainWords: [], numbers: [] });
    expect(checkPlainText("In 7 days")).toEqual({ plainWords: [], numbers: [] });
  });
});

describe("static SVG renderers", () => {
  it("TimelineBar: one segment per item, done state, labels outside shapes, voice ids", () => {
    const markup = renderToStaticMarkup(<TimelineBar items={SYNTHETIC_APPROVED_BRIEF.timeline} text={enTexts} />);
    expect(countOccurrences(markup, "data-timeline-segment")).toBe(SYNTHETIC_APPROVED_BRIEF.timeline.length);
    expect(countOccurrences(markup, 'data-done="true"')).toBeGreaterThanOrEqual(1);
    for (const item of SYNTHETIC_APPROVED_BRIEF.timeline) {
      expect(markup).toContain(item.label);
    }
    expect(markup).toContain("Done");
    expect(markup).toContain("Not yet");
    expect(markup).toContain('data-voice-segment="timeline-0"');
    expect(markup).toContain('data-voice-segment="timeline-3"');
    expect(markup).toContain('data-explainer-icon="check"');
    expect(markup).toContain('data-explainer-icon="upcoming"');
    // Labels live in list text, not inside SVG shapes.
    expect(markup).not.toContain("<text");

    const six = [...SYNTHETIC_APPROVED_BRIEF.timeline, { ...SYNTHETIC_APPROVED_BRIEF.timeline[0]!, label: "Extra node" }, { ...SYNTHETIC_APPROVED_BRIEF.timeline[1]!, label: "Another extra node" }];
    const overflow = renderToStaticMarkup(<TimelineBar items={six} text={enTexts} />);
    expect(overflow).toContain('data-testid="explainer-holding"');
    expect(overflow).not.toContain("Extra node");
  });

  it("ChoiceCards: 2 cards with identical plain rows and PR2 voice ids", () => {
    const markup = renderToStaticMarkup(<ChoiceCards choices={SYNTHETIC_APPROVED_BRIEF.choices} text={enTexts} />);
    expect(countOccurrences(markup, "data-choice-index")).toBe(2);
    for (const choice of SYNTHETIC_APPROVED_BRIEF.choices) {
      expect(markup).toContain(choice.label);
      expect(markup).toContain(choice.benefit);
      expect(markup).toContain(choice.effort);
      expect(markup).toContain(choice.watchouts);
    }
    expect(markup).toContain("Good part");
    expect(markup).toContain("Daily work");
    expect(markup).toContain("Watch out");
    expect(markup).toContain('data-voice-segment="choices-0-benefit"');
    expect(markup).toContain('data-voice-segment="choices-1-watchouts"');
  });

  it("ChoiceCards overflow guard: 4 choices (and 1) fail closed to holding, no labels rendered", () => {
    const four = [...SYNTHETIC_APPROVED_BRIEF.choices, { ...SYNTHETIC_APPROVED_BRIEF.choices[0]!, label: "Choice C extra" }, { ...SYNTHETIC_APPROVED_BRIEF.choices[1]!, label: "Choice D extra card" }];
    const markup4 = renderToStaticMarkup(<ChoiceCards choices={four} text={enTexts} />);
    expect(markup4).toContain('data-testid="explainer-holding"');
    expect(markup4).not.toContain("Choice D extra card");
    expect(markup4).not.toContain(SYNTHETIC_APPROVED_BRIEF.choices[0]?.label ?? "");

    const markup1 = renderToStaticMarkup(<ChoiceCards choices={SYNTHETIC_APPROVED_BRIEF.choices.slice(0, 1)} text={enTexts} />);
    expect(markup1).toContain('data-testid="explainer-holding"');
  });

  it("WatchForList: big icon + plain line per item, empty fails closed", () => {
    const markup = renderToStaticMarkup(<WatchForList items={SYNTHETIC_APPROVED_BRIEF.watchFors} text={enTexts} />);
    expect(markup).toContain("Watch for these");
    expect(countOccurrences(markup, 'data-explainer-icon="watch"')).toBe(SYNTHETIC_APPROVED_BRIEF.watchFors.length);
    for (const item of SYNTHETIC_APPROVED_BRIEF.watchFors) {
      expect(markup).toContain(item.text);
    }
    expect(markup).toContain('data-voice-segment="watchFors-0"');

    const empty = renderToStaticMarkup(<WatchForList items={[]} text={enTexts} />);
    expect(empty).toContain('data-testid="explainer-holding"');
  });
});

describe("explainer asset allowlist (SVG-only)", () => {
  const files = readSourceFiles(SRC_ROOT).filter((file) => file.path.startsWith("explainer/") && !file.path.includes(".test."));

  it("ships explainer source to scan (non-vacuous)", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  it("contains no <img>, no raster image reference, no external asset URL", () => {
    const offenders = files
      .filter((file) => /<img\b|\.(png|jpe?g|webp|gif|avif)\b|url\(\s*['"]?https?:/i.test(file.text))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });
});

describe("explainer i18n keys", () => {
  const explainerKeys = Object.keys(CATALOGS.get("en") ?? {}).filter((key) => key.startsWith("explainer."));

  it("defines keys in all seven catalogs with the right review states", () => {
    expect(explainerKeys.length).toBeGreaterThanOrEqual(8);
    for (const key of explainerKeys) {
      expect(CATALOGS.get("en")?.[key]?.review, key).toBe("reviewed");
      for (const tag of ["hi", "hi-Latn", "ta", "ar", "fr", "es"]) {
        expect(CATALOGS.get(tag)?.[key]?.review, `${tag}:${key}`).toBe("machine_draft");
        expect(CATALOGS.get(tag)?.[key]?.text, `${tag}:${key}`).not.toBe("");
      }
    }
  });

  it("uses localized machine_draft copy for ta/ar/hi instead of English fallback", () => {
    const enDone = CATALOGS.get("en")?.["explainer.timeline.done"]?.text;
    const ta = resolveString("explainer.timeline.done", lookupLanguage(bundledRegistry, "ta"), bundledRegistry, CATALOGS, () => undefined);
    expect(ta).toMatchObject({ source: "active", draft: true });
    expect(ta.text).not.toBe("");
    expect(ta.text).not.toBe(enDone);
    const ar = resolveString("explainer.choice.benefit", lookupLanguage(bundledRegistry, "ar"), bundledRegistry, CATALOGS, () => undefined);
    expect(ar).toMatchObject({ source: "active", draft: true });
    expect(ar.text).not.toBe("");
    const hi = resolveString("explainer.timeline.done", lookupLanguage(bundledRegistry, "hi"), bundledRegistry, CATALOGS, () => undefined);
    expect(hi).toMatchObject({ source: "active", draft: true });
    expect(hi.text).not.toBe("");
  });
});

describe("voice segments (PR2 segment model)", () => {
  it("builds ordered segments for every approved fixture item, warnings empty", () => {
    const { segments, warnings } = buildExplainerSegments(SYNTHETIC_APPROVED_BRIEF);
    expect(warnings).toEqual([]);
    expect(segments.map((s) => s.segmentId)).toEqual([
      "yourWords-0", "yourWords-1", "meaning-0",
      "choices-0", "choices-0-benefit", "choices-0-effort", "choices-0-watchouts",
      "choices-1", "choices-1-benefit", "choices-1-effort", "choices-1-watchouts",
      "timeline-0", "timeline-1", "timeline-2", "timeline-3",
      "watchFors-0", "watchFors-1",
      "doctorQuestions-0", "doctorQuestions-1", "doctorQuestions-2",
    ]);
    expect(segments.map((s) => s.kind)).toEqual([
      "yourWords", "yourWords", "meaning",
      "choice", "choice", "choice", "choice",
      "choice", "choice", "choice", "choice",
      "timeline", "timeline", "timeline", "timeline",
      "watchFor", "watchFor",
      "question", "question", "question",
    ]);
    expect(segments.find((s) => s.segmentId === "choices-1-watchouts")?.text).toBe(SYNTHETIC_APPROVED_BRIEF.choices[1]?.watchouts);
    expect(segments.find((s) => s.segmentId === "meaning-0")?.text).toBe(SYNTHETIC_APPROVED_BRIEF.meaning.text);
  });

  it("omits unapproved items and collects typed warnings — never spoken", () => {
    const bad = cloneFixture();
    delete asRecordArray(bad["choices"])[1]?.["approval"];
    (bad["meaning"] as Record<string, unknown>)["text"] = "The diagnosis is hypertension.";
    expect(validateApprovedBrief(bad).ok).toBe(false);
    const { segments, warnings } = buildExplainerSegments(bad);
    const ids = segments.map((s) => s.segmentId);
    expect(ids).not.toContain("meaning-0");
    expect(ids.filter((id) => id.startsWith("choices-1"))).toEqual([]);
    expect(ids).toContain("choices-0-benefit");
    expect(warnings).toContainEqual(expect.objectContaining({ segmentId: "meaning-0", path: "meaning.text", code: "PLAIN_WORD" }));
    expect(warnings).toContainEqual(expect.objectContaining({ segmentId: "choices-1-benefit", path: "choices[1].approval", code: "MISSING_PROVENANCE" }));
    const spoken = segments.map((s) => s.text).join(" ");
    expect(spoken).not.toContain("Choice B");
    expect(spoken).not.toContain("hypertension");
  });

  it("appends an optional plain-clean teachBack segment last; refuses a banned one", () => {
    const withTeachBack = buildExplainerSegments(SYNTHETIC_APPROVED_BRIEF, { teachBackText: "Tell the plan back in your words." });
    expect(withTeachBack.segments.at(-1)).toEqual({ segmentId: "teachBack-0", kind: "teachBack", text: "Tell the plan back in your words." });
    const banned = buildExplainerSegments(SYNTHETIC_APPROVED_BRIEF, { teachBackText: "Helps 50% of people." });
    expect(banned.segments.map((s) => s.kind)).not.toContain("teachBack");
    expect(banned.warnings).toContainEqual(expect.objectContaining({ segmentId: "teachBack-0", code: "PLAIN_WORD" }));
  });
});

describe("ExplainerPlayer (PR2 sync shell)", () => {
  const { segments } = buildExplainerSegments(SYNTHETIC_APPROVED_BRIEF);

  it("idle via props: play button, zero progress, no pause/done", () => {
    const markup = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="idle" activeSegmentId={null} />);
    expect(markup).toContain("0 of 20 parts");
    expect(markup).toContain(">Play<");
    expect(markup).not.toContain(">Pause<");
    expect(markup).not.toContain("Finished");
    expect(countOccurrences(markup, "min-h-14")).toBeGreaterThanOrEqual(20);
  });

  it("playing via props: pause button, active aria-current, count progress, no percent", () => {
    const markup = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="playing" activeSegmentId="choices-0-benefit" />);
    expect(markup).toContain(">Pause<");
    expect(markup).toContain("4 of 20 parts");
    expect(countOccurrences(markup, 'aria-current="true"')).toBe(1);
    expect(markup).toContain('data-voice-segment="choices-0-benefit"');
    expect(markup).not.toContain("%");
  });

  it("paused via props: play (resume) button shown, done state absent", () => {
    const markup = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="paused" activeSegmentId="timeline-1" />);
    expect(markup).toContain(">Play<");
    expect(markup).not.toContain("data-testid=\"explainer-teachback\"");
    expect(markup).not.toContain("%");
  });

  it("done via props: finished + full counts + teach-back hook only when wired", () => {
    const withHook = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="done" activeSegmentId={null} onTeachBack={() => undefined} />);
    expect(withHook).toContain("Finished");
    expect(withHook).toContain("20 of 20 parts");
    expect(withHook).toContain('data-testid="explainer-teachback"');
    expect(withHook).toContain("Tell it back in your words");
    const withoutHook = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="done" activeSegmentId={null} />);
    expect(withoutHook).not.toContain('data-testid="explainer-teachback"');
  });

  it("reduced motion: static ring only, no animated/transition classes", () => {
    const markup = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="playing" activeSegmentId="meaning-0" reducedMotion />);
    expect(markup).toContain('data-reduced-motion="true"');
    expect(markup).not.toMatch(/animate-|transition/);
    expect(markup).toContain("ring-2");
  });
});

describe("diagram sync (activeSegmentId rings)", () => {
  it("ChoiceCards: row segment rings exactly its row; card segment rings its card", () => {
    const rowActive = renderToStaticMarkup(<ChoiceCards choices={SYNTHETIC_APPROVED_BRIEF.choices} text={enTexts} activeSegmentId="choices-1-watchouts" />);
    expect(countOccurrences(rowActive, 'data-active="true"')).toBe(1);
    expect(rowActive).toContain('data-voice-segment="choices-1-watchouts"');
    const cardActive = renderToStaticMarkup(<ChoiceCards choices={SYNTHETIC_APPROVED_BRIEF.choices} text={enTexts} activeSegmentId="choices-1" />);
    expect(countOccurrences(cardActive, 'data-active="true"')).toBe(1);
    const none = renderToStaticMarkup(<ChoiceCards choices={SYNTHETIC_APPROVED_BRIEF.choices} text={enTexts} />);
    expect(countOccurrences(none, 'data-active="true"')).toBe(0);
  });

  it("TimelineBar: active segment rings exactly its timeline item", () => {
    const markup = renderToStaticMarkup(<TimelineBar items={SYNTHETIC_APPROVED_BRIEF.timeline} text={enTexts} activeSegmentId="timeline-2" />);
    expect(countOccurrences(markup, 'data-active="true"')).toBe(1);
    expect(markup).toContain('data-voice-segment="timeline-2"');
  });
});

type FakeOutcome = "resolve" | "manual" | { readonly error: unknown };

/** Scripted SpeechProvider double: no timers, outcomes consumed per speak call. */
class FakeSpeechProvider implements SpeechProvider {
  readonly calls: { text: string; lang: string; rate: number }[] = [];
  stopCalls = 0;
  private pending: { resolve: () => void; reject: (error: unknown) => void } | null = null;

  constructor(private readonly outcomes: readonly FakeOutcome[] = []) {}

  speak(text: string, options: { lang?: string; rate?: number } = {}): Promise<void> {
    this.calls.push({ text, lang: options.lang ?? "en", rate: options.rate ?? 0.95 });
    const outcome = this.outcomes[this.calls.length - 1] ?? "resolve";
    if (outcome === "manual") {
      return new Promise<void>((resolve, reject) => {
        this.pending = { resolve, reject };
      });
    }
    if (outcome === "resolve") return Promise.resolve();
    return Promise.reject(outcome.error);
  }

  stop(): void {
    this.stopCalls += 1;
    if (this.pending !== null) {
      const pending = this.pending;
      this.pending = null;
      pending.reject(new SpeechAbortedError());
    }
  }

  voicesAvailable(): readonly { id: string; label: string; lang: string }[] {
    return [{ id: "fake-en", label: "Fake English", lang: "en-US" }];
  }
}

const seg = (segmentId: string) => ({ segmentId, kind: "meaning" as const, text: `text-${segmentId}` });

describe("SegmentQueue driver (PR3)", () => {
  it("plays segments sequentially in order and ends each via onSegmentEnd", async () => {
    const provider = new FakeSpeechProvider();
    const started: string[] = [];
    const ended: string[] = [];
    const queue = new SegmentQueue(provider, [seg("s-1"), seg("s-2"), seg("s-3")], {
      onSegmentStart: (s) => started.push(s.segmentId),
      onSegmentEnd: (s) => ended.push(s.segmentId),
    }, { lang: "hi", rate: 1.1 });
    await queue.play();
    expect(provider.calls.map((c) => c.text)).toEqual(["text-s-1", "text-s-2", "text-s-3"]);
    expect(provider.calls[0]).toMatchObject({ lang: "hi", rate: 1.1 });
    expect(started).toEqual(["s-1", "s-2", "s-3"]);
    expect(ended).toEqual(["s-1", "s-2", "s-3"]);
    expect(queue.state).toBe("done");
  });

  it("error mid-queue stops in error state and never skips to the next segment", async () => {
    const provider = new FakeSpeechProvider(["resolve", { error: new Error("boom") }, "resolve"]);
    const ended: string[] = [];
    const errors: unknown[] = [];
    const queue = new SegmentQueue(provider, [seg("s-1"), seg("s-2"), seg("s-3")], {
      onSegmentEnd: (s) => ended.push(s.segmentId),
      onError: (error, segment) => errors.push([segment.segmentId, (error as Error).message]),
    });
    await queue.play();
    expect(queue.state).toBe("error");
    expect(ended).toEqual(["s-1"]);
    expect(provider.calls.map((c) => c.text)).toEqual(["text-s-1", "text-s-2"]);
    expect(errors).toEqual([["s-2", "boom"]]);
  });

  it("stop/barge-in cancels the live utterance without error or end callbacks", async () => {
    const provider = new FakeSpeechProvider(["manual"]);
    const ended: string[] = [];
    const errors: unknown[] = [];
    const queue = new SegmentQueue(provider, [seg("s-1"), seg("s-2")], {
      onSegmentEnd: (s) => ended.push(s.segmentId),
      onError: (error) => errors.push(error),
    });
    const playing = queue.play();
    queue.stop();
    await playing;
    expect(queue.state).toBe("stopped");
    expect(provider.stopCalls).toBe(1);
    expect(ended).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("pause without provider.pause stops and resume restarts the current segment", async () => {
    const provider = new FakeSpeechProvider(["manual", "resolve", "resolve"]);
    const ended: string[] = [];
    const queue = new SegmentQueue(provider, [seg("s-1"), seg("s-2")], {
      onSegmentEnd: (s) => ended.push(s.segmentId),
    });
    const playing = queue.play();
    queue.pause();
    expect(queue.state).toBe("paused");
    await playing;
    await queue.resume();
    expect(provider.calls.map((c) => c.text)).toEqual(["text-s-1", "text-s-1", "text-s-2"]);
    expect(ended).toEqual(["s-1", "s-2"]);
    expect(queue.state).toBe("done");
  });

  it("seek while playing restarts from the target segment only", async () => {
    const provider = new FakeSpeechProvider(["manual", "resolve", "resolve"]);
    const ended: string[] = [];
    const queue = new SegmentQueue(provider, [seg("s-1"), seg("s-2"), seg("s-3")], {
      onSegmentEnd: (s) => ended.push(s.segmentId),
    });
    void queue.play();
    await queue.seek("s-3");
    expect(provider.calls.map((c) => c.text)).toEqual(["text-s-1", "text-s-3"]);
    expect(ended).toEqual(["s-3"]);
    expect(queue.state).toBe("done");
  });

  it("unavailable provider surfaces typed error state, no segments spoken to end", async () => {
    const provider = new FakeSpeechProvider([{ error: new SpeechUnavailableError() }]);
    const errors: unknown[] = [];
    const queue = new SegmentQueue(provider, [seg("s-1")], {
      onError: (error) => errors.push(error),
    });
    await queue.play();
    expect(queue.state).toBe("error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(SpeechUnavailableError);
    expect((errors[0] as SpeechUnavailableError).code).toBe("speech_unavailable");
  });
});

describe("WebSpeechProvider (PR3)", () => {
  it("no window: typed unavailable error and empty voice list", async () => {
    delete (globalThis as { window?: unknown }).window;
    const provider = new WebSpeechProvider();
    expect(provider.voicesAvailable()).toEqual([]);
    await expect(provider.speak("hello")).rejects.toBeInstanceOf(SpeechUnavailableError);
  });

  it("picks voice by lang prefix, defaults rate 0.95, settles exactly once on double-fire", async () => {
    interface FakeUtteranceLike { text: string; lang: string; rate: number; voice: unknown; onend: (() => void) | null; onerror: ((e: { error?: string }) => void) | null }
    const utterances: FakeUtteranceLike[] = [];
    const synth = {
      voices: [
        { name: "Hindi Voice", lang: "hi-IN", voiceURI: "hi-1" },
        { name: "English Voice", lang: "en-US", voiceURI: "en-1" },
      ],
      cancelled: 0,
      getVoices() { return synth.voices; },
      speak(u: FakeUtteranceLike) { utterances.push(u); },
      cancel() { synth.cancelled += 1; },
      pause() { /* noop */ },
      resume() { /* noop */ },
    };
    class FakeUtterance implements FakeUtteranceLike {
      text: string;
      lang = "";
      rate = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: ((e: { error?: string }) => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    (globalThis as { window?: unknown }).window = { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance };
    try {
      const provider = new WebSpeechProvider();
      expect(provider.voicesAvailable().map((v) => v.id)).toEqual(["hi-1", "en-1"]);
      let outcome = "pending";
      const spoken = provider.speak("नमस्ते", { lang: "hi" }).then(
        () => { outcome = "resolved"; },
        () => { outcome = "rejected"; },
      );
      const utterance = utterances[0]!;
      expect(utterance.voice).toMatchObject({ id: "hi-1" });
      expect(utterance.rate).toBe(0.95);
      utterance.onend!();
      utterance.onerror!({ error: "network" });
      await spoken;
      expect(outcome).toBe("resolved");

      const cancelled = provider.speak("hello", { lang: "en" });
      utterances[1]!.onerror!({ error: "canceled" });
      await expect(cancelled).rejects.toBeInstanceOf(SpeechAbortedError);
      provider.stop();
      expect(synth.cancelled).toBe(1);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });
});

describe("ExplainerPlayer voice wiring (PR3)", () => {
  it("voice prop present: manual PR2 behaviour unchanged in static render, no unavailable label yet", () => {
    const { segments } = buildExplainerSegments(SYNTHETIC_APPROVED_BRIEF);
    const withVoice = renderToStaticMarkup(
      <ExplainerPlayer segments={segments} text={enTexts} voice={{ provider: new FakeSpeechProvider(), lang: "en" }} />,
    );
    expect(withVoice).toContain(">Play<");
    expect(withVoice).toContain("0 of 20 parts");
    expect(withVoice).not.toContain('data-testid="explainer-voice-unavailable"');
    expect(withVoice).not.toContain("%");
  });

  it("voice prop absent: PR2 manual labels unchanged", () => {
    const { segments } = buildExplainerSegments(SYNTHETIC_APPROVED_BRIEF);
    const markup = renderToStaticMarkup(<ExplainerPlayer segments={segments} text={enTexts} playerState="idle" />);
    expect(markup).toContain(">Play<");
    expect(markup).not.toContain("Voice unavailable");
  });
});

describe("approved demo brief + approval gate (PR4)", () => {
  it("demo brief validates, every item carries demo-clinician provenance, ban-clean", () => {
    const brief = buildApprovedDemoBrief();
    expect(validateApprovedBrief(brief).ok).toBe(true);
    expect(DEMO_CLINICIAN_APPROVAL.approvedBy).toBe("demo-clinician");
    const items = [
      ...brief.yourWords,
      brief.meaning,
      ...brief.choices,
      ...brief.timeline,
      ...brief.watchFors,
      ...brief.doctorQuestions,
    ];
    for (const item of items) {
      expect(item.approval.approvedBy).toBe("demo-clinician");
      expect(item.approval.approvedAtISO).not.toBe("");
    }
    for (const text of fixtureTexts(brief)) {
      expect(checkPlainText(text)).toEqual({ plainWords: [], numbers: [] });
    }
  });

  it("gate closed: only the waiting line — no fixture text, no player, no segments leak", () => {
    const markup = renderToStaticMarkup(<ExplainerScreen approvedDemo={false} text={enTexts} />);
    expect(markup).toContain("Your doctor has not finished your report yet");
    expect(markup).toContain('data-testid="explainer-waiting"');
    expect(markup).not.toContain(CLINICIAN_APPROVED_CONTENT_REQUIRED);
    expect(markup).not.toContain("A cough can have many causes");
    expect(markup).not.toContain("explainer-progress");
    expect(markup).not.toContain("Example explainer - synthetic");
  });

  it("gate open: synthetic chip + player over demo segments + diagrams", () => {
    const markup = renderToStaticMarkup(<ExplainerScreen approvedDemo text={enTexts} />);
    expect(markup).toContain("Example explainer - synthetic");
    expect(markup).toContain("A cough can have many causes");
    // 1 yourWords + 1 meaning + 8 choice rows + 3 timeline + 2 watchFors + 2 questions + 1 teachBack = 18
    expect(markup).toContain("0 of 18 parts");
    expect(markup).toContain('data-testid="explainer-progress"');
    expect(markup).toContain('data-choice-index="0"');
    expect(markup).toContain('data-testid="timeline-bar"');
    expect(markup).not.toContain("Your doctor has not finished your report yet");
  });

  it("voice-unavailable fallback label renders when the embedder preflight reports no voice", () => {
    const markup = renderToStaticMarkup(
      <ExplainerScreen approvedDemo text={enTexts} voiceUnavailable />,
    );
    expect(markup).toContain("Voice unavailable on this device - tap to continue");
    expect(markup).toContain('data-testid="explainer-voice-unavailable"');
    expect(markup).toContain("Example explainer - synthetic");
  });

  it("entry button exists as a component but is absent from the prescription form before approval completes", () => {
    const button = renderToStaticMarkup(
      <DemoExplainerEntryButton href="/explainer" label={enTexts("explainer.entry")} />,
    );
    expect(button).toContain('data-testid="explainer-entry"');
    expect(button).toContain("Hear your report explained");
    expect(button).toContain('href="/explainer"');

    const source: CaseSource = {
      listNeedsReview: async () => [DEMO_CASE],
      get: async (id) => (id === DEMO_CASE.id ? DEMO_CASE : undefined),
      save: async () => undefined,
    };
    const form = renderToStaticMarkup(<PrescriptionForm record={DEMO_CASE} source={source} onApproved={() => undefined} />);
    expect(form).not.toContain("Hear your report explained");
    expect(form).not.toContain('data-testid="explainer-entry"');
  });
});
