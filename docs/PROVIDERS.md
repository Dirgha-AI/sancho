# Providers — real ASR / TTS / chat wiring and the operator check

How the live speech and model providers are wired, which env vars configure
them, and how an operator verifies the configuration without printing a
secret. Demo fixtures are unchanged by this wiring: in demo mode the
scripted fixtures remain the floor, and a configured live key merges a real
slice over them (provenance and the retention note say which answered).

## The real path

```
server env (systemd EnvironmentFile / docker env)
  -> apps/api/src/server.ts            (reads the env names below)
  -> createApp options + deps          (apps/api/src/app.ts)
  -> createProviders                   (apps/api/src/providers/factory.ts)
  -> provider slices                   (apps/api/src/providers/*.ts)
  -> provider routes                   (apps/api/src/routes/providers.ts:
                                        consent -> language router -> timeout
                                        -> provenance -> response)
  -> upstream provider                 (key only in the outbound auth header)
```

Keys live only in the server environment. They are sent only as outbound
auth headers (`Authorization: Bearer …`, ElevenLabs `xi-api-key`, Sarvam
`api-subscription-key`, Gemini `x-goog-api-key`) — never to the client,
never in a URL, never in a log line. Logs and provenance carry the provider
and model names only, plus the retention note:
`Demo fixture. No provider was called and nothing left this machine.` for
fixture/scripted answers, and `Sent to the provider for this call only. …`
for a real provider answer (including on the demo domain).

`GET /v1/health` reports only `providers.configured` (a factory-level
boolean: in demo mode the fixtures make it true even with no key), and
`GET /v1/capabilities` reports the effective `providerMode`. Neither lists
which keys are present — that is the operator check below.

## Providers and the env vars that actually configure them

Server env var names only. Blank or whitespace-only means unconfigured,
matching the factory's `trim().length > 0` checks.

| Provider slice | Env var(s) | Routes | Notes |
|---|---|---|---|
| OpenRouter chat | `OPENROUTER_API_KEY` (+ optional `SANCHO_OPENROUTER_MODEL`) | chat | Server passes `demoFallback:false`; the chat route owns the demo-mode retry/scripted fallback. |
| OpenRouter ASR | `OPENROUTER_API_KEY` (+ optional `SANCHO_OPENROUTER_ASR_MODEL`) | asr | Same key as chat, separate slice. |
| HeyGen TTS (via OpenRouter) | `OPENROUTER_API_KEY` (+ optional `SANCHO_HEYGEN_TTS_MODEL` / `SANCHO_HEYGEN_TTS_VOICE`) | tts | Automatic fallback when an ElevenLabs call errors. There is no `HEYGEN_*` server env var. |
| ElevenLabs TTS | `ELEVENLABS_API_KEY` (+ optional `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL`) | tts | Read inside the provider module; wins over HeyGen TTS when set. |
| Nebius chat | `NEBIUS_API_TOKEN` (+ optional `SANCHO_NEBIUS_MODEL`) | chat | The server name is `NEBIUS_API_TOKEN`; setting the provider-docs name `NEBIUS_API_KEY` configures nothing here. |
| SubQ chat | `SUBQ_API_KEY` (+ optional `SANCHO_SUBQ_MODEL`) | chat | Read inside the provider module. |
| Gemini | `GEMINI_API_KEY` (+ optional `GEMINI_MODEL`) | ocr, extract, chat | Primary in `PROVIDER_MODE=gemini` (no key ⇒ whole factory unconfigured); gap-fill chat slice in other live branches. |
| Sarvam | `SARVAM_API_KEY` | asr, translate, tts, lid, ocr, extract | Default live mode (`PROVIDER_MODE=sarvam`). |
| Smallest.ai TTS | `SMALLEST_API_KEY` | tts | |
| Whisper ASR | `WHISPER_API_KEY` **and** `WHISPER_API_URL` | asr | Both required; either blank ⇒ `PROVIDER_MODE=whisper` is unconfigured. |
| Wispr Flow ASR | `WISPRFLOW_API_KEY` (+ optional `WISPRFLOW_API_URL`) | asr | |
| sancho-speech (self-hosted) | `SANCHO_SPEECH_URL` | asr, tts | No key; configured when the URL is non-blank. Merged last, so it wins ASR/TTS when set. |

