# The demo: storyboard, script, and the work behind each second

Target: **105 seconds**, one continuous take, 1920×1080, English subtitles over Hindi/Hinglish audio. A longer 7-minute stage version for the 18–19 December finale is at the end.

The rubric is the design brief: Gemini Enterprise capability 25%, product quality and execution 25%, use case and business impact 20%, innovation and presentation 20%, UGC 10%. Every scene below names the criterion it scores, so nothing is in the video because it looked good.

---

## Scene 1 — The room (0:00–0:09)

**On screen.** Over-the-shoulder shot of a district OPD: plastic chairs, a queue, a ceiling fan, a woman in a cotton sari holding a paper slip she cannot read. Slow push-in to her hands.

**Caption, lower third.** "287 million Indian adults cannot read. Doctors get under two minutes per patient."

**Audio.** No voiceover. Clinic noise, footsteps, a distant announcement. Silence is the point.

**Scores:** business impact (the problem is a place, not a statistic), presentation (restraint reads as confidence).

**Enterprise value:** none yet, deliberately. Enterprise value lands later, when the same scene contains a system a hospital could buy.

---

## Scene 2 — She talks, and interrupts herself (0:09–0:26)

**On screen.** A cheap Android phone in her hand, screen showing one oversized microphone button. She presses it. Waveform animates per word.

**She says (Hindi, subtitles):** "Do din se seene mein dard hai… nahi, teen din se. Aur saans phoolti hai jab seedhi chadhti hoon."

**Agent (Hinglish, warm, unhurried):** "Samajh gayi. Teen din se seene mein dard, aur seedhi chadhte waqt saans phoolna. Kya dard chest ke beech mein hai, ya baayein taraf?"

**The wow.** She corrects herself mid-sentence — "nahi, teen din se" — and the agent *does not repeat the wrong fact*. It also keeps talking while a second voice in the room (a child, a clerk calling a name) crosses the microphone without derailing it.

**Scores:** product execution (barge-in and noise handling, which the organiser names explicitly), innovation (an agent that yields instead of talking over a patient).

**Enterprise value:** noise-robust conversation is the difference between a demo and a clinic.

**Built on:** LiveKit transport, VAD tuning, barge-in, Gemini Live with the interrupt-aware turn loop.

---

## Scene 3 — The transcript becomes evidence (0:26–0:40)

**On screen.** Cut to a clinician's laptop. The brief assembles in real time: four facts, each with a source chip reading `0:04–0:09`. The clinician clicks a fact. The exact nine seconds of her audio plays, her own voice, in Hindi.

**The wow.** Facts are not text produced by a model; they are claims that point at a moment of recorded speech. One fact is greyed: "duration — conflicting (2 days / 3 days)". It is not hidden, not resolved by guessing.

