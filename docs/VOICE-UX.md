# Voice UX

This document describes the patient and clinician voice interaction slice in
`apps/web`. It is written to stay honest about what is implemented and tested
and what still needs a real Android device.

## What ships in this slice

### Hold-to-talk with a tap mirror

`apps/web/src/voice/HoldToTalk.tsx` renders a large 64 px control with a pure
gesture reducer in `apps/web/src/voice/voiceUx.ts`:

- **Press and hold** starts listening on press and stops on release once the
  press reaches `HOLD_THRESHOLD_MS` (350 ms).
- **Quick tap** latches listening on (the tap mirror); the next tap stops it.
- **Keyboard** Space/Enter mirror the same gesture; **Escape** and pointer
  cancel stop immediately.
- The button exposes `aria-pressed`, an accessible label, an optional
  described-by hint, and a `data-reduced-motion` marker. `QuestionView` passes
  the resolved locale copy and connects the control to the existing intake
  reducer.

### Spoken TTS read-back

`apps/web/src/voice/ReadBackMirror.tsx` accepts an optional `speech` block and
renders `ReadBackSpeech`:

- Speech goes through a pluggable `TtsAdapter` (`apps/web/src/voice/ttsAdapter.ts`):
  `createWebSpeechTtsAdapter()` uses the device/browser speech engine;
  `FakeTtsAdapter` is the deterministic test double.
- When the device has no speech engine, the panel says so honestly
  (`data-tts-unavailable="true"`) and never claims to be speaking.
- **Offline / airplane mode:** the Web Speech adapter only accepts voices with
  `localService === true` when `navigator.onLine === false`. If only remote
  voices exist (or the voice list is empty), availability is
  `no_local_voice_offline` and nothing is spoken.
- The stop button is the **barge-in** control: it cancels the in-flight
  utterance through the adapter and flips the live status to stopped. A new
  read-back supersedes an old one; stale promises cannot overwrite the current
  status. `createBargeInController` cancels both TTS and an active recording.
- Timing uses an injected clock. `VOICE_LATENCY_BUDGET_MS` pins the design
  targets (read-back start 400 ms, barge-in stop 200 ms, repair prompt 300 ms,
  dictation apply 250 ms) and telemetry records `withinBudget`.

### Teach-back prompt

`TeachBackPrompt` is rendered inside the read-back mirror when the caller
supplies localized copy. It asks the person to say back what they understood,
sets `lang`/`dir` from the language registry (Arabic renders `dir="rtl"`), and
is exposed as a polite live region.

### System-initiated repair

`evaluateTranscriptResult` in `apps/web/src/voice/voiceUx.ts` classifies a voice
result as accepted or as repair:

- empty/whitespace transcript -> `empty`;
- `hadSpeech: false` -> `no_speech`;
- confidence below `LOW_CONFIDENCE_THRESHOLD` (0.55) -> `low_confidence`.

`VoiceRepairNotice` renders the plain-language prompt as an assertive alert
(`role="alert"`, `aria-live="assertive"`). `QuestionView` suppresses the
read-back mirror for a repair result and lets the patient speak again. The
intake answer now keeps the provider confidence (`asrConfidence`) so the check
is deterministic.

### Clinician dictation in prescription fields and fact rows

- `apps/web/src/clinician/model/dictation.ts` holds the pure state machine:
  `dictating -> pending_confirm -> confirmed | rejected`, with `repair` and
  `unavailable` states.
- A dictation result is never applied on arrival. The clinician sees the
  dictated text with **Apply dictation** and **Discard dictation** buttons;
  reject/unconfirmed sessions are no-ops for both `applyDictationToPrescription`
  and `applyDictationToFact`.
- Confirming a prescription field sets it to source `dictated`, confirmed. The
  prescription approval gate still refuses any unconfirmed non-typed field.
- Confirming a fact row goes through `applyFactDecision` as an audited
  `fact_edited` event, preserving the original evidence text.
- `DictationControl` reports a missing speech-recognition engine honestly and
  renders repair as an alert. `createBrowserDictationProvider` wraps the
  browser SpeechRecognition API when present.

## Privacy and telemetry

- Voice telemetry (`apps/web/src/voice/voiceTelemetry.ts`) is allowlisted:
  only surface, locale, adapter name, outcome, timing, repair reason and
  offline flag can be recorded. `sanitizeVoiceTelemetry` drops any extra
  property, so transcript text, medicine names, case ids or audio metadata
  cannot enter a log buffer.
- Adapters never log utterance text. `FakeTtsAdapter.metadata` stores only
  locale/outcome/timing.
- Synthetic data only in tests and fixtures.

## Accessibility

- Reduced-motion is honoured through `prefers-reduced-motion` and explicit
  `reducedMotion` props on `VoiceOrb`, `HoldToTalk`, `ReadBackSpeech`,
  `TeachBackPrompt`, `VoiceRepairNotice` and `DictationControl`.
- Live regions: read-back mirror (`aria-live="polite"`), speech status
  (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`), teach-back
  (`aria-live="polite"`), repair (`role="alert"`, assertive), dictation pending
  (`role="group"`, polite) and dictation repair (`role="alert"`, assertive).
- Language direction comes from the shared language registry; Arabic surfaces
  carry `lang="ar" dir="rtl"`.
- Tap targets: hold-to-talk 64 px, read-back play/stop and mirror choices at
  least 56 px; clinician dictation controls at least 48 px.

## Tests

Targeted commands (from the repository root):

```bash
cd apps/web
npx vitest run src/voice/voiceUx.test.ts src/voice/VoiceUx.test.tsx \
  src/voice/ReadBackMirror.test.tsx src/voice/VoiceOrb.test.tsx \
  src/clinician/model/dictation.test.ts src/clinician/screens/DictationControl.test.tsx \
  src/clinician/screens/ClinicianScreens.test.tsx src/clinician/strings.test.ts \
  src/clinician/model/clinician.property.test.ts src/clinician/model/voiceIntent.test.ts \
  src/i18n/resolve.test.ts src/i18n/useStrings.test.tsx \
  src/intake/machine.test.ts src/patient-face-leaks.test.tsx
npx tsc --noEmit -p tsconfig.json
```

Covered by the tests:

- hold-to-talk press-and-hold, quick-tap latch, second-tap stop, keyboard and
  cancel paths;
- system-initiated repair for empty, no-speech and low-confidence results;
- fake-adapter TTS read-back, honest unavailable, barge-in stop, superseding a
  previous utterance, and fake-clock latency budgets;
- offline/airplane local-voice path and remote-only/empty-voice unavailable
  paths;
- sanitized telemetry with no transcript/PHI in metadata;
- per-locale copy and direction for `en`, `hi`, `ta`, `ar` (RTL), reduced
  motion and screen-reader live regions;
- clinician dictation confirm, reject, repair, unavailable and audited fact
  edit paths, plus UI markup for prescription fields and fact rows.

## Remaining / not verified here

- **Android device smoke is not runnable in this environment**: microphone
  permission, foreground service, background audio, TalkBack and real
  on-device speech engine behaviour still need a physical/emulator pass.
- **Offline STT** is a separate speech-pack sprint; this slice only makes the
  offline *TTS read-back* path honest and local-voice-only.
- Browser SpeechRecognition and Web Speech voice lists are mocked in unit
  tests; real Chrome/Android engine quirks (silent `speak`, late voices) still
  need a device check.
- Non-English voice copy in this slice is `machine_draft` and has not had
  native-speaker clinical sign-off.
- No latency measurement on real hardware yet; budgets are enforced with the
  injected fake clock in unit tests.
