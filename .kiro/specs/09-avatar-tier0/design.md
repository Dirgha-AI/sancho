# Design: 09-avatar-tier0

## Overview

S09 adds the Tier 0 mascot: an inline SVG character whose mouth follows the audio of one app `HTMLMediaElement`. Mouth shapes come from `@met4citizen/headaudio` visemes, with an amplitude fallback. All code lives in `apps/web/src/avatar/` and loads as one lazy chunk. The avatar is decoration. An error boundary wraps it, the emergency screen never mounts it, and a settings flag stops any avatar code from loading.

Inputs: `requirements.md` (R1 to R4), `FINAL-PLAN.md` section 4, `.kiro/steering/tech-stack.md`, and `.kiro/specs/01-foundation/design.md`. From 01 this spec reuses `App` (`apps/web/src/App.tsx`), `gzipBytes`, `evaluateSizes`, `AVATAR_CHUNK_LIMIT_BYTES`, `findBoundaryViolations`, `evaluateLicences`, and the `docs/licences.md` header `| Name | Version | Licence | Purpose |`. Spec 03 has no design yet, so this design reads none from it (see the S09 report). S09 adds no endpoint, so `DEMO_MODE` does not apply.

Key decisions:

- **D1.** The Mascot loads only through `React.lazy(() => import("./Mascot"))`. Static files in `avatar/` never import `@met4citizen/headaudio`. `headaudioAdapter.ts` is the only file that imports the package, and it is itself loaded by dynamic import.
- **D2.** The audio graph is created once per element (a `WeakMap`). The element's source node always connects to `destination`, and the analyser is a side branch. A failed avatar therefore cannot silence or delay audio (R2.3).
- **D3.** Timing and mapping rules are pure functions in `mouth.ts`. They are tested without a browser.
- **D4.** `shouldMountAvatar` returns false for the emergency screen and when the setting is off. `AvatarSlot` checks it before it calls the lazy import.
- **D5.** The setting lives in `localStorage` under `vc.avatar.enabled`, as a boolean. It is read synchronously at first render, before the Dexie database opens. It holds no health data. Default: on.
- **D6.** With reduced motion, the speaking indicator is three static arcs beside the mouth at fixed opacity. Nothing animates.
- **D7.** The animation loop uses `requestAnimationFrame` with a minimum gap of 1000/30 ms. It stops when `document.visibilityState` is `hidden`.

## Architecture

```mermaid
flowchart LR
  SCR[Screen from spec 04] --> SLOT[AvatarSlot: static]
  SLOT -->|shouldMountAvatar false| NONE[renders nothing]
  SLOT --> BND[AvatarBoundary: static]
  BND --> SUS[Suspense fallback null]
  SUS -. lazy import .-> MASC[Mascot chunk: src/avatar/Mascot.tsx]
  MASC --> DRV[createMouthDriver]
  DRV -->|primary| HA[headaudioAdapter.ts]
  DRV -->|on failure| AMP[amplitudeToMouth]
  HA --> GRAPH[audioGraph.ts: WeakMap per element]
  AMP --> GRAPH
  APP[App audio element] --> GRAPH
  GRAPH --> OUT[AudioContext destination]
```

## Components and Interfaces

Files in `apps/web/src/avatar/`:
`types.ts`, `guard.ts`, `mouth.ts`, `audioGraph.ts`, `headaudioAdapter.ts`, `mouthDriver.ts`, `Mascot.tsx`, `AvatarBoundary.tsx`, `AvatarSlot.tsx`, `settings.ts`, and tests under `apps/web/src/avatar/__tests__/`.

