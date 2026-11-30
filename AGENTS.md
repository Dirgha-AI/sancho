# AGENTS.md

Engineering conventions for anyone — human or agent — working in this repository.

## Non-negotiable safety invariants

These override any feature request, refactor or deadline.

1. **Red-flag routing stays deterministic.** Emergency detection lives in `packages/core` as plain rules. Never route it through a model, a network call or a provider that can fail. A patient with chest pain must reach the emergency screen with no network and no API key.
2. **The clinician approval gate is server-side.** Do not move it into the UI, and do not add a path that produces a patient-facing instruction without an approved record.
3. **No diagnosis, no prescription.** Nothing patient-facing may name a medicine or a dose. OCR output is an unconfirmed candidate until a clinician verifies it.
4. **No real patient data.** Everything in `fixtures/`, tests and the demo is synthetic. Never commit real patient data, secrets or API keys — including in logs, snapshots or fixtures.
5. **Consent is per-permission.** Microphone, camera and cloud sharing are separate, recorded choices. With cloud sharing off, nothing leaves the device.

## Startup contract

The app must build, boot and show its main screen with **no `.env` file and no keys**. Every external provider is optional and must degrade to a local deterministic implementation with a visible notice. If you add a provider, add its fallback in the same change, and add the variable to `.env.example` with a placeholder.

## Architecture

- `packages/core` — shared contracts (Zod), language registry, safety rules, FHIR R4 export. No I/O, no framework imports.
- `apps/api` — Hono on Node. Routes validate with the core contracts. Provider selection happens in one place; routes never read `process.env` directly.
- `apps/web` — React 19 + Vite PWA. Offline state lives in an encrypted IndexedDB queue. The Capacitor shell in `apps/web/android` is a thin native wrapper, not a second implementation.

Keep the dependency direction `web → core ← api`. Never import API code into the web app.

## Internationalisation

- Every user-facing string goes through the string catalogs in `apps/web/src/i18n/strings/{en,hi,ta,ar}.json`, or through an explicit bilingual pair. No bare English literals in a screen.
- A screen must render entirely in the active language. If you add a language picker or a session language, publish it with `setAppLanguage` so every `useStrings` consumer follows it.
- Clinical strings carry a review status. Never present an unreviewed machine translation as reviewed; fall back and show the notice.

## Code style

- TypeScript, ESM, explicit types at module boundaries. `strictObject` Zod schemas for anything crossing a boundary.
- Default to no comments. Write one only when the *why* is non-obvious — a safety invariant, a hidden constraint, a workaround.
- No premature abstraction. Three similar lines beat a helper used once.
- Do not add fallbacks for states that cannot occur; validate at system boundaries only.

## Verification before you call anything done

```bash
npm run typecheck
npm test
npm run gates      # boundaries, licences, notices, size, PWA, security
```

`npm test` builds `packages/core` first. If you run a single workspace's tests directly and see `Failed to resolve entry for package "@sancho/core"`, build core first.

For UI changes, run the app and exercise the flow in a browser. Type checking proves the code compiles, not that the feature works.

## Commits

Conventional commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`). Keep a change scoped to one concern. Never commit `.env`, keystores, or generated media.