# Design: 03-design-system

## Overview

S03 builds the visual and language layer of `apps/web`. It has three parts: Tailwind CSS 4.3 tokens with shadcn/ui 4 components on Base UI, three Sancho components (`BigChoice`, `TierBadge`, `StatusBanner`), and an i18n layer that resolves strings, direction and fonts from the Registry in `@sancho/core`. It also adds a `/design` gallery that stays out of the initial route. S03 adds no patient behaviour, no network calls and one stored preference.

Inputs: `requirements.md` (R1 to R5), the spec 01 and spec 02 designs, `FINAL-PLAN.md` section 4, `tech-stack.md`, `product-safety.md` and `global-language.md`.

Names reused from spec 02 (`@sancho/core`, not redefined here): `LanguageEntry`, `CapabilityTier`, `ReviewStatus`, `loadRegistry`, `lookupLanguage`. Names reused from spec 01: `initialRouteFiles` (`scripts/lib/size.mjs`), and the `App` component in `apps/web/src/App.tsx`.

## Architecture

```mermaid
flowchart LR
  REG[core Registry: loadRegistry, lookupLanguage] --> I18N[apps/web/src/i18n]
  CAT[i18n/strings/&lt;tag&gt;.json] --> I18N
  I18N --> APP[App.tsx: lang, dir, script font]
  TOK[ui/theme.css @theme] --> SHAD[ui: shadcn components]
  SHAD --> VC[BigChoice, TierBadge, StatusBanner]
  I18N --> VC
  VC --> SCREENS[patient and clinician screens, WP04 onward]
  APP -- "/design only, lazy" --> GAL[routes/design/DesignGallery]
  GAL --> VC
```

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | Each clinical string has a kind: `consent`, `redFlag` or `medicine`. It shows in the active language only when its catalog review is `reviewed` and the registry review flag for that kind is `reviewed`. | Follows the global language rule and R4.5. One rule covers all clinical text. |
| D2 | When a clinical string falls back, the UI shows reviewed English first, then reviewed Hindi, with a notice and a Phosphor warning icon. It never shows machine text as reviewed. | R4.5 asks for an audio or icon cue. Audio depends on specs 05 and 09, so S03 uses the icon only. |
| D3 | `BigChoice` emits fixed values (`yes`, `no`, `unsure`, `repeat`, `stop`), never translated labels. `yes`, `no` and `unsure` match the `RedFlagAnswer` values in spec 02. | Safety routing reads values, not labels. |
| D4 | `/design` is detected from `window.location.pathname`, and the gallery loads with `React.lazy`. No router library is added. | `react-router` is not in FINAL-PLAN section 4. |
| D5 | Large-text is the only preference stored, under `localStorage` key `vc.largeText`. A storage exception means off. | No health data is stored. Dexie is for case data (spec 04). |
| D6 | Theme follows `prefers-color-scheme` on load. `data-theme` on `<html>` overrides it. S03 has no theme toggle. The gallery sets `data-theme`. | Keeps the patient UI small. |
| D7 | `--duration-base` is 0 ms under `prefers-reduced-motion: reduce`. S03 has no essential animation. | R3.2. |
| D8 | Gallery options use URL query parameters: `lang`, `theme`, `text`, `stretch`. | No health data is in them. Each configuration gets its own address for axe and screenshots. |
| D9 | Noto fonts are self-hosted woff2 files, one CSS file per ISO 15924 script, loaded with `import()`. Latin uses system fonts. | Fontsource is not in FINAL-PLAN section 4. Each script stays out of the initial route. |
| D10 | shadcn files go in `apps/web/src/ui/`. `components.json` aliases `ui` and `components` to `@/ui`. | The glossary in `requirements.md` names `apps/web/src/ui`. |
| D11 | Unit tests use Vitest in node mode with `react-dom/server`. Browser tests use Playwright. No jsdom or Testing Library. | Neither is in the locked stack. |
| D12 | `zod` 4.6.7 is a dependency of `apps/web`, used only to validate string catalogs. | Review flags must be checked at runtime. The same pin as `packages/core`. |

