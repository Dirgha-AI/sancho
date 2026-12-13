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
