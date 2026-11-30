# Implementation Plan: 03-design-system

Work package WP03 (vc-lite). Read `design.md` first. Commit after each top-level task with the prefix `WP03 <task number>:`, for example `WP03 1: tokens and theme`. Add a `docs/licences.md` row in the same commit as each new dependency. Property sub-tasks marked `*` are optional.

Preconditions, checked by the worker before task 1. If one is not met, stop and report `blocked`:
- WP02 is merged, so `@sancho/core` exports `LanguageEntry`, `CapabilityTier`, `ReviewStatus`, `loadRegistry` and `lookupLanguage`.
- FINAL-PLAN section 4 records the shadcn runtime helpers (open question Q1 in the report) and the Playwright test runner.
- The WP03 task file allows the paths listed in the report (open question Q5).

- [x] 1. tokens, theme and motion
  - [x] 1.1 In `apps/web`, install pinned `tailwindcss` 4.3.5, `@tailwindcss/vite` 4.3.5, `@base-ui/react` 1.9.0, `@phosphor-icons/react` 2.1.10 and `zod` 4.6.7, and dev-install `shadcn` 4.23.0, all with `--save-exact`. Add the workspace dependency `@sancho/core`. Add their rows to `docs/licences.md`.
    - _Requirements: 2.1, 2.4_
  - [x] 1.2 Create `src/ui/theme.css` with `@import "tailwindcss"` and an `@theme` block for colour, radius, spacing (touch 3.5rem), text body (1.125rem), duration and easing tokens, as in `design.md`. Add the dark overrides under `:root[data-theme="dark"]`, the large-text override under `:root[data-text="large"]`, and the reduced-motion rule. Add the Tailwind Vite plugin to `vite.config.ts`, and import `theme.css` from `src/main.tsx`.
    - _Requirements: 1.1, 1.2, 3.2_
  - [x] 1.3 Create `src/ui/contrast.test.ts`. It parses the token values from `theme.css`, computes WCAG contrast ratios, and checks each listed text and background pair in both themes.
    - _Requirements: 1.3_
  - [x]* 1.4 Write the fast-check test for Property 7 in `src/ui/contrast.property.test.ts`.
    - _Requirements: 1.3_

- [x] 2. shadcn components and Sancho components
  - [x] 2.1 Create `components.json` with the Base UI preset, `"iconLibrary": "phosphor"`, and aliases `ui` and `components` set to `@/ui`. Run `npx shadcn@4.23.0 add button card dialog sheet progress badge` to generate files into `src/ui/`. Build `src/ui/toast.tsx` by hand on the Base UI Toast primitive from `@base-ui/react`, without `sonner` (FINAL-PLAN cross-spec contracts). Remove any `lucide-react` import from the generated files and use Phosphor instead. Create `src/ui/utils.ts` if the generator does not.
    - _Requirements: 2.1, 2.4_
  - [x] 2.2 Create `src/ui/BigChoice.tsx` with `CHOICE_VALUES`, `BigChoice`, and `type="button"` on each control. Each control uses `min-h-14 min-w-14`. Create `src/ui/TierBadge.tsx` and `src/ui/StatusBanner.tsx` as in `design.md`. The `emergency` state uses `role="alert"`.
    - _Requirements: 2.2, 2.3, 2.5, 3.1_
  - [x] 2.3 Create `src/ui/components.test.tsx`. Render each component with `renderToStaticMarkup`. Check the five choices in order, the 56 px classes, the banner roles, and that every control has a text name.
    - _Requirements: 2.2, 2.3, 2.5, 3.1_
  - [x]* 2.4 Write the fast-check test for Property 5 in `src/ui/BigChoice.property.test.tsx`.
    - _Requirements: 2.2_
  - [x] 2.5 Create `src/ui/icons.test.ts`. It scans `apps/web/src` for any `lucide` import or any `@font-face` icon font, and expects zero matches. Imports of `@phosphor-icons/react` must name each icon.
    - _Requirements: 2.4_