```ts
// types.ts
export const MASCOT_STATES = ["idle", "listening", "thinking", "speaking", "offline"] as const;
export type MascotState = (typeof MASCOT_STATES)[number];
export const VISEMES = ["rest", "open", "wide", "round", "narrow", "closed"] as const;
export type Viseme = (typeof VISEMES)[number];
export type MouthSource = "headaudio" | "amplitude" | "none";
export interface MascotProps {
  readonly state: MascotState;
  readonly audio: HTMLMediaElement | null; // the app element to follow; null means no mouth movement
}
export interface MouthDriver {
  readonly source: MouthSource;
  current(): Viseme;
  subscribe(listener: (v: Viseme) => void): () => void;
  dispose(): void;
}

// guard.ts
export const EMERGENCY_SCREEN_ID = "emergency" as const; // must equal the route id from spec 04
export interface AvatarMountInput { readonly screen: string; readonly enabled: boolean }
export function shouldMountAvatar(input: AvatarMountInput): boolean; // enabled && screen !== EMERGENCY_SCREEN_ID

// mouth.ts (pure)
export const FRAME_MIN_GAP_MS = 1000 / 30;
export const AMPLITUDE_OPEN_THRESHOLD = 0.05;
export const BLINK_MIN_MS = 2000;
export const BLINK_MAX_MS = 6000;
export function mapHeadAudioViseme(name: string): Viseme; // unknown names map to "rest"
export function amplitudeToMouth(rms: number): "open" | "closed"; // "open" iff rms is finite and >= threshold
export function nextBlinkDelayMs(random: () => number): number; // BLINK_MIN_MS + random() * (BLINK_MAX_MS - BLINK_MIN_MS)
export function shouldRenderFrame(nowMs: number, lastFrameMs: number | null): boolean;

// audioGraph.ts
export interface FollowGraph {
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly source: MediaElementAudioSourceNode;
}
export type CreateGraph = (element: HTMLMediaElement) => FollowGraph;
// Returns the cached graph for the element, or creates one with `create`. The source
// node is connected to context.destination before this returns.
export function getFollowGraph(element: HTMLMediaElement, create?: CreateGraph): FollowGraph;

// headaudioAdapter.ts (the only file that imports @met4citizen/headaudio)
export interface VisemeAdapter {
  connect(graph: FollowGraph): Promise<void>;
  onViseme(listener: (name: string) => void): () => void;
  dispose(): void;
}
export function createHeadAudioAdapter(): Promise<VisemeAdapter>; // rejects if the package fails to load

// mouthDriver.ts
export const HEADAUDIO_INIT_TIMEOUT_MS = 3000;
// Tries headaudio first. On a throw, a rejection or a timeout, returns an amplitude driver
// that reads the analyser. Never throws.
export function createMouthDriver(element: HTMLMediaElement, adapterLoader?: () => Promise<VisemeAdapter>): Promise<MouthDriver>;

// settings.ts
export const AVATAR_SETTING_KEY = "vc.avatar.enabled" as const;
export interface AvatarSettings { read(): boolean; write(enabled: boolean): void }
// read() returns the stored value only when it is "true" or "false". Anything else, or a
// storage exception, returns true (default on).
export function createAvatarSettings(storage: Pick<Storage, "getItem" | "setItem">): AvatarSettings;

// Mascot.tsx (default export, loaded lazily)
export default function Mascot(props: MascotProps): React.JSX.Element;
// <svg aria-hidden="true" focusable="false" data-state={state} data-mouth={viseme} data-mouth-source={source}>

// AvatarBoundary.tsx
export class AvatarBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  static getDerivedStateFromError(): { failed: true };
  render(): React.ReactNode; // renders null when failed
}

// AvatarSlot.tsx
export interface AvatarSlotProps extends MascotProps { readonly screen: string; readonly enabled: boolean }
// Returns null when shouldMountAvatar is false. Otherwise renders AvatarBoundary > Suspense(fallback null) > lazy Mascot.
export function AvatarSlot(props: AvatarSlotProps): React.JSX.Element | null;
```

Mascot visual rules: the character is an original rounded shape with two dot eyes and a mouth path. It has no face of a real person and no text. The five states differ by shape: idle is still with a blink, listening has a raised ear arc, thinking shows three dots moving in an arc, speaking shows the sound arcs, and offline shows a crossed-out cloud. Colours are fixed and do not change between frames (R4.3). No icons are imported. The arcs and marks are inline SVG paths.

## Data Models

- `MascotState`: five strings, listed in `MASCOT_STATES`.
- `Viseme`: six strings, listed in `VISEMES`.
- `FollowGraph`: one per `HTMLMediaElement`. Lives in a `WeakMap`, so it is released with the element.
- `MouthDriver.source`: `"headaudio"` once the adapter connects, `"amplitude"` after fallback.
- Constants: `FRAME_MIN_GAP_MS` (33.33), `AMPLITUDE_OPEN_THRESHOLD` (0.05 RMS), `BLINK_MIN_MS` (2000), `BLINK_MAX_MS` (6000), `HEADAUDIO_INIT_TIMEOUT_MS` (3000).
- Budgets: avatar chunk 30720 bytes gzip (`AVATAR_CHUNK_LIMIT_BYTES`). Measured on the chunk keyed `src/avatar/Mascot.tsx` in the Vite manifest, plus that chunk's own CSS. Shared React code stays in the initial route.

## Correctness Properties

Each property runs as a fast-check test in an optional sub-task.