## Components and Interfaces

### Tokens (`apps/web/src/ui/theme.css`)

```css
@import "tailwindcss";
@theme {
  --color-canvas: ...; --color-ink: ...; --color-action: ...; --color-action-ink: ...;
  --color-boundary: ...; --color-focus: ...; --color-danger: ...;
  --radius-card: 1rem; --spacing-touch: 3.5rem;      /* 56 px */
  --text-body: 1.125rem;                              /* 18 px */
  --duration-base: 200ms; --ease-calm: cubic-bezier(0.2, 0, 0, 1);
}
:root[data-theme="dark"] { /* same variables, dark values */ }
:root[data-text="large"] { --text-body: 1.375rem; }   /* 22 px */
@media (prefers-reduced-motion: reduce) { :root { --duration-base: 0ms; } }
```

`index.html` keeps `<html lang="en" dir="ltr">`. Runtime code changes both attributes (see below).

### shadcn/ui components (`apps/web/src/ui/`)

`apps/web/components.json` uses the shadcn 4 Base UI preset, `"iconLibrary": "phosphor"`, and aliases `ui` and `components` set to `@/ui`. The CLI generates `button.tsx`, `card.tsx`, `dialog.tsx`, `sheet.tsx`, `progress.tsx`, `badge.tsx` and `utils.ts` (the `cn` helper); `toast.tsx` is hand-written on the Base UI Toast primitive, without `sonner`. Generated code is not edited except to remove any `lucide-react` import.

### Sancho components

```ts
// src/ui/BigChoice.tsx
export const CHOICE_VALUES = ["yes", "no", "unsure", "repeat", "stop"] as const;
export type ChoiceValue = (typeof CHOICE_VALUES)[number];
export interface BigChoiceProps {
  readonly labels: Readonly<Record<ChoiceValue, string>>;
  readonly onChoose: (value: ChoiceValue) => void;
  readonly disabled?: boolean;
}
// Five `type="button"` controls in CHOICE_VALUES order. Each is min-h-14 min-w-14 (56 px).
export function BigChoice(props: BigChoiceProps): React.JSX.Element;

// src/ui/TierBadge.tsx
import type { CapabilityTier } from "@sancho/core";
export interface TierBadgeProps { readonly tier: CapabilityTier; readonly label: string }
// `label` comes from catalog key `tier.<tier>`. The component never chooses wording.
export function TierBadge(props: TierBadgeProps): React.JSX.Element;

// src/ui/StatusBanner.tsx
export const BANNER_STATES = ["offline", "pending", "sent", "emergency"] as const;
export type BannerState = (typeof BANNER_STATES)[number];
export interface StatusBannerProps { readonly state: BannerState; readonly message: string }
// "emergency" renders role="alert". The other states render role="status". No async work.
export function StatusBanner(props: StatusBannerProps): React.JSX.Element;
```

### i18n (`apps/web/src/i18n/`)