Chat precedence in the factory (later slices win; see `factory.ts` for the
per-branch order): demo branch — Nebius > OpenRouter > SubQ > scripted demo
chat, with Gemini deliberately not merged; live branches — OpenRouter,
Nebius, SubQ, then the Gemini gap-fill, with Sarvam primary for the routes
it serves. TTS precedence: self-hosted sancho-speech last; before it,
ElevenLabs when its key is set, automatically falling back to HeyGen TTS
over OpenRouter on any ElevenLabs error.

## Modes and fail-closed behaviour

- **Demo mode** (`DEMO_MODE=true`, effective mode `demo`): fixtures answer
  unless a live key merges a real slice over them. Demo fixtures were not
  removed or changed by R2.
- **Live mode** (`DEMO_MODE=false`): `PROVIDER_MODE` defaults to `sarvam`.
  The `gemini`, `whisper` and `wisprflow` branches return no providers at
  all when their required env is missing; the `sarvam` branch still merges
  whatever optional slices are configured.
- **Per-route fail-closed:** a route whose slice is undefined answers
  `503 provider_unconfigured` and calls nothing — no fixture transcript, no
  fake speech. This covers `/v1/asr`, `/v1/lid`, `/v1/translate`,
  `/v1/tts`, `/v1/ocr` and `/v1/extract`.
- **Chat (R2):** in live mode, after the consent and guardrail refusals
  (which fire first, so a refusal never leaks configuration state), a chat
  route with no live chat provider configured answers
  `503 provider_unconfigured` instead of serving the scripted demo reply as
  a live answer. When a live chat provider *is* configured and the guard
  abstains to clinician review, the existing labelled degrade still
  applies: scripted text, `guard.decision=clinician_review` in the result,
  and `demo-fixture` provenance — never presented as a live reply.
- Provider errors map to typed errors (`provider_error`, `rate_limited`,
  `timeout`) with no upstream body echoed.

## Operator check: `scripts/check-providers.mjs`

Reports every slice above as `CONFIGURED` or `UNCONFIGURED` — booleans and
env-var names only, never values — and the effective `demoMode` /
`providerMode`. It makes no network calls.

```sh
# Current shell environment:
npm run check-providers

# The live systemd env file (values are read for presence only, never printed):
node scripts/check-providers.mjs --env-file /etc/sancho/sancho.env

# Machine-readable (still booleans only):
node scripts/check-providers.mjs --env-file /etc/sancho/sancho.env --json
```

Exit 0 means the report was produced (some providers legitimately stay
UNCONFIGURED in demo); exit 1 means the env file could not be read; exit 2
means a bad argument. Run it after any env change, before restarting the
service, and keep its output — it is safe to paste into an incident report.

Verified 2026-12-13 (R2): the check against the live env file reported the
OpenRouter slices and ElevenLabs TTS `CONFIGURED` and the remaining slices
`UNCONFIGURED`, by key presence only; a built-dist boot with that env (demo
mode, synthetic inputs, values never printed) then answered a chat and an
ASR call via OpenRouter and a TTS call via ElevenLabs, each with live
provenance. Unit tests cover the report
(whitespace-only counts as unconfigured, Whisper needs key + URL, the
Nebius env name, env-file parsing) and the fail-closed routes.

## ASR bake-off harness: `scripts/eval-asr.mjs` (X2)

Measures ASR providers against a golden set instead of asserting quality.
The golden set is the existing ASR demo fixtures
(`fixtures/api/asr/fixtures.json`, 5 references: `en`, `hi`, `hi-Latn`,
`ta`, `ar`) paired in file order with `fixtures/synthetic/audio/case-01.wav`
… `case-05.wav`. Those WAVs are 8 kHz tones — transport fixtures, not
speaker recordings (`fixtures/README.md`) — and the repo contains **no
speech audio at all**. That fact bounds every number below:

- **Fixture mode (default; the CI gate)** runs the `demo-fixture` provider
  (lookup by `fixtureId`, exactly as `providers/demo.ts`), makes no network
  call and needs no key. Its WER of 0 is a harness self-check of the
  normalisation / word-edit-distance / aggregation plumbing, **not** a
  speech-quality result.