**Scores:** product execution (the screen is a clinician tool, not a chat window), innovation (evidence-linked honesty is genuinely rare), business impact (the doctor's 15-second read).

**Enterprise value:** this is the artifact a hospital's clinical governance committee approves, because it can be audited.

**Built on:** Egress recording, span storage with audio offsets, brief builder, conflict handling.

---

## Scene 4 — The red flag, offline (0:40–0:56)

**On screen.** She answers "chest ke beech mein, aur bahut zyada." The clinician screen flips to emergency red. Top-right, the Wi-Fi icon goes to **disconnected** — this is a deliberate, visible action, not a caption. A card: "Chest pain + breathlessness with exertion → emergency. Escalated before any model call. 0.4 ms." A call button for 112, not auto-dialled.

**The wow.** The escalation fires with the network unplugged. The agent's speech stops mid-word. Nothing was sent anywhere to reach that decision.

**Scores:** Gemini Enterprise capability (safety architecture an SME recognises), innovation (deterministic gate ahead of inference), product execution (the emergency path is a screen, not an error).

**Enterprise value:** the one thing that makes a hospital's risk committee say yes — the system cannot be talked out of an escalation by a model.

**Built on:** the deterministic gate, the offline branch, escalation teardown of the live session.

---

## Scene 5 — Where most teams stop, we continue (0:56–1:12)

**On screen.** Fast cut to a second patient, safe case. He photographs a medicine strip. The OCR result appears tagged **UNCONFIRMED CANDIDATE** in amber. The clinician taps to confirm the medicine, types nothing. A reminder appears, scheduled in his language, spoken aloud only after the confirm.

**Then, the proof.** A second tab: the approval request is replayed with the signature stripped. The server refuses: `approval_signature_invalid`. The reminder never schedules.

**The wow.** A *negative* demo beat. Most teams show what works; we show the gate refusing.

**Scores:** product execution (depth of the flow), innovation (server-enforced approval is a claim made visible), business impact (medication adherence is the measurable outcome).

**Enterprise value:** no patient-facing instruction exists without an approved, signed record — which is what "enterprise" actually means in a regulated setting.

**Built on:** OCR candidate state machine, approval signing, Rule 14 rejection path.

---

## Scene 6 — Proof you can carry (1:12–1:22)

**On screen.** A browser tab, airplane mode on. A receipt page: seven fields, a green tick "signature verified offline". The presenter flips one character of the payload. The page turns red: "cannot verify".

**The wow.** Verification with no network, no server, no trust in us.

**Scores:** innovation, Gemini Enterprise capability (governance depth), presentation (the tamper flip is a physical gesture a jury remembers).

**Enterprise value:** a clinic, or a regulator, can prove what was approved years later without the vendor's cooperation.

**Built on:** BLAKE3 + Ed25519 receipt, `noble-ed25519` verification page.

---

## Scene 7 — It lands in the system they already run (1:22–1:32)

**On screen.** Split: our bundle on the left, OpenMRS/Bahmni on the right. A refresh. The encounter appears: patient, observations, the brief as a composition, the receipt as Provenance.

**Scores:** business impact (this is the sentence a hospital buyer needs), product execution (a real import, not a diagram).

**Enterprise value:** low switching cost. We are the front door to the EMR they already own, not a replacement for it.

**Built on:** FHIR R4 bundle, OpenMRS FHIR module, HAPI validator in CI.

---

## Scene 8 — Under the hood, in one frame (1:32–1:41)

**On screen.** Cloud Trace: one intake, four spans — frontline voice, safety supervisor, privacy, brief & FHIR. Below it, `adk eval`: 68 cases, 68 pass, run today's date.

**The wow.** A jury of Google Cloud SMEs sees the platform used properly: Agent Runtime, traces, evals.

**Scores:** Gemini Enterprise capability (directly, verbatim).

**Built on:** ADK Python crew, OTel export, eval suite.

---

## Scene 9 — The ask (1:41–1:48)

**On screen.** Three numbers, large: **15 s brief vs 4 min intake**, **₹0.00 when offline**, **1 pilot, 100 encounters, 2 clinics, Hindi belt**. Then the logo and one line: "The front door for the 287 million who cannot read."

**Scores:** business impact, presentation.

**Enterprise value:** a specific, small, true claim beats a continent-sized vague one.

---

## The wow moments, ranked

1. **Escalation with the Wi-Fi off.** The single most quotable moment; it proves the safety claim physically.
2. **Refusal on camera** (Scene 5's stripped signature). The audience learns what we care about.
3. **Her own voice under a fact.** Evidence-linked honesty made tactile.
4. **Tamper-fail on the receipt.** Governance you can hold.
5. **Barge-in over a child shouting.** It feels like a clinic, not a lab.

---

## The 7-minute live finale version

Same skeleton, performed with a judge or a volunteer as the patient, plus these additions:

- **0:00–1:00** The room, plus one sentence on why voice beats typing for this user.
- **1:00–3:00** Live conversation, including a deliberate interruption by the presenter.
- **3:00–4:00** Evidence playback, and the conflicting-fact card explained.
- **4:00–5:00** Red flag with the network physically disconnected on stage (a USB Wi-Fi adapter, pulled).
- **5:00–6:00** Approval, receipt verify, tamper fail.
- **6:00–7:00** OpenMRS import, trace, evals, the ask.

Rehearsal rule: the live version runs from a **local-only** profile with cloud adapters disabled for scenes 4 and 6. Never depend on conference Wi-Fi for the two beats that carry the thesis.

---

## What has to exist behind each scene

| Scene | Deliverable | New code | Hours |
| :--- | :--- | ---: | ---: |
| 2 | LiveKit transport, consent-gated token, barge-in, noise VAD | 700–900 | 6–8 |
| 3 | Egress recording, span offsets, brief assembly, conflict card | 250 | 4 |
| 4 | Gate in the session loop, offline branch, escalation teardown | 150 | 3 |
| 5 | OCR candidate flow, approval signing, rejection path shown in UI | 300 | 4 |
| 6 | Receipt page, offline verify, tamper demo | 150 | 3 |
| 7 | FHIR bundle → OpenMRS import, validator in CI | 300 | 5–7 |
| 8 | Python ADK crew, OTel export, `adk eval` suite | 900–1,400 | 12–16 |
| all | Lazy `/voice` route, size-gate fix, demo fixtures | 250 | 5 |
| — | Recording, editing, subtitles, two LinkedIn posts | — | 6–8 |

Total ≈ 3,000–3,700 new lines, **48–58 hours**, or about 35 wall-clock in two parallel lanes. Scenes 7 and 8 are the ones that can slip; 4 and 6 are the ones with the highest score per hour, which is why they are built first.

---

## Rules for the recording session

- One take per scene, cut together; do not attempt a single 105-second live take.
- Subtitles burned in. A jury skimming on a laptop must read the Hindi.
- No text smaller than 24 px at 1080p; the trace and eval screens are unreadable on a phone otherwise.
- Every number on screen traceable to a measurement in the repo. If a number isn't measured, it doesn't go on screen.
- Record the offline beats with the network actually off, and keep the raw take as evidence.