- [x] 3. string catalogs and language resolution
  - [x] 3.1 Create `src/i18n/strings/en.json`, `hi.json`, `ta.json` and `ar.json` with the same keys: at least `choice.*`, `tier.*` for the six tiers, `banner.*`, `notice.notReviewed` and the clinical keys `consent.intro`, `redflag.intro` and `medicine.intro`. Mark each clinical key with its `clinical` kind. Mark translations that have not been reviewed as `machine_draft` or `missing`.
    - _Requirements: 4.5, 4.6_
  - [x] 3.2 Create `src/i18n/catalog.ts` with `CLINICAL_KINDS`, `parseCatalog` (zod, strict) and `StringKey`. Create `src/i18n/resolve.ts` with `resolveString`, `documentAttributes` and `applyDocumentLanguage`, following the rules in `design.md`. Test with synthetic catalogs in `src/i18n/resolve.test.ts`. Check that all four catalogs have the same keys.
    - _Requirements: 4.1, 4.5, 4.6_
  - [x]* 3.3 Write fast-check tests for Properties 1 to 4 in `src/i18n/resolve.property.test.ts`.
    - _Requirements: 4.1, 4.5, 4.6_
  - [x] 3.4 Create `src/i18n/fonts.ts` with `SCRIPT_FONTS` and `loadScriptFont`. Vendor the woff2 subsets for Devanagari, Tamil and Arabic under `src/i18n/fonts/` with one CSS file per script. Add the OFL row to `docs/licences.md` for each font family (open question Q3). Test that `loadScriptFont` resolves to `"system"` when an import fails.
    - _Requirements: 4.4_
  - [x] 3.5 Create `src/ui/logical.test.ts`. It scans `src/ui` and `src/i18n` for physical direction classes and CSS properties, and expects none. Use `ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-` and `text-start`.
    - _Requirements: 4.2_
  - [x]* 3.6 Write the fast-check test for Property 8 in `src/ui/logical.property.test.ts`.
    - _Requirements: 4.2_
  - [x] 3.7 Check that the Arabic and Tamil catalogs render 40% longer strings at 360 px without clipping. Use the `stretch=1` gallery mode in task 5.2. Record the result in the report.
    - _Requirements: 4.3_

- [x] 4. preferences and document language
  - [x] 4.1 Create `src/i18n/prefs.ts` with `LARGE_TEXT_KEY`, `readLargeText`, `writeLargeText` and `applyTextSize`. Wire them into `App.tsx`, so that `applyDocumentLanguage` and `applyTextSize` run on load and on each change. Test with a fake `Storage` in `src/i18n/prefs.test.ts`.
    - _Requirements: 1.2, 4.1_
  - [x]* 4.2 Write the fast-check test for Property 6 in `src/i18n/prefs.property.test.ts`, and for Property 4 on `documentAttributes`.
    - _Requirements: 1.2, 4.1_

- [x] 5. gallery route
  - [x] 5.1 Create `src/routes/design/route.ts` (`isDesignRoute`) and `src/routes/design/DesignGallery.tsx`. The gallery renders every component, the labels for the four demo languages, the tier badge, and the banner states. It reads `lang`, `theme`, `text` and `stretch` from the URL, with defaults for unknown values. In `App.tsx`, load the gallery with `React.lazy` only when `isDesignRoute` matches.
    - _Requirements: 5.1, 5.2_
  - [x] 5.2 Create `e2e/design.spec.ts` and `playwright.config.ts` in `apps/web`. The config starts `vite preview` on the built output and stops it after the run. Test these cases:
    - axe on the 16 gallery configurations, expecting zero serious or critical violations.
    - At 360 by 640, with 4x CPU throttling and slow 3G through CDP, `stretch=1` in all four languages gives no clipping and no horizontal scroll.
    - Every control is at least 56 by 56 px, and each has a visible focus ring.
    - With `reducedMotion: "reduce"`, the transition duration is 0 s.
    - The DesignGallery output file is absent from the initial route. Read `dist/.vite/manifest.json` and use `initialRouteFiles` from `scripts/lib/size.mjs`.
    - _Requirements: 3.1, 3.2, 3.3, 4.3, 5.1, 5.2_

- [ ] 6. verification
  - [ ] 6.1 Run `npm run typecheck -w apps/web`, `npm test -w apps/web`, `npm run build -w apps/web`, `npx playwright test -c apps/web/playwright.config.ts`, and `npm run gates`. Put each command and its result in the report. Commit `WP03 6`.
    - _Requirements: 1.1, 2.1, 3.3, 5.1_