- **Live mode (`--live`)** calls every *configured* live ASR provider using
  the exact app contracts (OpenRouter ASR `openai/whisper-large-v3-turbo`
  (override `SANCHO_OPENROUTER_ASR_MODEL`) returning `text`; Whisper URL
  `whisper-1` returning the custom endpoint's `transcript` field, as
  `whisper-http.ts` expects; Sarvam `saaras:v4` returning `transcript` —
  note `sarvam.ts` itself marks those paths/fields UNVERIFIED against
  Sarvam's API reference, so a first live Sarvam run must re-verify the
  contract before its numbers mean anything). On tone audio, live WER
  measures only "tones are not speech".
- WER is plain normalised word WER (NFC, lower-cased, punctuation dropped),
  aggregated corpus-style (total edits / total reference words, so it can
  exceed 100%); a failed call counts as all-deletions and increments
  `errors`. It gives no credit for orthographic variation, so Indic scores
  here are conservative and are **not** comparable to OI-WER (below).
  Latency is nearest-rank p50/p95 over attempted calls. Cost/call is `$0`
  for the fixture provider (no network call) and UNMEASURED live: no price
  table exists in this repo and no response here carries a price.
- Reports hold counts, WER, latencies and error kinds only — no transcript
  text, no env values, no upstream bodies. Exit 1 if any measured provider
  reported a call error; exit 2 on a bad argument.

```sh
npm run eval-asr                                             # fixture mode (CI-safe)
node scripts/eval-asr.mjs --env-file /etc/sancho/sancho.env  # booleans from the live env, still fixture-only
node scripts/eval-asr.mjs --live --env-file /etc/sancho/sancho.env --json   # operator live run
```

### Results (actual runs only; speech WER is UNMEASURED)

Run 2026-12-14 (X2), golden n=5, 43 reference words. Fixture mode and one
`--live` tone-transport run against the live env (values never printed):

| Provider | Mode | Configured (live env) | n | WER | Latency p50 / p95 | Cost/call |
|---|---|---|---|---|---|---|
| demo-fixture (`fixture-v1`) | fixture | n/a | 5 | 0.00% overall and per language (`en`/`hi`/`hi-Latn`/`ta`/`ar`) — harness self-check only | 0.0 ms / 0.3 ms (local) | $0 |
| openrouter-asr (`openai/whisper-large-v3-turbo`) | live, tone audio | CONFIGURED | 5 | 100.00% overall and per language on tones (expected: tones are not speech); **speech WER UNMEASURED** | 1002.7 ms / 1266.4 ms on 0.25 s clips (per language 597.4–1266.4 ms, n=1 each) | UNMEASURED |
| whisper-asr (`whisper-1`) | live | UNCONFIGURED | 0 | UNMEASURED | UNMEASURED | UNMEASURED |
| sarvam (`saaras:v4`) | live | UNCONFIGURED | 0 | UNMEASURED (contract also UNVERIFIED, see `sarvam.ts`) | UNMEASURED | UNMEASURED |

Template for future runs — copy this table, fill only from an actual
`--live` run, and add speech fixtures first (consented or synthetic
*speech* with human-checked references; never patient recordings, per
`fixtures/README.md`):

| Provider | Language | n (speech) | WER | Latency p50 / p95 | Cost/call | Run date / mode |
|---|---|---|---|---|---|---|
| openrouter-asr | en/hi/hi-Latn/ta/ar | UNMEASURED | UNMEASURED | UNMEASURED | UNMEASURED | — |
| whisper-asr | en/hi/hi-Latn/ta/ar | UNMEASURED | UNMEASURED | UNMEASURED | UNMEASURED | — |
| sarvam | en/hi/hi-Latn/ta/ar | UNMEASURED | UNMEASURED | UNMEASURED | UNMEASURED | — |

## Streaming ASR + confidence (X10)

`AsrProvider` (`apps/api/src/providers/types.ts`) gained an optional streaming path beside the unchanged
batch method: `transcribeStream` yields `AsrStreamEvent`s (interim transcript-so-far, then one final per
utterance) carrying provider meta, detected language where reported, and a per-event confidence — `null`
when the provider emits no score, never an invented number. `iterateAsrStream`
(`apps/api/src/providers/asr-stream.ts`) is the one entry point: providers without a native stream are
served by the existing batch base64 call as a single final event (no invented interims), so the batch
route is the fallback everywhere and its shape only gained additive optional fields (`confidence`,
`languageTag`, `segments` in `AsrResponseSchema`; aggregate confidence is the worst segment score).

