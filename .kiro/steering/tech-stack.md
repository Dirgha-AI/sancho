---
inclusion: always
---
# Locked stack (decided 18 November 2026)

Do not swap libraries unless the orchestrator records the decision in FINAL-PLAN.md.

- Monorepo: npm workspaces with `apps/web`, `apps/api`, `packages/core`.
- Web: React 19.3, Vite 8, TypeScript strict, Tailwind CSS 4.3, shadcn/ui 4 on Base UI. `components.json` sets `"iconLibrary": "phosphor"`. Icons come from `@phosphor-icons/react` only, imported per icon. No Lucide, no icon fonts.
- Browser floor: Chrome or WebView 111 and later (Android 8+ with an updated Chrome). Test at 360x640 with 4x CPU throttling and slow 3G.
- Storage: Dexie 4 and Web Crypto AES-GCM with a non-extractable key. Offline: vite-plugin-pwa 2; if it fails with Vite 8, use Workbox directly and record the change in the report.
- Schemas: zod in `packages/core`, shared by web and api.
- API gateway: Hono and TypeScript, run locally. Provider adapters sit behind interfaces. Every endpoint has a deterministic `DEMO_MODE` fixture response.
- Online providers: Sarvam Saaras v4 (ASR, transcribe and translate), Bulbul v4 Flash (TTS), Sarvam Vision (OCR), Sarvam 105B for fact extraction. Keys come only from environment variables.
- Avatar Tier 0: inline SVG mascot with `@met4citizen/headaudio` visemes (MIT). Do not use `@beer-digital/lipsync-engine`; it is not on npm.
- Tests: Vitest, Playwright, `@axe-core/playwright`.
- Budgets: initial route 200 KB gzip or less (JS and CSS). Avatar chunk 30 KB gzip or less. Model packs are measured separately and never load in the initial route.
- Every new dependency gets a row in `docs/licences.md` (name, version, licence, purpose) in the same commit. No GPL, AGPL or non-commercial licences in shipped code.
- This machine has no GPU. Do not add anything that needs a local GPU.
