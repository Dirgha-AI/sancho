import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeCatalogSurfaces,
  analyzeDocs,
  buildCoverageReport,
  chatListedTags,
  extractMarkdownLinks,
  findStaleVersionTokens,
  headingAnchors,
  isExternalTarget,
  slugifyHeading,
} from "../check-docs.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("slugifyHeading / headingAnchors", () => {
  it("slugifies GitHub-style: lowercase, punctuation dropped, spaces to hyphens", () => {
    expect(slugifyHeading("Honest scope: what is not claimed")).toBe("honest-scope-what-is-not-claimed");
    expect(slugifyHeading("A concrete example: Kamla (synthetic)")).toBe("a-concrete-example-kamla-synthetic");
    expect(slugifyHeading("What's new?")).toBe("whats-new");
  });

  it("strips inline markdown in headings before slugifying", () => {
    expect(slugifyHeading("The `gates` [check](docs/x.md) **run**")).toBe("the-gates-check-run");
  });

  it("suffixes duplicate headings -1, -2 and ignores fenced code headings", () => {
    const anchors = headingAnchors(["# Intro", "```", "# Not a heading", "```", "## Intro", "## Intro"].join("\n"));
    expect([...anchors].sort()).toEqual(["intro", "intro-1", "intro-2"]);
  });
});

describe("extractMarkdownLinks", () => {
  it("finds inline, image and reference links with 1-based lines", () => {
    const markdown = [
      "See [guide](docs/GUARDRAILS.md) and ![map](docs/assets/map.svg).",
      "Angle <docs/PROVIDERS.md> as [providers](<docs/PROVIDERS.md>) plus [titled](docs/x.md \"Title\").",
      "[ref]: docs/ARCHITECTURE.md",
      "Use [the ref][ref] form.",
    ].join("\n");
    expect(extractMarkdownLinks(markdown).map((link) => link.target)).toEqual([
      "docs/GUARDRAILS.md",
      "docs/assets/map.svg",
      "docs/PROVIDERS.md",
      "docs/x.md",
      "docs/ARCHITECTURE.md",
    ]);
  });

  it("ignores links in fenced code and inline code spans", () => {
    const markdown = ["```", "[no](gone.md)", "```", "`[also](gone.md)` but [yes](here.md)"].join("\n");
    expect(extractMarkdownLinks(markdown)).toEqual([{ target: "here.md", line: 4, kind: "inline" }]);
  });

  it("classifies external targets so callers can skip fetching them", () => {
    expect(isExternalTarget("https://example.com/x")).toBe(true);
    expect(isExternalTarget("//example.com/x")).toBe(true);
    expect(isExternalTarget("mailto:a@b.c")).toBe(true);
    expect(isExternalTarget("tel:112")).toBe(true);
    expect(isExternalTarget("docs/x.md#anchor")).toBe(false);
    expect(isExternalTarget("#local")).toBe(false);
  });
});

describe("findStaleVersionTokens", () => {
  it("flags a previous pre-1.0 release tag but not the current one", () => {
    const markdown = "Measured (tagged `v0.2.1`) vs [now](v0.2.2.md) at v0.2.2.";
    expect(findStaleVersionTokens(markdown, "0.2.2")).toEqual([{ line: 1, token: "v0.2.1" }]);
  });

  it("ignores external version lines and non-tag numbers", () => {
    const markdown = "NRCeS IG v6.5.0, loopback 127.0.0.1:4000, bare 0.2.1 in prose.";
    expect(findStaleVersionTokens(markdown, "0.2.2")).toEqual([]);
  });

  it("ignores stale-looking tokens inside fenced code", () => {
    expect(findStaleVersionTokens(["```", "v0.2.1", "```"].join("\n"), "0.2.2")).toEqual([]);
  });
});

function entry(text, review = "reviewed") {
  return { text, review, clinical: null };
}

