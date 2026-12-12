# Licence register

Every dependency that ships (or runs) with this repository gets one row here, in the
same commit that adds it. `npm run licences` checks each direct dependency against
this table and the allowlist in `scripts/lib/licences.mjs`; `npm run notices`
regenerates [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) from it.

No GPL, AGPL, SSPL or non-commercial licence is accepted in shipped code.

| Name | Version | Licence | Purpose |
|---|---|---|---|
| @axe-core/playwright | 4.14.0 | MPL-2.0 | Accessibility checks inside Playwright tests (dev only, not shipped; MPL-2.0 is on the allowlist) |
| @base-ui/react | 1.9.0 | MIT | Unstyled accessible primitives under the shadcn/ui components in apps/web |
| @capacitor/android | 8.6.2 | MIT | Android runtime integration for the Sancho Capacitor app |
| @capacitor/cli | 8.6.2 | MIT | Android project synchronization and build tooling (dev only) |
| @capacitor/core | 8.6.2 | MIT | Typed native bridge and guarded Capacitor runtime for apps/web |
| @hono/node-server | 2.1.9 | MIT | Node.js adapter that serves the Hono app on loopback |
| @met4citizen/headaudio | 1.1.0 | MIT | Audio-driven viseme mouth shapes for the Tier 0 mascot |
| @noble/hashes | 2.4.0 | MIT | BLAKE3 canonical hashing for governance receipts in packages/governance (server-side; small enough to also run in the browser) |
| @phosphor-icons/react | 2.1.10 | MIT | The only icon library for apps/web, imported per icon |
| @playwright/test | 1.65.1 | Apache-2.0 | End-to-end test runner for apps/web (dev only, not shipped) |
| @tailwindcss/vite | 4.3.5 | MIT | Tailwind CSS plugin for Vite |
| @types/node | 24.19.2 | MIT | Node 24 type definitions |
| @types/react | 19.3.0 | MIT | React type definitions |
| @types/react-dom | 19.3.0 | MIT | React DOM type definitions |
| @vitejs/plugin-react | 6.3.0 | MIT | React support for Vite |
| class-variance-authority | 0.7.1 | Apache-2.0 | Variant styles for the shadcn/ui button, badge and card components |
| clsx | 2.1.1 | MIT | Joins conditional class names in apps/web/src/ui/utils.ts |
| dexie | 4.4.7 | Apache-2.0 | Encrypted IndexedDB persistence for the offline shell |
| expo-thinking-orbs (VoiceOrb state pattern adapted, not a dependency) | adapted | MIT | State semantics for apps/web/src/voice/VoiceOrb.tsx (level drives listening/speaking only; error frozen). React Native/Skia code not copied |
| fast-check | 4.10.2 | MIT | Property-based tests |
| hono | 4.13.19 | MIT | HTTP gateway framework for apps/api |
| livekit-client | 2.26.0 | Apache-2.0 | WebRTC room client used by the (disabled) voice intake page in apps/web |
| livekit-server-sdk | 2.20.1 | Apache-2.0 | Issues LiveKit room tokens from apps/api for the (disabled) voice route |
| Noto Sans Arabic (arabic subset, weights 400 and 600, woff2) | 5.3.0 | OFL-1.1 | Arabic script font, lazy-loaded from apps/web/src/i18n/fonts. Vendored from @fontsource/noto-sans-arabic 5.3.0 (not a dependency). Licence text in apps/web/src/i18n/fonts/OFL-1.1.txt |
| Noto Sans Devanagari (devanagari subset, weights 400 and 600, woff2) | 5.3.0 | OFL-1.1 | Hindi and Hinglish script font, lazy-loaded from apps/web/src/i18n/fonts. Vendored from @fontsource/noto-sans-devanagari 5.3.0 (not a dependency). Licence text in apps/web/src/i18n/fonts/OFL-1.1.txt |
| Noto Sans Tamil (tamil subset, weights 400 and 600, woff2) | 5.3.0 | OFL-1.1 | Tamil script font, lazy-loaded from apps/web/src/i18n/fonts. Vendored from @fontsource/noto-sans-tamil 5.3.0 (not a dependency). Licence text in apps/web/src/i18n/fonts/OFL-1.1.txt |
| oxlint | 1.94.0 | MIT | Linter for the whole repository |
| pg | 8.23.1 | MIT | PostgreSQL driver for the Postgres deletion register in apps/api (loaded dynamically; embedder/server env-gated) |
| pipecat-voice-ui-kit (VoiceVisualizer smoothing pattern adapted, not a dependency) | adapted | BSD-2-Clause | One-pole exponential level smoothing pattern for apps/web/src/voice/VoiceOrb.tsx. Pipecat client code not copied |
| react | 19.3.1 | MIT | UI library for apps/web |
| react-dom | 19.3.1 | MIT | DOM renderer for apps/web |
| shadcn | 4.23.0 | MIT | CLI that generates the shadcn/ui component files in apps/web/src/ui (dev only) |
| tailwind-merge | 3.7.0 | MIT | Resolves conflicting Tailwind classes in apps/web/src/ui/utils.ts |
| tailwindcss | 4.3.5 | MIT | CSS utilities and `@theme` design tokens for apps/web |
| typescript | 7.0.2 | Apache-2.0 | Type checking for all workspaces |
| vite | 8.3.8 | MIT | Dev server and production bundler for apps/web |
| vite-plugin-pwa | 2.0.0 | MIT | Service worker, manifest and precache generation |
| vitest | 5.1.0 | MIT | Unit and property test runner |
| voice-visualizer-react (time-domain RMS pattern adapted, not a dependency) | adapted | MIT | getByteTimeDomainData RMS sampling pattern for the analyser path in apps/web/src/voice/VoiceOrb.tsx (johnfrench3 fork of YZarytskyi/react-voice-visualizer) |
| zod | 4.6.7 | MIT | Strict schemas and validation in packages/core and apps/api |
| zod | 4.6.7 | MIT | Strict schemas and validation in packages/core and apps/web (string catalogs) |
