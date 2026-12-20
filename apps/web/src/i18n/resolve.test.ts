import { bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { parseCatalog, type Catalog } from "./catalog";
import { CATALOGS } from "./catalogs";
import {
  applyDocumentLanguage,
  chatCopyComplete,
  chatListedLanguages,
  documentAttributes,
  englishDraftText,
  formatMessage,
  resolveString,
} from "./resolve";

const registry = bundledRegistry;

function entryFor(tag: string): LanguageEntry {
  return lookupLanguage(registry, tag);
}

describe("string catalogs", () => {
  it("all seven registry catalogs define the same keys", () => {
    const keySets = [...CATALOGS.values()].map((catalog) => Object.keys(catalog).sort());
    const [first, ...rest] = keySets;
    expect(first).toBeDefined();
    for (const keys of rest) {
      expect(keys).toEqual(first);
    }
  });

  it("covers every language registry locale", () => {
    expect([...CATALOGS.keys()].sort()).toEqual(["ar", "en", "es", "fr", "hi", "hi-Latn", "ta"]);
    expect([...CATALOGS.keys()].sort()).toEqual(registry.map((entry) => entry.bcp47).sort());
  });

  it("rejects an entry with an unknown review status, naming only the tag", () => {
    const raw = { "choice.yes": { text: "SECRET TEXT", review: "approved", clinical: null } };
    let message = "";
    try {
      parseCatalog("xx", raw);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("string catalog xx is invalid");
    expect(message).not.toContain("SECRET TEXT");
  });

  it("rejects a key that is not dotted", () => {
    expect(() => parseCatalog("en", { yes: { text: "Yes", review: "reviewed", clinical: null } })).toThrow(
      "string catalog en is invalid",
    );
  });

  it("rejects a missing entry that still has text", () => {
    expect(() =>
      parseCatalog("en", { "choice.yes": { text: "Yes", review: "missing", clinical: null } }),
    ).toThrow("string catalog en is invalid");
  });

  it("accepts a native signoff record only on a reviewed entry", () => {
    const signed = parseCatalog("ta", {
      "consent.intro": {
        text: "ஒப்புதல்",
        review: "reviewed",
        clinical: "consent",
        signoff: { reviewer: "Native reviewer", date: "2026-12-19" },
      },
    });
    expect(signed["consent.intro"]?.signoff?.reviewer).toBe("Native reviewer");
    expect(() =>
      parseCatalog("ta", {
        "consent.intro": {
          text: "ஒப்புதல்",
          review: "machine_draft",
          clinical: "consent",
          signoff: { reviewer: "Native reviewer", date: "2026-12-19" },
        },
      }),
    ).toThrow("string catalog ta is invalid");
    expect(() =>
      parseCatalog("ta", {
        "consent.intro": {
          text: "ஒப்புதல்",
          review: "reviewed",
          clinical: "consent",
          signoff: { reviewer: "", date: "19-12-2026" },
        },
      }),
    ).toThrow("string catalog ta is invalid");
  });
});

describe("resolveString, non-clinical keys", () => {
  it("returns the active text and no draft flag for reviewed English", () => {
    const result = resolveString("choice.yes", entryFor("en"), registry, CATALOGS, () => undefined);
    expect(result).toMatchObject({ text: "Yes", source: "active", draft: false, notReviewed: false, lang: "en" });
  });

  it("marks a machine draft in Hindi as a draft", () => {
    const result = resolveString("choice.yes", entryFor("hi"), registry, CATALOGS, () => undefined);
    expect(result).toMatchObject({ text: "हाँ", source: "active", draft: true, lang: "hi", dir: "ltr" });
  });

  it("reports right-to-left direction for Arabic", () => {
    const result = resolveString("choice.yes", entryFor("ar"), registry, CATALOGS, () => undefined);
    expect(result).toMatchObject({ text: "نعم", dir: "rtl", lang: "ar" });
  });

  it("reports a missing key to onMissing and falls back to English", () => {
    const catalogs = new Map<string, Catalog>([
      ["en", parseCatalog("en", { "choice.yes": { text: "Yes", review: "reviewed", clinical: null } })],
      ["hi", parseCatalog("hi", {})],
    ]);
    const missing: [string, string][] = [];
    const result = resolveString("choice.yes", entryFor("hi"), registry, catalogs, (key, tag) =>
      missing.push([key, tag]),
    );
    expect(missing).toEqual([["choice.yes", "hi"]]);
    expect(result).toMatchObject({ text: "Yes", source: "english", draft: true, notReviewed: true });
  });

  it("returns empty text and source missing when neither language has the key", () => {
    const result = resolveString("no.such.key", entryFor("en"), registry, CATALOGS, () => undefined);
    expect(result).toMatchObject({ text: "", source: "missing" });
  });
});

describe("resolveString, clinical keys", () => {
  it("shows the notice and no text for a machine-drafted consent text when nothing is reviewed", () => {
    const result = resolveString("consent.intro", entryFor("hi"), registry, CATALOGS, () => undefined);
    expect(result).toMatchObject({ text: "", source: "missing", notReviewed: true, draft: false });
  });

  it("uses the active text once both the catalog entry and the registry flag are reviewed", () => {
    const reviewedRegistry = registry.map((entry) =>
      entry.bcp47 === "hi" ? { ...entry, review: { ...entry.review, consent: "reviewed" as const } } : entry,
    );
    const catalogs = new Map<string, Catalog>([
      ["hi", parseCatalog("hi", { "consent.intro": { text: "सहमति", review: "reviewed", clinical: "consent" } })],
      ["en", parseCatalog("en", { "consent.intro": { text: "Consent", review: "reviewed", clinical: "consent" } })],
    ]);
    const hi = reviewedRegistry.find((entry) => entry.bcp47 === "hi");
    expect(hi).toBeDefined();
    const result = resolveString("consent.intro", hi!, reviewedRegistry, catalogs, () => undefined);
    expect(result).toMatchObject({ text: "सहमति", source: "active", notReviewed: false, draft: false });
  });

  it("falls back to reviewed English with the notice when the active language is not reviewed", () => {
    const catalogs = new Map<string, Catalog>([
      ["en", parseCatalog("en", { "redflag.intro": { text: "Answer yes or no", review: "reviewed", clinical: "redFlag" } })],
      ["ta", parseCatalog("ta", { "redflag.intro": { text: "ஆம் அல்லது இல்லை", review: "machine_draft", clinical: "redFlag" } })],
    ]);
    const reviewedEnglish = registry.map((entry) =>
      entry.bcp47 === "en" ? { ...entry, review: { ...entry.review, redFlags: "reviewed" as const } } : entry,
    );
    const result = resolveString("redflag.intro", entryFor("ta"), reviewedEnglish, catalogs, () => undefined);
    expect(result).toMatchObject({ text: "Answer yes or no", source: "english", notReviewed: true, draft: false });
  });

  it("never returns machine-draft clinical text as reviewed", () => {
    const result = resolveString("consent.intro", entryFor("en"), registry, CATALOGS, () => undefined);
    expect(result.draft).toBe(false);
    expect(result.text).toBe("");
    expect(result.notReviewed).toBe(true);
  });
});

describe("formatMessage (minimal ICU)", () => {
  it("fills simple placeholders and locale-formats numbers", () => {
    expect(formatMessage("Question {current} of {total}", { current: 2, total: 5 })).toBe("Question 2 of 5");
    expect(formatMessage("{n} files", { n: 1000 })).toBe("1,000 files");
    expect(formatMessage("Hello {name}", { name: "Kamla" })).toBe("Hello Kamla");
  });

  it("selects plural arms by locale plural rules, with # formatted", () => {
    const en = "Sharing ends in {days, plural, one {# day} other {# days}}";
    expect(formatMessage(en, { days: 1 })).toBe("Sharing ends in 1 day");
    expect(formatMessage(en, { days: 6 })).toBe("Sharing ends in 6 days");
    expect(formatMessage(en, { days: 0 })).toBe("Sharing ends in 0 days");
    const hi = "साझा करना {days, plural, one {# दिन} other {# दिनों}} में समाप्त होगा";
    expect(formatMessage(hi, { days: 1 }, "hi")).toBe("साझा करना 1 दिन में समाप्त होगा");
    expect(formatMessage(hi, { days: 5 }, "hi")).toBe("साझा करना 5 दिनों में समाप्त होगा");
  });

  it("leaves unrecognised placeholders untouched", () => {
    expect(formatMessage("Hi {missing}", {})).toBe("Hi {missing}");
    expect(formatMessage("{days, plural, one {# day} other {# days}}", { days: "six" })).toBe(
      "{days, plural, one {# day} other {# days}}",
    );
    expect(formatMessage("{days, plural, one {# day}}", { days: 5 })).toBe("{days, plural, one {# day}}");
    expect(formatMessage("Hello {name", { name: "Kamla" })).toBe("Hello {name");
  });
});

describe("englishDraftText", () => {
  it("returns the English consent draft with its clinical kind", () => {
    const draft = englishDraftText("consent.intro", CATALOGS);
    expect(draft?.clinical).toBe("consent");
    expect(draft?.text).toContain("microphone is used");
  });

  it("returns undefined for a key English does not have", () => {
    expect(englishDraftText("no.such.key", CATALOGS)).toBeUndefined();
  });
});

describe("chatListedLanguages", () => {
  it("lists only locales whose chat screen is wired and whose chat copy is complete", () => {
    expect(chatListedLanguages(registry, CATALOGS).map((entry) => entry.bcp47)).toEqual(["en", "hi", "hi-Latn"]);
  });

  it("keeps catalog locales off the chat list until the chat screen is wired", () => {
    expect(chatCopyComplete("ta", CATALOGS)).toBe(true);
    expect(chatCopyComplete("ar", CATALOGS)).toBe(true);
    expect(chatCopyComplete("hi-Latn", CATALOGS)).toBe(true);
    const listed = chatListedLanguages(registry, CATALOGS).map((entry) => entry.bcp47);
    for (const tag of ["ta", "ar", "fr", "es"]) expect(listed).not.toContain(tag);
  });

  it("reports a catalog with a missing chat key as not chat-complete", () => {
    const partial = new Map<string, Catalog>([
      ["en", parseCatalog("en", { "intake.speak": { text: "Speak", review: "reviewed", clinical: null } })],
      ["hi", parseCatalog("hi", {})],
    ]);
    expect(chatCopyComplete("hi", partial)).toBe(false);
  });
});

describe("document language", () => {
  it("reads lang and dir from the registry entry", () => {
    expect(documentAttributes(entryFor("ar"))).toEqual({ lang: "ar", dir: "rtl" });
    expect(documentAttributes(entryFor("hi-Latn"))).toEqual({ lang: "hi-Latn", dir: "ltr" });
  });

  it("sets lang and dir on the root element", () => {
    const attributes = new Map<string, string>();
    const root = { setAttribute: (name: string, value: string) => attributes.set(name, value) };
    applyDocumentLanguage(root, entryFor("ar"));
    expect(Object.fromEntries(attributes)).toEqual({ lang: "ar", dir: "rtl" });
  });
});
