# Tasks: 09-avatar-tier0

Commit after each top-level task with the prefix `WP09 <n>:`. Never push. Property sub-tasks are optional (`- [ ]*`).
Allowed paths: `apps/web/src/avatar/**`. Tasks 1 and 7 also need the paths listed in the S09 report, which the orchestrator must approve first.

- [x] 1. Dependency and licence row
  - [x] 1.1 Add `@met4citizen/headaudio` 1.1.0 as an exact pin in `apps/web/package.json`. Add its row to `docs/licences.md` (MIT, purpose: viseme mouth shapes). Read the package README and type declarations after install. Record the viseme names and the load API in a comment at the top of `headaudioAdapter.ts`.
    _Requirements: 2.1, 3.1_
  - Commit: `WP09 1: add headaudio 1.1.0 and licence row`

- [x] 2. Types and pure mouth logic
  - [x] 2.1 Create `types.ts` (`MASCOT_STATES`, `MascotState`, `VISEMES`, `Viseme`, `MouthSource`, `MascotProps`, `MouthDriver`) and `guard.ts` (`EMERGENCY_SCREEN_ID`, `AvatarMountInput`, `shouldMountAvatar`).
    _Requirements: 1.2, 3.3_
  - [x] 2.2 Create `mouth.ts` with `FRAME_MIN_GAP_MS`, `AMPLITUDE_OPEN_THRESHOLD`, `BLINK_MIN_MS`, `BLINK_MAX_MS`, `mapHeadAudioViseme`, `amplitudeToMouth`, `nextBlinkDelayMs` and `shouldRenderFrame`. Add example tests in `__tests__/mouth.test.ts`.
    _Requirements: 1.3, 2.1, 2.2, 4.1_
  - [ ]* 2.3 Property tests 1 to 4 in `__tests__/mouth.property.test.ts` with fast-check.
    _Requirements: 1.3, 2.1, 2.2, 4.1_
  - Commit: `WP09 2: add avatar types and pure mouth logic`

- [x] 3. Audio graph and mouth driver
  - [ ] 3.1 Create `audioGraph.ts`. `getFollowGraph` caches one graph per element in a `WeakMap`. It connects the source node to `context.destination` before returning, and it connects the analyser as a side branch. Accept an injected `CreateGraph` for tests.
    _Requirements: 2.3_
  - [ ] 3.2 Create `headaudioAdapter.ts` with `createHeadAudioAdapter`. It is the only file that imports `@met4citizen/headaudio`, and the import is dynamic inside the function. Its rejection path is the failure case for R2.2.
    _Requirements: 2.1, 2.2_
  - [ ] 3.3 Create `mouthDriver.ts` with `createMouthDriver`. It tries the adapter with a `HEADAUDIO_INIT_TIMEOUT_MS` timeout. On a throw, a rejection or a timeout, it returns the amplitude driver, which reads RMS from the analyser on each frame. It never throws.
    _Requirements: 2.1, 2.2, 2.3_
  - [ ]* 3.4 Property test 5 in `__tests__/audioGraph.property.test.ts`, and an example test in which the adapter loader rejects and the driver reports `source: "amplitude"`.
    _Requirements: 2.2, 2.3_
  - Commit: `WP09 3: add audio graph and mouth driver with fallback`

- [x] 4. Mascot SVG and state machine
  - [ ] 4.1 Create `Mascot.tsx` as the default export. It renders an original SVG with six mouth paths and five state shapes, with no text. The root element has `aria-hidden="true"`, `focusable="false"`, `data-state`, `data-mouth` and `data-mouth-source`. Blinking uses a `setTimeout` chain driven by `nextBlinkDelayMs`. Animation uses `requestAnimationFrame` gated by `shouldRenderFrame`, and it stops when `document.visibilityState` is `hidden`. With `matchMedia("(prefers-reduced-motion: reduce)")` matching, render a static face and, while speaking, three static arcs at fixed opacity. Use fixed fill colours. Do not import any icon package.
    _Requirements: 1.1, 1.2, 1.3, 2.1, 2.3, 4.1, 4.2, 4.3_
  - [ ] 4.2 Create `__tests__/mascot.test.tsx` with `react-dom/server`. Render each state and check `aria-hidden`, `data-state`, the absence of text nodes, the absence of `<animate>` in reduced motion, and that the source file contains no `lucide` or `@phosphor-icons` import.
    _Requirements: 1.2, 4.2, 4.3_
  - Commit: `WP09 4: add mascot SVG and state machine`

- [x] 5. Host, boundary and settings
  - [ ] 5.1 Create `settings.ts` with `AVATAR_SETTING_KEY` and `createAvatarSettings`. Default on. Only the stored strings `"true"` and `"false"` count, and a storage exception returns true.
    _Requirements: 3.4_
  - [ ] 5.2 Create `AvatarBoundary.tsx` (class with `getDerivedStateFromError`, renders null after an error) and `AvatarSlot.tsx`. `AvatarSlot` returns null unless `shouldMountAvatar` is true. Only then does it render `AvatarBoundary`, a `Suspense` with a null fallback, and `lazy(() => import("./Mascot"))`. The lazy factory is created inside the mount branch, so no import runs when the avatar is off or on the emergency screen.
    _Requirements: 3.1, 3.2, 3.3, 3.4_
  - [ ]* 5.3 Property tests 6, 7 and 8 in `__tests__/host.property.test.ts`. Add a test that the import scan finds no `@met4citizen/headaudio` outside `headaudioAdapter.ts` and `Mascot.tsx`.
    _Requirements: 3.2, 3.3, 3.4_
  - Commit: `WP09 5: add avatar host, error boundary and settings`

- [x] 6. Budget checks
  - [ ] 6.1 Run `npm run build`. Confirm the Vite manifest has a dynamic entry for `src/avatar/Mascot.tsx` and that `App.tsx` does not import it statically. If `scripts/size.mjs` does not yet pass that chunk to `evaluateSizes`, record it as a blocker in the report. Do not edit `scripts/`.
    _Requirements: 3.1_
  - [ ] 6.2 Run `npm run size` and record the avatar chunk gzip size and the initial route size in the report. Pass means the avatar chunk is at or below 30720 bytes.
    _Requirements: 3.1_
  - Commit: `WP09 6: verify avatar chunk budget` (only if files change)

- [ ] 7. Browser checks (needs the paths approved in the S09 report)
  - [ ] 7.1 Create `apps/web/src/avatar/e2e/avatar.spec.ts` and a Playwright config. Use a 360x640 viewport, 4x CPU throttling and slow 3G through the Chromium DevTools protocol. Route aborts simulate a failed chunk and a failed headaudio model. Assert: no chunk request when the setting is off; no mascot on the emergency route; the heading still shows when the chunk fails; `data-mouth-source="amplitude"` when the model fails.
    _Requirements: 3.2, 3.3, 3.4, 2.2_
  - [ ] 7.2 Add an `@axe-core/playwright` check with the mascot shown, and a `reducedMotion: "reduce"` check for no animation and the presence of the speaking arcs. Use a synthetic WAV tone as the audio source.
    _Requirements: 4.2, 4.3_
  - Commit: `WP09 7: add avatar browser checks`

- [x] 8. Gate run and report
  - [ ] 8.1 Run `npm run gates` and record the result. Write `orchestration/reports/WP09.md` (60 lines or fewer). Stop after reporting.
    _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3, 3.4, 4.1, 4.2, 4.3_
  - Commit: `WP09 8: record gate results` (only if files change)