```ts
// catalog.ts
import type { ReviewStatus } from "@sancho/core";
export const CLINICAL_KINDS = ["consent", "redFlag", "medicine"] as const;
export type ClinicalKind = (typeof CLINICAL_KINDS)[number];
export interface CatalogEntry {
  readonly text: string; readonly review: ReviewStatus; readonly clinical: ClinicalKind | null;
}
export type Catalog = Readonly<Record<string, CatalogEntry>>;
export function parseCatalog(tag: string, raw: unknown): Catalog; // zod; throws naming the tag only
export type StringKey = keyof typeof import("./strings/en.json");

// resolve.ts
import type { LanguageEntry } from "@sancho/core";
export interface ResolvedString {
  readonly text: string;
  readonly lang: string;
  readonly dir: "ltr" | "rtl";
  readonly source: "active" | "english" | "hindi" | "missing";
  readonly notReviewed: boolean; // clinical text shown from a fallback language
  readonly draft: boolean;       // non-clinical machine draft, to be labelled as a draft
}
export function resolveString(
  key: string,
  active: LanguageEntry,
  registry: readonly LanguageEntry[],
  catalogs: ReadonlyMap<string, Catalog>,
  onMissing: (key: string, tag: string) => void, // dev builds only log through this
): ResolvedString;
export function documentAttributes(entry: LanguageEntry): { lang: string; dir: "ltr" | "rtl" };
export function applyDocumentLanguage(root: HTMLElement, entry: LanguageEntry): void;

// fonts.ts
export const SCRIPT_FONTS: Readonly<Record<string, () => Promise<unknown>>>; // ISO 15924 code to import("./fonts/<code>.css")
export function loadScriptFont(script: string): Promise<"loaded" | "system">; // never rejects
```

`resolveString` rules: a missing key in the active catalog calls `onMissing`. For a non-clinical key, it uses the active text when present, or the English text, labelled `draft` when its review is `machine_draft`. For a clinical key, it applies D1 and D2. If no reviewed text exists, `text` is `""` and the UI shows the notice only.

### Preferences and route (`apps/web/src/`)

```ts
// i18n/prefs.ts
export const LARGE_TEXT_KEY = "vc.largeText";
export function readLargeText(storage: Pick<Storage, "getItem"> | undefined): boolean; // only "true" is on; errors mean off
export function writeLargeText(storage: Pick<Storage, "setItem"> | undefined, on: boolean): void; // errors ignored
export function applyTextSize(root: HTMLElement, on: boolean): void; // data-text="large" | "default"

// routes/design/route.ts
export function isDesignRoute(pathname: string): boolean; // "/design" or "/design/" only

// App.tsx: const DesignGallery = lazy(() => import("./routes/design/DesignGallery"));
// DesignGallery reads lang, theme (light | dark), text (default | large) and stretch (0 | 1).
// Unknown values fall back to en, light, default and 0.
// stretch=1 appends a synthetic filler of 40% of each string's length, to test R4.3.
```

## Data Models

- **String catalog**: one file per registry tag in `apps/web/src/i18n/strings/`, named `<tag>.json` (for example `hi.json`). Each file is `{ "<key>": { "text", "review", "clinical" } }`, where `review` is a `ReviewStatus` and `clinical` is a `ClinicalKind` or `null`. Keys are dotted names such as `choice.yes`, `tier.full_voice`, `banner.offline` and `consent.intro`. All catalogs must have the same key set. A test checks this.
- **Missing translation**: an entry with `review: "missing"` and `text: ""`.
- **Registry use**: `lookupLanguage(registry, tag)` returns the record-only fallback for unknown tags (spec 02). The UI shows that real tier in `TierBadge`.

## Correctness Properties

**Property 1.** For any key and active language whose catalog entry is reviewed and whose registry flag matches the entry's clinical kind, `resolveString` returns that entry's text with `source` "active" and `notReviewed` false. _Validates: Requirements 4.5_
**Property 2.** For any clinical key whose active-language text is not reviewed, `resolveString` returns reviewed English or reviewed Hindi text with `notReviewed` true, and never text whose review is `machine_draft`. _Validates: Requirements 4.5_
**Property 3.** For any key missing from the active catalog, `resolveString` calls `onMissing` with that key and tag, and returns the English text when English has a reviewed or draft entry. _Validates: Requirements 4.6_
**Property 4.** For any registry entry, `documentAttributes` returns its tag as `lang` and its `dir`, and `applyDocumentLanguage` sets the same two attributes on the root element. _Validates: Requirements 4.1_
**Property 5.** For any choice button pressed, `onChoose` receives one of `CHOICE_VALUES`, whatever label strings are passed in. _Validates: Requirements 2.2_
**Property 6.** For any stored value, `readLargeText` returns true only when the stored value is exactly "true", and a storage exception returns false. `applyTextSize` sets `data-text` to "large" only when the setting is on. _Validates: Requirements 1.2_
**Property 7.** For any text token and background token pair in `theme.css`, in both themes, the contrast ratio is at least 4.5:1 for text and 3:1 for boundary and icon tokens. _Validates: Requirements 1.3_
**Property 8.** For any file under `apps/web/src/ui` or `apps/web/src/i18n`, no class or CSS property uses a physical direction (`left`, `right`, `ml-`, `mr-`, `pl-`, `pr-`, `text-left`, `text-right`). _Validates: Requirements 4.2_

