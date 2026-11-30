# Requirements Document

## Introduction

The design system gives the patient and clinician screens one calm, accessible visual language: Apple-like restraint, Google-like clarity, shadcn/ui 4 components on Base UI, and Phosphor icons. It must work for elderly users, low literacy, large text, right-to-left scripts and 360 px screens on 2 GB Android phones.

## Glossary

- **Design_System**: the tokens, components and i18n helpers in `apps/web/src/ui` and `apps/web/src/i18n`.
- **String catalog**: per-language UI strings with a review status for each string.
- **Clinical string**: consent text, red-flag questions and medicine instructions.

## Requirements

### Requirement 1: Tokens and theme

**User Story:** As a patient with weak eyesight, I want large, high-contrast text, so that I can read every screen.

#### Acceptance Criteria

1. THE Design_System SHALL define colour, radius, spacing, type scale and motion tokens with the Tailwind CSS 4.3 `@theme` directive, in light and dark variants.
2. THE Design_System SHALL use 18 px body text by default and 22 px in large-text mode, and SHALL persist the large-text setting.
3. THE Design_System SHALL meet a contrast ratio of at least 4.5:1 for text and 3:1 for interactive boundaries and icons in both variants.

### Requirement 2: Components

**User Story:** As a patient who cannot read well, I want few, big, clearly labelled choices, so that I can answer without help.

#### Acceptance Criteria

1. THE Design_System SHALL provide shadcn/ui 4 components on Base UI, configured with `"iconLibrary": "phosphor"`: Button, Card, Dialog, Sheet, Toast, Progress and Badge.
2. THE Design_System SHALL provide `BigChoice` (Yes, No, Not sure, Repeat, Stop), `TierBadge` (shows a language's real capability tier) and `StatusBanner` (offline, pending, sent, emergency).
3. EVERY interactive control SHALL have a touch target of at least 56 by 56 CSS pixels.
4. THE Design_System SHALL import icons per icon from `@phosphor-icons/react`, and the production bundle SHALL contain no Lucide code and no icon font.
5. EACH patient screen SHALL show one primary action and no more than five choices at once.

### Requirement 3: Accessibility

**User Story:** As a screen-reader or keyboard user, I want every control to be reachable and named, so that I can use the app without touch.

#### Acceptance Criteria

1. EVERY interactive control SHALL show a visible focus indicator and have an accessible name in the active language.
2. WHEN the user prefers reduced motion, THE Design_System SHALL disable non-essential animation.
3. THE `/design` gallery route SHALL have zero serious or critical axe violations.

### Requirement 4: Languages, scripts and direction

**User Story:** As an Arabic or Tamil speaker, I want text in my script and direction, so that the app feels made for me.

#### Acceptance Criteria

1. WHEN the active language changes, THE Design_System SHALL set `lang` and `dir` on the document root from the Registry in `@sancho/core`.
2. THE Design_System SHALL use only logical CSS properties (inline and block start or end) for direction-dependent layout.
3. THE layout SHALL show strings 40% longer than English at 360 px width without clipping or horizontal scrolling.
4. THE Design_System SHALL lazy-load the Noto font for the active script and SHALL render with system fonts until it loads.
5. WHEN a clinical string has no reviewed translation in the active language, THE Design_System SHALL show the reviewed English or Hindi text with a visible "Not yet reviewed in your language" notice and an audio or icon cue, and SHALL NOT show machine-translated clinical text as if it were reviewed.
6. WHEN a non-clinical string is missing, THE Design_System SHALL fall back to English and record the missing key in development builds.

### Requirement 5: Gallery

**User Story:** As the orchestrator, I want one page that shows every component in every demo language, so that screenshots and audits are cheap.

#### Acceptance Criteria

1. THE web app SHALL provide a `/design` route that renders every component in `en`, `hi`, `ta` and `ar`, in both themes and in large-text mode.
2. THE `/design` route SHALL NOT be part of the initial patient route bundle.