describe("analyzeCatalogSurfaces", () => {
  const surfaces = [
    {
      surface: "apps/web/src/i18n/strings",
      locales: {
        en: { "intake.speak": entry("Speak"), "choice.yes": entry("Yes") },
        hi: { "intake.speak": entry("बोलें", "machine_draft") },
        ta: {
          "intake.speak": entry("Speak"),
          "choice.yes": entry("Yes"),
          "bogus.extra": entry("Extra"),
        },
      },
    },
  ];

  it("reports missing and extra keys against the English key set", () => {
    const { problems } = analyzeCatalogSurfaces(surfaces);
    expect(problems.map((p) => p.message)).toEqual([
      "hi is missing 1 key(s) vs en: choice.yes",
      "ta has 1 extra key(s) vs en: bogus.extra",
      "ta has 2 entries marked reviewed but identical to en (choice.yes, intake.speak); " +
        "identical-to-en copy cannot be reviewed — mark machine_draft until localized text exists",
    ]);
  });

  it("flags reviewed clinical packs in non-English locales until sign-off is recorded", () => {
    const { problems } = analyzeCatalogSurfaces([
      {
        surface: "apps/web/src/i18n/strings",
        locales: {
          en: {
            "consent.intro": { text: "Consent", review: "machine_draft", clinical: "consent" },
            "choice.yes": entry("Yes"),
          },
          hi: {
            "consent.intro": { text: "Consent", review: "reviewed", clinical: "consent" },
            "choice.yes": entry("हाँ", "machine_draft"),
          },
          ta: {
            "consent.intro": { text: "ஒப்புதல்", review: "reviewed", clinical: "consent" },
            "choice.yes": entry("ஆம்", "machine_draft"),
          },
        },
      },
    ]);
    expect(problems.map((p) => [p.kind, p.message])).toEqual([
      [
        "i18n-reviewed-identical",
        "hi has 1 entry marked reviewed but identical to en (consent.intro); " +
          "identical-to-en copy cannot be reviewed — mark machine_draft until localized text exists",
      ],
      [
        "i18n-clinical-reviewed",
        "hi has 1 clinical entry marked reviewed without native-reviewer sign-off (consent.intro); " +
          "clinical packs stay machine_draft until native-reviewer sign-off is recorded",
      ],
      [
        "i18n-clinical-reviewed",
        "ta has 1 clinical entry marked reviewed without native-reviewer sign-off (consent.intro); " +
          "clinical packs stay machine_draft until native-reviewer sign-off is recorded",
      ],
    ]);
  });

  it("fails on missing or empty entries, even when the key exists", () => {
    const { problems } = analyzeCatalogSurfaces([
      {
        surface: "apps/web/src/i18n/strings",
        locales: {
          en: { "choice.yes": entry("Yes") },
          hi: { "choice.yes": { text: "", review: "missing", clinical: null } },
        },
      },
    ]);
    expect(problems.map((p) => p.kind)).toEqual(["i18n-missing"]);
  });

  it("accepts a reviewed non-English clinical entry only with a recorded native sign-off", () => {
    const signed = analyzeCatalogSurfaces([
      {
        surface: "apps/web/src/i18n/strings",
        locales: {
          en: { "consent.intro": { text: "Consent", review: "reviewed", clinical: "consent" } },
          ta: {
            "consent.intro": {
              text: "ஒப்புதல்",
              review: "reviewed",
              clinical: "consent",
              signoff: { reviewer: "Native reviewer", date: "2026-12-19" },
            },
          },
        },
      },
    ]);
    expect(signed.problems).toEqual([]);
    const malformed = analyzeCatalogSurfaces([
      {
        surface: "apps/web/src/i18n/strings",
        locales: {
          en: { "consent.intro": { text: "Consent", review: "reviewed", clinical: "consent" } },
          ta: {
            "consent.intro": {
              text: "ஒப்புதல்",
              review: "reviewed",
              clinical: "consent",
              signoff: { reviewer: "", date: "19-12-2026" },
            },
          },
        },
      },
    ]);
    expect(malformed.problems.map((p) => p.kind)).toEqual(["i18n-shape", "i18n-clinical-reviewed"]);
  });

  it("flags a non-English entry whose clinical kind differs from English", () => {
    const { problems } = analyzeCatalogSurfaces([
      {
        surface: "apps/web/src/i18n/strings",
        locales: {
          en: { "consent.intro": { text: "Consent", review: "machine_draft", clinical: "consent" } },
          hi: { "consent.intro": { text: "सहमति", review: "machine_draft", clinical: null } },
        },
      },
    ]);
    expect(problems.map((p) => p.kind)).toEqual(["i18n-clinical-kind"]);
  });

  it("counts identical-to-en separately from real localized copy", () => {
    const { summaries } = analyzeCatalogSurfaces(surfaces);
    expect(summaries).toContainEqual(
      expect.objectContaining({
        surface: "apps/web/src/i18n/strings",
        locale: "ta",
        reviewed: 2,
        identicalToEn: 2,
        reviewedIdenticalToEn: 2,
        realCopy: 0,
      }),
    );
    expect(summaries).toContainEqual(
      expect.objectContaining({ locale: "hi", machineDraft: 1, missing: 1, realCopy: 1 }),
    );
  });

  it("flags malformed entries and a surface with no English reference", () => {
    const { problems } = analyzeCatalogSurfaces([
      { surface: "apps/web/src/x/strings", locales: { hi: { "a.b": { text: 3 } } } },
    ]);
    expect(problems.map((p) => p.kind)).toEqual(["i18n-parity"]);
  });
});

describe("buildCoverageReport", () => {
  it("is deterministic, has surface + chat + registry tables, and quotes no catalog text", () => {
    const registry = [
      { bcp47: "en", tier: "full_voice" },
      { bcp47: "fr", tier: "text_only" },
    ];
    const surfaces = [
      {
        surface: "apps/web/src/i18n/strings",
        locales: {
          en: { "intake.speak": entry("Speak"), "choice.yes": entry("Yes") },
          ta: { "intake.speak": entry("Speak"), "choice.yes": entry("ஆம்", "machine_draft") },
        },
      },
    ];
    const first = buildCoverageReport(surfaces, registry);
    expect(buildCoverageReport(surfaces, registry)).toBe(first);
    expect(first).toContain("## Catalog coverage by surface and locale");
    expect(first).toContain("## Chat surface");
    expect(first).toContain("| fr | text_only | no |");
    expect(first).not.toContain("ஆம்");
    // Chat rows count only intake./choice./tier./voice. keys: ta has 1 real copy there.
    expect(first).toContain("| apps/web/src/i18n/strings | ta | 2 | 1 | 1 | 0 | 1 | 1 | 1 |");
    // Chat listing: en has complete chat copy, fr has no catalog at all.
    expect(first).toContain("## Languages listed for chat (Settings)");
    expect(first).toContain("| en | 2 | 2 | yes |");
    expect(first).toContain("| fr | 0 | 2 | no |");
    expect(chatListedTags(surfaces, registry)).toEqual(["en"]);
  });
});

describe("analyzeDocs on this tree", () => {
  it("finds no problems: links, anchors, stale tags, parity and fresh coverage", () => {
    const report = analyzeDocs(repoRoot);
    expect(report.filesScanned).toBeGreaterThanOrEqual(12);
    expect(report.linksChecked).toBeGreaterThan(0);
    expect(report.systems).toBe(6);
    expect(report.problems).toEqual([]);
  });
});