`POST /v1/asr/stream` runs the same checks as `/v1/asr` (bounded body, schema, rate limit, tenant/case,
cloud consent, language router, 15 s deadline) and answers NDJSON lines: `{type:"interim"|"final", text,
confidence, languageTag?, segment?, segments?, utteranceIndex?}` per event, then a terminal
`{type:"result", result, provenance}` line whose result is validated against `AsrResponseSchema` before
it leaves, or one `{type:"error", error:{code}}` line. Provenance is appended to a named case and the
`asr_invoked` audit row is emitted (fail-closed) before the terminal line, mirroring the batch route.

Where each confidence actually comes from (measured honesty, not uniform invention):

| Provider | Streaming | Confidence source | Language ID |
|---|---|---|---|
| demo-fixture | word-prefix interims, then the fixture final | `null` unless a fixture declares a score (shipped fixtures declare none) | fixture language |
| OpenRouter ASR | via batch fallback | `verbose_json` segments: exp(avg_logprob) per segment, worst segment aggregate — a Whisper score proxy, not a calibrated probability | code-shaped `language` only |
| Whisper URL | via batch fallback | pass-through only if the endpoint sends segments | pass-through if sent |
| Sarvam | realtime WebSocket (below) | none emitted by the endpoint — always `null` | `language` field under `auto` LID; otherwise the requested code |
| Wispr Flow | via batch fallback | none | `detected_language` |
| sancho-speech | via batch fallback | pass-through only if the service sends `confidence`/`segments` | `language` if sent |

Sarvam realtime: the contract was read from Sarvam's official API reference on 2026-12-14
(docs.sarvam.ai, realtime speech-to-text WebSocket: `language_code`/`model=saaras:v4`/
`return_timestamps=true`, JSON `{event:"audio_input", audio:<base64 linear16>}` frames, `{event:"end"}`,
`transcript.partial`/`transcript.final` events with optional `start_s`/`end_s` and `language`). It is
**not live-verified**: no Sarvam key is configured in the live env (presence checked 2026-12-14, values
never read), so the adapter is fixture-tested against a fake socket and the UNVERIFIED note in
`sarvam.ts` stands. Realtime accepts raw PCM only, so non-WAV16 takes (for example MediaRecorder webm)
use the batch call as one final event; notice the endpoint emits no ASR confidence and its
`language_confidence` is deliberately not relabelled as one.

Guard wiring: the web intake now passes the batch ASR result's worst-segment confidence
(`asrConfidenceOf`) into the intake machine's voice guard instead of a constant `null`, and the voice
transport reports a confidence for both tiers (minimum SR alternative confidence; worst-segment ASR
score). On chat, `ChatRequest.asrConfidence` carries the voice-origin score (absent = typed input,
unchanged): the server applies it through the governance monotone `tighten` bridge only — low/missing
abstains to clinician review with `low_or_missing_asr_confidence_abstain_clinician_review`, high changes
nothing, so a client-reported score can never loosen a decision. In the web chat dock a numeric
confidence below the 0.7 floor also keeps the transcript in the composer for review instead of
auto-sending. The guard's own decision table is unchanged (confidence was already consulted for
`source:"voice"`; the chat path is `model_draft`, hence the tightening bridge rather than a new row).

### Expected ordering (external benchmarks — not our numbers)

Voice of India (Josh Talks × AI4Bharat × IIT Madras; arXiv:2604.19151)
benchmarks unscripted telephonic speech in 15 Indian languages with
OI-WER, a metric that credits valid orthographic variation. It reports
Sarvam Audio with the lowest WER in 13 of 15 languages, while still
exceeding 20% on Bhojpuri and Maithili — i.e. Indic-optimised ASR should
be expected to lead on real Indic speech, with low-resource languages
remaining hard for every system. The queue item also names BharatVoice;
no authoritative public BharatVoice ASR numbers were found in web search
on 2026-12-14, so none are attributed here. Expectation to test with real
speech fixtures (not a claim): Sarvam first on Indic languages, the
Whisper family (OpenRouter `whisper-large-v3-turbo`, self-hosted Whisper
URL) relatively stronger on English than on low-resource Indic languages.
Until speech golden audio exists, every live speech row stays UNMEASURED.
