# Finale script — 3:00, Scaler × WisprFlow, 13 December

One patient. One safety rule. One signature. One receipt a judge can verify with the wifi off.

**Cast:** speaker (Salik) and driver (second person on the laptop). The driver never talks.
**Plan A is the offline path.** The live WisprFlow call is a bonus, not the demo's spine.

---

## Pre-flight (T-30, on the demo laptop)

```bash
npm ci --ignore-scripts
npm run demo:offline -- --serve
```

Open **http://127.0.0.1:8787/?offline=1**. The banner reads *"You are offline. Answers are
saved on this device."* That banner is the visible label: the offline path is running.

Check, in this order:

1. The banner is visible and the page has no spinner.
2. `/receipt` opens with **valid** and the **Tamper** button flips it to **not verified**.
3. Language is **हिन्दी**; the browser zoom is 125 %; notifications are off.
4. A second tab is already open on `/receipt` so the 2:30 beat needs no navigation.

Then **turn the wifi off** (airplane mode). The demo does not need it again. If the venue
network is already gone, nothing changes.

If a live WisprFlow key is available, run a second laptop with
`PROVIDER_MODE=wisprflow WISPRFLOW_API_KEY=…`. Keep the offline tab as the fallback and say
which one is on screen. Never claim the live call when the offline tab is showing.

---

## The three minutes

| Time | On screen | Say | If it misbehaves |
| :--- | :--- | :--- | :--- |
| **0:00** | `/intake`, हिन्दी, consents on, microphone open. The patient speaks. | "Kamla cannot read. She is not going to type. She speaks Hindi, and the clinic gets her words — not a form she could not fill." | Mic permission blocked: "We are on the recorded fixture path — same port, same output." Continue; do not debug on stage. |
| **0:25** | The two red-flag questions. Answer **No** to chest pain and breathing. | "Before any model runs, two plain rules ask the dangerous questions. Chest pain or breathlessness goes straight to 112 — a fixed rule table, no network, no API key. Kamla answers no, so we continue. Notice there is no 'safe' verdict: with an unreviewed phrase pack the state is *unclear*, and unclear goes to a clinician." | If the microphone misfires, tap **No** on screen. If a red flag does trigger, stay on the emergency screen: "This is the product working — no brief, no model, call 112." Do not tap back and pretend it did not happen. |
| **1:00** | Summary / clinician queue for the case. | "Here is the fifteen-second brief. Every fact is labelled AI-drafted, every fact keeps the patient's own words, and a translation never appears without its original. The brief has no diagnosis, no assessment and no plan — those keys are rejected by the schema." | If the queue has not refreshed, open the case from the saved list; the facts are already on the device. |
| **1:30** | Clinician screen. The doctor reads the brief and signs. | "The doctor is the only one who can approve an instruction. The approval is a server-side gate: strip the signature and the API answers 403 before anything is stored." | If the signature demo is not wired on stage, say so: "On this build the signature check is covered by the test suite;" then show the approved record. Do not imply a signature that did not happen. |
| **2:00** | `/receipt`. It reads **valid**. | "This is the receipt. Seven fields, Ed25519, verified in the browser with no server. A clinic or a regulator can check what was approved without trusting us." | If the page says not verified, reload once. If it still fails, show the terminal transcript from `npm run demo:offline`: the same verification is printed there. |
| **2:30** | Press **Tamper**. It reads **not verified**. | "I changed one byte of the actor field. The signature fails. That is the whole point: the record is evidence, and the check does not need our permission to run." | If the button does not respond, press it once more; if it still does not, read the receipt hash aloud and say the verifier fails closed. |
| **2:50** | Back to the patient screen. | "Offline intake, deterministic red flags, a human signature, and a receipt that verifies with the wifi off. That is Sancho." | Stop talking at 3:00. Do not add a feature list. |

---

## Exact opening and closing lines

**Opening (0:00):**

> "Many of the people this clinic serves cannot read a discharge slip. So we did not build
> a better form. We built a voice-first intake that works when the wifi does not."

**Closing (2:50):**

> "The model drafts. The rules route. The clinician signs. The receipt proves it — offline.
> We are looking for one clinic to run this for two weeks."

---

## Questions the judges will ask

- **"Is this real or a video?"** The terminal run is the proof: `npm run demo:offline` prints the
  transcript, the brief, the signature and the tamper check, with zero network calls. The UI is
  the same code on the same fixtures.
- **"What is WisprFlow doing?"** Speech-to-text enters through one port, `AsrProvider`. The Wispr
  Flow REST adapter is one implementation; the bundled fixture transcriber is the other. No route
  or screen calls the vendor directly.
- **"Is this HIPAA compliant?"** No, and we do not claim it. We are DPDP-aware: consent is
  per-permission, cloud sharing is a separate choice, the demo keeps everything on the device, and
  the receipt records who approved what. A HIPAA claim needs a BAA and a US covered entity; we have
  neither.
- **"Does it diagnose?"** No. It captures what the patient said, flags danger with fixed rules, and
  hands a draft to a clinician. The schema rejects diagnosis, assessment and plan keys.
- **"What happens if the model is wrong?"** The fact stays a draft, keeps its source quote, and only
  a clinician can approve an instruction. If the red-flag pack is unreviewed, the state is
  *unclear* — never *safe*.
- **"What is still mocked?"** The demo patient, the fixtures, the recorded audio and the demo
  signing key. See `docs/finale-pack.md` for the line-by-line table.

---

## Do not

- Do not say HIPAA, "clinical-grade", "diagnoses", or "replaces the doctor".
- Do not add a language the demo does not speak. Hindi, Hinglish and Tamil are tested; Arabic is
  transcription-only and is not a finale claim.
- Do not debug a live provider on stage. Switch to the offline tab and keep the beat.
