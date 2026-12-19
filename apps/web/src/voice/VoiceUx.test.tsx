import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { CATALOGS } from "@/i18n/catalogs";
import { resolveString } from "@/i18n/resolve";
import { HoldToTalk } from "./HoldToTalk";
import { ReadBackMirror } from "./ReadBackMirror";
import { ReadBackSpeech, TeachBackPrompt, VoiceRepairNotice } from "./ReadBackSpeech";
import { FakeTtsAdapter } from "./ttsAdapter";

const LOCALES = ["en", "hi", "ta", "ar"] as const;
type Locale = (typeof LOCALES)[number];

function localizer(tag: Locale): (key: string) => string {
  const entry = lookupLanguage(bundledRegistry, tag);
  return (key: string): string => {
    const resolved = resolveString(key, entry, bundledRegistry, CATALOGS, () => undefined);
    return resolved.text !== "" ? resolved.text : key;
  };
}

function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

describe.each(LOCALES)("voice UX flows in %s", (tag) => {
  const t = localizer(tag);
  const dir = lookupLanguage(bundledRegistry, tag).dir;

  it("has localized voice UX copy in the catalog (not a raw key)", () => {
    for (const key of [
      "voice.holdToTalk",
      "voice.holdHint",
      "voice.readBackPlay",
      "voice.stopSpeaking",
      "voice.readBackUnavailable",
      "voice.teachBackPrompt",
      "voice.repair.empty",
      "voice.repair.lowConfidence",
      "voice.repair.noSpeech",
    ]) {
      expect(t(key)).not.toBe(key);
      expect(t(key)).not.toBe("");
    }
    expect(dir).toBe(tag === "ar" ? "rtl" : "ltr");
  });

  it("renders the read-back mirror with spoken read-back, teach-back and the three choices", () => {
    const html = renderToStaticMarkup(
      <ReadBackMirror
        transcript="paracetamol 500 mg"
        languageTag={tag}
        reducedMotion
        labels={{
          title: t("readback.title"),
          confirm: t("readback.confirm"),
          retry: t("readback.retry"),
          unsure: t("choice.unsure"),
          checkMedicines: t("readback.checkMedicines"),
          mayStillMishear: t("readback.mayStillMishear"),
        }}
        speech={{
          adapter: new FakeTtsAdapter(),
          languageTag: tag,
          reducedMotion: true,
          labels: {
            play: t("voice.readBackPlay"),
            playing: t("voice.readBackPlaying"),
            stop: t("voice.stopSpeaking"),
            unavailable: t("voice.readBackUnavailable"),
            stopped: t("voice.readBackStopped"),
          },
        }}
        teachBack={{ prompt: t("voice.teachBackPrompt"), hint: t("voice.teachBackHint") }}
        onChoice={() => undefined}
      />,
    );
    expect(html).toContain('data-readback-mirror');
    expect(html).toContain('data-readback-choice="confirm"');
    expect(html).toContain('data-readback-choice="retry"');
    expect(html).toContain('data-readback-choice="unsure"');
    expect(html).toContain('data-readback-speech');
    expect(html).toContain('data-readback-play="true"');
    expect(html).toContain(`lang="${tag}"`);
    expect(html).toContain(`dir="${dir}"`);
    expect(html).toContain('data-teach-back-prompt');
    expect(html).toContain('aria-live="polite"');
    expect(visibleText(html)).toContain(t("voice.readBackPlay"));
    expect(visibleText(html)).toContain(t("voice.teachBackPrompt"));
    expect(visibleText(html)).toContain(t("voice.teachBackHint"));
    expect(html).toContain('data-reduced-motion="true"');
    // No score/percentage leaks into the patient voice surface.
    expect(visibleText(html)).not.toMatch(/confidence|probability|score/i);
  });

  it("shows an honest unavailable note when the device has no TTS", () => {
    const html = renderToStaticMarkup(
      <ReadBackSpeech
        text="hello"
        languageTag={tag}
        labels={{
          play: t("voice.readBackPlay"),
          playing: t("voice.readBackPlaying"),
          stop: t("voice.stopSpeaking"),
          unavailable: t("voice.readBackUnavailable"),
          stopped: t("voice.readBackStopped"),
        }}
        adapter={new FakeTtsAdapter({ available: false })}
      />,
    );
    expect(html).toContain('data-tts-unavailable="true"');
    expect(html).not.toContain('data-readback-play');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(visibleText(html)).toContain(t("voice.readBackUnavailable"));
    expect(html).toContain(`dir="${dir}"`);
  });

  it("renders the system-initiated repair notice as an assertive alert", () => {
    const html = renderToStaticMarkup(
      <VoiceRepairNotice reason="low_confidence" message={t("voice.repair.lowConfidence")} languageTag={tag} reducedMotion />,
    );
    expect(html).toContain('data-voice-repair="low_confidence"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('aria-atomic="true"');
    expect(visibleText(html)).toContain(t("voice.repair.lowConfidence"));
    expect(html).toContain(`lang="${tag}"`);
    expect(html).toContain(`dir="${dir}"`);
  });

  it("renders the hold-to-talk control with accessible label and pressed state", () => {
    const html = renderToStaticMarkup(
      <HoldToTalk
        listening
        phase="toggled"
        label={t("voice.holdToTalk")}
        hint={t("voice.holdHint")}
        reducedMotion
      />,
    );
    expect(html).toContain('data-hold-to-talk');
    expect(html).toContain('data-mode="toggled"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('min-h-16');
    expect(html).toContain(t("voice.holdToTalk"));
    expect(html).toContain(t("voice.holdHint"));
    expect(html).toContain('data-reduced-motion="true"');
    expect(html).toContain('aria-describedby');
  });
});

describe("voice UX accessibility and controls", () => {
  it("renders the stop control while speaking and announces the playing status", () => {
    const t = localizer("en");
    const html = renderToStaticMarkup(
      <ReadBackSpeech
        text="my answer"
        languageTag="en"
        initialStatus="speaking"
        labels={{
          play: t("voice.readBackPlay"),
          playing: t("voice.readBackPlaying"),
          stop: t("voice.stopSpeaking"),
          unavailable: t("voice.readBackUnavailable"),
          stopped: t("voice.readBackStopped"),
        }}
        adapter={new FakeTtsAdapter()}
      />,
    );
    expect(html).toContain('data-readback-stop="true"');
    expect(html).not.toContain('data-readback-play');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(visibleText(html)).toContain(t("voice.stopSpeaking"));
    expect(visibleText(html)).toContain(t("voice.readBackPlaying"));
  });

  it("renders idle hold-to-talk as not pressed and disabled state when blocked", () => {
    const idle = renderToStaticMarkup(<HoldToTalk listening={false} phase="idle" label="Hold to talk" disabled />);
    expect(idle).toContain('aria-pressed="false"');
    expect(idle).toContain('data-mode="idle"');
    expect(idle).toContain("disabled");
  });

  it("teach-back prompt sets language direction and live region", () => {
    const html = renderToStaticMarkup(
      <TeachBackPrompt prompt="ما الذي فهمته؟" hint="أخبرنا" languageTag="ar" reducedMotion />,
    );
    expect(html).toContain('data-teach-back-prompt');
    expect(html).toContain('lang="ar"');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-reduced-motion="true"');
  });
});