## Error Handling

- **Catalog**: `parseCatalog` throws an error naming the tag only. It never echoes a string value. A build with an invalid catalog fails in tests.
- **Missing keys**: `onMissing` logs in development builds only, with the key and tag. No patient text is logged.
- **Unknown language**: `lookupLanguage` gives the record-only fallback (spec 02). `documentAttributes` uses its tag and `ltr`. The UI does not switch to English speech silently.
- **Font load failure**: `loadScriptFont` resolves to `"system"`. Text stays readable.
- **Storage**: a thrown exception in `readLargeText` or `writeLargeText` gives the default setting.
- **Gallery load failure**: `App` keeps the `<h1>` and shows "Gallery could not load." The patient route is unaffected.
- **Clinical fallback with no reviewed text**: the component shows the notice and an icon. It does not show an empty control as if it were reviewed.

## Testing Strategy

- **Vitest, node mode (`apps/web`)**: `parseCatalog`, `resolveString`, `documentAttributes`, prefs, route matching, contrast from parsed `theme.css`, and the scans for physical direction and for Lucide or icon-font imports. Components render with `renderToStaticMarkup` to check labels, roles, `type="button"` and the `min-h-14 min-w-14` classes.
- **Property tests**: fast-check sub-tasks for Properties 1 to 8. They are optional (`*`) under the spec rules for spec 03.
- **Playwright (`apps/web/e2e/design.spec.ts`)**: runs against `vite preview` on the built output. Playwright starts and stops the server itself. Checks:
  - axe (`@axe-core/playwright`) on the 16 gallery configurations (4 languages, 2 themes, 2 text sizes), with zero serious or critical violations.
  - At 360 by 640, with 4x CPU throttling and slow 3G through CDP, `stretch=1` shows no clipping and no horizontal scroll in any language.
  - Every button is at least 56 by 56 px. Each control has a visible focus ring.
  - With `reducedMotion: "reduce"`, the transition duration is 0 s.
  - The gallery chunk is not in the initial route. The test reads `dist/.vite/manifest.json` and uses `initialRouteFiles` from `scripts/lib/size.mjs`.
- **Gate**: `npm run gates` covers typecheck, lint, Vitest, build, size and licences. Playwright joins the gates in WP11 (see report).

## Dependencies added by S03

| Package | Version | Where | Note |
|---|---|---|---|
| tailwindcss, @tailwindcss/vite | 4.3.5 | apps/web | section 4 lists 4.3 and 4.3.5 |
| shadcn (CLI) | 4.23.0 | apps/web devDependencies | section 4 |
| @base-ui/react | 1.9.0 | apps/web | section 4 |
| @phosphor-icons/react | 2.1.10 | apps/web | section 4 |
| zod | 4.6.7 | apps/web | D12 |
| playwright, @axe-core/playwright | 1.65.1, 4.14.0 | apps/web devDependencies | section 4. `@playwright/test` is not listed (see report). |
| shadcn runtime helpers | not yet decided | apps/web | see report, open question Q1 |
| Noto woff2 subsets | not yet decided | apps/web/src/i18n/fonts | see report, open question Q3 |

Each row goes in `docs/licences.md` in the same commit as its dependency.