**Property 1.** For any string `name`, `mapHeadAudioViseme(name)` returns one member of `VISEMES`, and returns `"rest"` when `name` is not a key of the mapping table. _Validates: Requirements 2.1_
**Property 2.** For any number `rms`, `amplitudeToMouth(rms)` returns `"open"` if and only if `rms` is finite and `rms >= AMPLITUDE_OPEN_THRESHOLD`. Otherwise it returns `"closed"`. _Validates: Requirements 2.2_
**Property 3.** For any `random` function that returns values in [0, 1), `nextBlinkDelayMs(random)` returns a number in [2000, 6000]. _Validates: Requirements 1.3_
**Property 4.** For any non-decreasing sequence of frame timestamps, the frames that `shouldRenderFrame` accepts are at least 33.33 ms apart, and no 1000 ms window contains more than 30 accepted frames. _Validates: Requirements 4.1_
**Property 5.** For any sequence of `getFollowGraph` calls for one element, the factory runs at most once. For any created graph, the source node is connected to `context.destination` before `getFollowGraph` returns. _Validates: Requirements 2.3_
**Property 6.** For any stored value, `createAvatarSettings(...).read()` returns a boolean. It returns `false` only for the stored string `"false"`. For a storage that throws, it returns `true`. _Validates: Requirements 3.4_
**Property 7.** For any `screen` string and any `enabled` boolean, `shouldMountAvatar` returns true if and only if `enabled` is true and `screen` is not `EMERGENCY_SCREEN_ID`. _Validates: Requirements 3.3, 3.4_
**Property 8.** For any `Error` value thrown while rendering the Mascot, `AvatarBoundary` renders null, and a sibling element rendered next to it in the same tree still renders. _Validates: Requirements 3.2_

## Error Handling

- **Headaudio load or init failure.** `createMouthDriver` catches the rejection or timeout, logs nothing that contains audio or health data, and returns the amplitude driver. The state stays `"amplitude"` for the session.
- **Analyser or context failure.** If `getFollowGraph` throws, the driver returns a closed-mouth driver with `source: "none"`. The app element is not touched.
- **Render failure.** `AvatarBoundary` catches it and renders null. A chunk load failure in `React.lazy` reaches the same boundary.
- **Audio autoplay.** The `AudioContext` is created on the first `play` event of the followed element. If the context is `suspended`, the mouth stays closed. Audio keeps playing through the element.
- **Settings.** Storage exceptions and non-boolean values fall back to on (R3.4 needs a stored value, not a crash).
- **Logs.** No avatar module writes to the console in production. Errors go to the boundary only, with the message "avatar unavailable". No error text, audio data or element content is included.

## Testing Strategy

- **Vitest (node environment, `apps/web`):** pure functions in `mouth.ts`, `guard.ts`, `settings.ts` with a fake storage, `audioGraph.ts` with a fake factory, and `mouthDriver.ts` with a rejecting adapter loader. Properties 1 to 7 run here (optional sub-tasks).
- **Vitest server rendering:** `react-dom/server` renders `Mascot` for each state. Tests check `aria-hidden="true"`, `data-state`, no text nodes, no fill colour change, and no imports from `lucide-react` or icon fonts. Property 8 is covered by rendering `AvatarBoundary` around a throwing child through the class's `getDerivedStateFromError`.
- **Import hygiene test:** a Vitest test scans `avatar/*.ts(x)` files other than `headaudioAdapter.ts` and `Mascot.tsx` for `@met4citizen/headaudio` and expects zero matches. It also scans `apps/web/src/App.tsx` and other non-avatar files for `avatar/` imports other than `AvatarSlot`.
- **Playwright (Chromium, `apps/web/src/avatar/e2e/avatar.spec.ts`):** runs against `vite preview` started by the Playwright `webServer` option. Viewport 360x640, CPU throttled 4x and network slow 3G through the Chromium DevTools protocol. Checks: the avatar chunk is not requested when the setting is off (R3.4). The emergency route has no mascot element (R3.3). A route abort on the chunk URL leaves the heading visible (R3.2). A route abort on the headaudio model file yields `data-mouth-source="amplitude"` (R2.2). `@axe-core/playwright` reports zero violations with the mascot shown (R4.3).
- **Budget:** `npm run size` must report the avatar chunk at or below 30720 bytes gzip (R3.1). The initial route stays at or below 307200 bytes.
- **Fixtures:** a synthetic tone generated in the test as a WAV blob. No speech, no patient data.
- **Reduced motion:** Playwright with `reducedMotion: "reduce"` checks that the SVG has no `<animate>` elements and no CSS animation, and that the speaking arcs are present (R4.2).
