# Submission mechanics and open unknowns — Build with Google Gemini (PS 03)

Research read on **2026-12-01 (IST)**. Every claim below carries the URL it came from and the date I read it. Where a source is gated or a page does not answer the question, the entry says **could not verify** rather than guessing.

Status legend: **[V]** read directly from the organiser's or Google's own page. **[P]** precedent from a *different* Hack2skill edition — evidence of how the platform behaves, not this event's rule. **[X]** could not verify.

---

## 1. Submission mechanics

### The two gates

**[V]** From the organiser's event page, <https://hack2skill.com/event/buildwithgemini/>, read 2026-12-01. Its "Key Dates" panel:

| Phase | Dates as published |
| :--- | :--- |
| Registrations Phase | 6 Nov – 3 Dec 2026 |
| Idea Submission Phase | 6 Nov – 3 Dec 2026 |
| Prototype Development Phase | **6 Nov – 6 Dec 2026** |
| Idea Submission Evaluations (screening by Hack2skill) | 10 Nov – 4 Dec 2026 |
| Shortlist Announcements | 10 Nov – 4 Dec 2026 |
| Prototype Submission Evaluations | **7 Dec – 13 Dec 2026** |
| Announcement of Top Teams | 15 Dec 2026 |
| Virtual Demo Day | 18 – 19 Dec 2026 |

The prototype gate therefore closes at the end of the **build phase, 6 Dec 2026**. The 7–13 Dec window is evaluation, not submission. No page publishes a time of day for either deadline; the page's only phrasing is "Register yourself before 3rd Dec, 2026". **The 3 Dec 23:59 IST in our brief is not documented anywhere I could read.** [X] time-of-day.

### What must be present at each gate

**[V]** FAQ Q6, same page: *"An idea against one of four problem statements at registration; if shortlisted, a working prototype and a 1–2 minute demo video."*

**[V]** Step 4 of "Your Journey, Seven Steps": *"Build your prototype on Gemini Enterprise, submit a 1–2 minute demo video."*

So gate 1 is the idea (a deck/description against one PS); gate 2 is a prototype plus a 1–2 minute video.

### What the technical pre-screen inspects

**[V]** FAQ Q8, same page: *"A two-stage process: AI-assisted and manual idea screening, then a technical pre-screen, rubric scoring and jury round for prototypes."*

That is the entire published description. No page states the checklist, the artefacts it accepts, or who runs it. **[X]** scope of the technical pre-screen.

### Is the repository required to be public? Is the video uploaded or linked?

**[X] Both.** Neither question is answered on any organiser page I could read, and both live in the Terms & Conditions document, which is sign-in gated.

The registration form at <https://forms.yourstory.com/gemini-hackathon> (read 2026-12-01) requires the participant to accept *"the Build with Gemini Hackathon 2026 Terms & Conditions"*, linking <https://docs.google.com/document/d/16AMt_T1M4vf4Pv4HhBiBEK2vYMIqhQZkpzM2VZSHjXQ/edit>. Every access route I tried on 2026-12-01 returned Google's sign-in wall, not the document: `/edit`, `/export?format=txt`, `/export?format=html`, `/pub`, `/mobilebasic`. **This is a login wall, not a missing page** — a registered participant reading it while signed in to Google can open it. I cannot.

### Precedent from other Hack2skill editions

**[P]** Hack2skill's oneAPI GenAI Hackathon 2023 rules page, <http://hack2skill.com/hack/oneapi-genai-hackathon/>, read 2026-12-01, stated for the prototype phase:

> "The prototype submission should be made on a GitHub public repository."
> "The entire code base needs to be present on the team's forked GitHub repository."
> "The GitHub repositories must be retained throughout the process, even after the winner announcement."

It also required the idea phase as a PPT converted to PDF, with the forked repo link inside the deck. A second, later Hack2skill-hosted event (GDG Hack&Verse 2026, event listing) asks for a project PPT, an MVP link, and a video.

This is a pattern — PPT at ideation, public repo at prototype — not a rule for this event. **What it changes:** the cheap insurance is to host the prototype repo publicly on GitHub regardless of what the T&C says. Our code currently lives in a local Gitea repository, which is *not* public, and that is the one state that fails a public-repo requirement.

### What this section changes about the plan

1. Internal freeze for the prototype moves to **6 Dec**, not 13 Dec.
2. Treat the repo as public-by-default (GitHub mirror or move), because that is the only assumption that survives either answer.
3. Someone with a participant account must read the T&C and report three things back: repo visibility, video upload-vs-link, pre-screen artefacts. Until then these are open risks, not settled questions.

---

## 2. User generated content — 10% of the score

**[V]** Organiser page, Step 5 "Share your journey", read 2026-12-01, verbatim:

> "Post your build on LinkedIn. Tag Google Cloud, YourStory and Hack2skill and use #BuildwithGemini to be featured."

**[V]** Rubric entry, same page, verbatim:

> **User Generated Content 10%** — "How well the team shares its build journey through posts, videos or write-ups on social media, and the reach and engagement they generate."

**Reading it:**

- The only literal token given is the hashtag `#BuildwithGemini`. The three tags are named as **brands, not handles**, so the exact `@` handles are **[X] unverified** from the organiser's page.
- The rubric says **"reach and engagement"**, so this is not scored on mere existence. Lowest-engagement-compatible reading: at least one public post that actually gets seen and responded to.
- Whether the post must be public: **[X]**. A LinkedIn post that is private cannot generate reach, so public is the only reading consistent with the rubric.
- Whether multiple posts help: **[X]** — not stated. The rubric says "posts, videos or write-ups" (plural), which reads as a body of work rather than a single link.

**What it changes:** the plan's "cheapest 10%" holds, but only if the posts are built for reach. A post on day one of the build phase and a second at submission, both public, with the demo video embedded, is the shape the rubric rewards. Do not treat the second post as optional.

---

## 3. PS 03 — the organiser's own text

**[V]** From the problem-statement block on <https://hack2skill.com/event/buildwithgemini/>, read 2026-12-01, verbatim where it renders:

> **03 — PS 03 — Customer & Frontline Voice Agents**
> "Customer service representatives, field employees, site operators and other frontline teams interact with customers in fast-moving, unpredictable situations. These conversations often happen in noisy environments..."

**[X]** The statement continues behind a "Read more" control whose body is not present in the served HTML. I fetched the page directly, through a JavaScript-rendering reader, and through two aggregator mirrors; the truncation is identical and the modal body is loaded client-side. **I could not obtain the remainder of PS 03 word for word.** A guessed continuation would be worse than none — this is the one paragraph the submission is meant to mirror.

**Corroboration only, not the organiser's wording** — the YourStory launch article, <https://yourstory.com/2026/11/hack2skill-yourstory-launches-voice-ai-hackathon-with-rs-8-lakh-prize-pool-in-collaboration-with-google-cloud-india>, read 2026-12-01, paraphrases PS 03 as: a real-time voice agent that interacts with customers or assists frontline employees during live conversations; understands intent, context and sentiment; retrieves relevant information and completes tasks such as booking a slot, checking orders or raising support tickets; works across languages; includes a human hand-off mechanism for situations requiring judgment.

**[V]** The same article and the event page both state the cross-cutting expectations for all four statements:

> "natural, low-latency voice interactions; regional-language capabilities; the ability to handle interruptions and background noise; and the execution of backend actions"

and that prototypes "should also demonstrate measurable value through factors such as time saved, tasks completed, improved accuracy, language reach or cost per interaction."

**What it changes:** the vocabulary we mirror is safe — intent/context/sentiment, retrieval, slot booking, order checks, support tickets, multilingual, human hand-off, noise, barge-in, backend actions, cost per interaction. The one risk is a PS 03 sentence we have never seen that names a required behaviour. Mitigation: a registered participant opens the modal, copies the full PS 03 text into `docs/research/`, and we diff it against the submission deck before freezing on 2 Dec.

---

## 4. Prior Hack2skill winners — the shape of what wins

**[V]** Gen AI Exchange Hackathon 2025 (Google Cloud, powered by Hack2skill), finale write-up: <https://blog.hack2skill.com/gen-ai-exchange-hackathon-finale>, read 2026-12-01. Facts: 2.7 lakh+ developers; 4,457 prototypes built and deployed on Google Cloud; top 100 showcased **in person** at The Leela Palace, Bengaluru, on 29 Nov 2025; 30 judges; ten problem statements, one winning team each, including YouthMind (mental wellness), ArtisanGully (artisan marketplace), Legal SahAI (legal document RAG), Parallax (deepfake detection), PitchLense (investment analysis). Every winner is described as a working multi-feature product, not a technique.

**[P]** Asha AI Hackathon 2025 (HerKey / JobsForHer with Hack2skill): winner was Team Heuristics with AskAsha — a multi-module product spanning a live job feed, RAG-based event discovery, AI mock interviews, resume parsing, an interactive voice assistant, and bias detection; reported as more than 2,000 registrations, judged through Top 10 → Top 5 → Top 3. Source is the winner's own LinkedIn post and Hack2skill's announcement post, read 2026-12-01 — participant-reported, so treat the details as first-hand but self-described.

**[P]** Hack2skill's own rules for oneAPI GenAI 2023 scored **Code Quality at 33.33%** with "Code is easy to understand and is reproducible" and "Code is well tested, and functions without errors", and required a public repo with the full codebase.

**What I could not find [X]:** no artefact, rubric commentary, or judge write-up that says how live demo scored against recorded video, or how depth scored against polish, in any Hack2skill edition. The Gen AI Exchange finale was an in-person showcase and the Asha winners were announced after staged rounds — both consistent with "the demo is performed, not just filmed" — but that is inference from two event formats, not a published rule.

**What it changes:** breadth-of-working-product plus a performed demo is the safest target. Our plan's six-beat single-take demo and its explicit refusal of feature breadth are consistent with what won, provided the breadth we do show is genuinely working. The public repo with reproducible instructions is worth more than it looks, because code quality has been scored directly in this platform before.

---

## 5. ABDM sandbox access

**[V]** ABDM Sandbox landing page, <https://sandbox.abdm.gov.in/sandbox/v3>, read 2026-12-01. Verbatim: *"Who Can Enroll For Sandbox? Health Information Providers, Health Repository Providers, Health Information Users Or Health Lockers should integrate with ABDM APIs"*. The page also offers a separate path for "Existing Provider/Payers" and a functional-testing/WASA route.

**[V]** National Health Authority, *Building Health Information Provider (HIP) services — Milestone 2*, <https://sandboxcms.abdm.gov.in/uploads/Building_HIP_System_API_Flow_M2_Documentation_d3949bd2_92987fa330.pdf>, read 2026-12-01. The credential path, in order:

1. Submit the "ABDM Sandbox Request Form" at <https://sandbox.abdm.gov.in/>.
2. *"The HRPs will be issued a Client ID and a Client Secret **after approval** of the Sandbox Request Form."*
3. Exchange Client ID/Secret at `POST https://dev.abdm.gov.in/gateway/v0.5/sessions` for an access token — `expiresIn: 300`, `refreshExpiresIn: 1800`. Tokens last five minutes and must be refreshed.
4. `X-HIP ID` and `X-HIU ID` are *"Obtained from HFR registration and Register as HIP service through the API"* — an HFR-registered facility identity.
5. In sandbox the consent-manager ID is `sbx`; in production `ndhm`.

**Approval time: [X] could not verify.** No NHA page I read publishes an SLA or expected turnaround for the Sandbox Request Form. Third-party integration blogs describe multi-stage onboarding but give no authoritative figure, so I am not quoting their numbers.

**Is a sandbox available without a registered facility?** **[X]** Undetermined, but the documented path is not encouraging: the sandbox is scoped to HIP/HRP/HIU/Health Locker entities, and HIP/HIU identities require HFR facility registration. Our team is none of those on paper today.

**What it changes — and this decides the demo.** ABDM cannot realistically be a live, credentialed data path inside two weeks from a standing start. It belongs in the demo as a **mocked seam with honest labelling**: a FHIR-shaped bundle, a real consent artefact structure, and the signed receipt — all of which we already build for other reasons. Submit the Sandbox Request Form today anyway; if approval lands before the recording, upgrade the one beat that shows the exchange. Do not sequence any demo beat on an approval we do not control.

---

## 6. Gemini Enterprise commercial shape

### Does $100 cover Agent Runtime and the Live API?

**[V]** The documented rule for Google-issued Cloud credits, from the Google for Startups Cloud Program FAQ, <https://cloud.google.com/startup/faq>, read 2026-12-01: credits apply to *"most Google Cloud platform products that are owned and built by Google, and used in a pay-as-you-go (PayG) or consumption billed format"*, excluding subscription-billed products and *"any third-party products purchased through Model Garden or Google Cloud Marketplace"*. Google's credit-program supplemental terms, <https://cloud.google.com/terms/open-source-software-tos>, add: *"Credits cannot be applied retroactively"* and *"Credits may be used solely to offset future purchases"*.

**[X]** This hackathon's own credit terms sit in the sign-in-gated T&C, so I cannot confirm the grant's specific eligibility list or expiry.

**Inference, labelled as such:** Gemini 3.8 Live and Agent Runtime are first-party Google Cloud services billed by consumption, so they fall in the class the documented rule covers. Budget on that basis, and confirm against the T&C when someone can open it.

### Live audio cost

**[V]** Google Cloud Model Garden / Agent Platform pricing, <https://cloud.google.com/model-garden/pricing>, read 2026-12-01, `gemini-3.8-live` row:

| Meter | Price |
| :--- | ---: |
| Input — audio | $3.00 / 1M tokens |
| Input — text | $0.75 / 1M tokens |
| Input — video, image | $1.00 / 1M tokens |
| Output — audio | $12.00 / 1M tokens |
| Output — text (response and reasoning) | $4.50 / 1M tokens |
| Output — video (avatar) | $1.00 / 1M tokens |

**[V]** The Gemini API pricing page, <https://aistudio.google.com/docs/pricing>, read 2026-12-01, prints the same model with per-minute equivalents: *"$3.00 or $0.005/min (audio)"* input and *"$12.00 or $0.018/min (audio)"* output.

So one minute of simultaneous two-way audio is about **$0.023** at the headline rate — and the headline rate is a floor, not a bill.

**[V]** From Live API best practices, <https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api/best-practices>, read 2026-12-01: *"During each turn, the API bills for all context tokens, which encompasses both the conversation history and the system instruction"*, and live audio accumulates at *"approximately 25 tokens per second of audio"*. Earlier turns are re-billed on every new turn, so cost grows faster than the clock in a long session.

### Documented quotas and session caps

**[V]** From Live API session management, <https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api/start-manage-session>, read 2026-12-01:

- *"Without context window compression, audio-only sessions are limited to 15 minutes, and audio-video sessions are limited to 2 minutes due to token limits."* Context-window compression extends this to unlimited.
- *"The lifetime of a connection is limited to around 10 minutes due to WebSocket connection constraints"*, with a `GoAway` message about 60 seconds before the end.
- Session resumption is available and can resume *"within 24 hours"*; the resumption window itself is *"typically around 10 minutes"*.
- Concurrency: *"For `gemini-live-2.5-flash-native-audio`, you can have up to 1,000 concurrent sessions per project by default."* For `gemini-3.8-live`, the cap is **per-project and not published** — *"To view the specific limits for your project, go to the Quotas and System Limits page"*.

**[V]** `gemini-3.8-live` is listed as **Generally available** on <https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api>, and the model page states a 128K input / 64K output token limit with context caching and thinking not supported.

**Agent Runtime rate: [X].** The Agent Platform pricing page references Agent Runtime billing as per-hour and prorated per project, but I could not load the section that carries the per-vCPU-hour and per-GiB-hour SKU numbers, so I am not quoting them.

**What it changes:**

1. Live audio is cheap at demo scale: a four-minute demo costs cents. The risk is never cost per call — it is the **10-minute connection ceiling** and **15-minute audio session ceiling** landing mid-take. Our beats are under four minutes, so one session covers the whole demo; keep context compression on and handle `GoAway` anyway.
2. Rehearsal burn is not the constraint; request the credits, but do not let a credits-arrival slip block the build. The plan's local deterministic adapters remain the right default.
3. The plan's note that "the API is still preview" is out of date: `gemini-3.8-live` is GA on Agent Platform. Preview-era caveats should not be used to justify fallbacks.

---

## 7. Action list

1. **Read the T&C signed in as a registered participant and report repo visibility, video upload-vs-link, and pre-screen artefacts.** Nothing else can close those three; they live at <https://docs.google.com/document/d/16AMt_T1M4vf4Pv4HhBiBEK2vYMIqhQZkpzM2VZSHjXQ/edit>.
2. **Freeze the prototype on 6 Dec 2026, not 13 Dec.** 7–13 Dec is the evaluation window.
3. **Submit the idea by 2 Dec 2026** to absorb the unpublished time-of-day on the 3 Dec deadline.
4. **Put the prototype repo somewhere public** (GitHub), with README, architecture diagram, and one-command run — code quality has been scored directly in this platform before.
5. **Capture the full PS 03 text** from the "Read more" modal before freezing the deck, and diff our phrasing against it.
6. **Record to 100–110 seconds**, one continuous take, six beats, under four minutes total so one Live session covers it.
7. **Publish two public LinkedIn posts**, day one and at submission, with `#BuildwithGemini` and tags for Google Cloud, YourStory and Hack2skill — the rubric scores reach and engagement, not existence.
8. **Open every demo minute with noise and barge-in**, because the organiser names interruptions and background noise as expectations for all four statements.
9. **File the ABDM Sandbox Request Form today, but build the ABDM beat against a mocked gateway** with FHIR-shaped payloads and a real consent artefact; no approval SLA is published and the sandbox is scoped to HIP/HRP/HIU entities.
10. **Budget Live audio at $0.023/min of two-way talk, as a floor**, remembering every turn re-bills the whole session context; cap rehearsal sessions and enable context-window compression.

---

## 8. Contradictions with `docs/hackathon-win-plan.md`

Read from the crew checkout on 2026-12-01 (104 lines, "Winning plan: Build with Google Gemini").

| Plan says | What the sources say | Action |
| :--- | :--- | :--- |
| "prototype submission evaluated 7–13 Dec", Phase C "submission uploaded by Dec 13" | Build phase ends **6 Dec**; 7–13 Dec is evaluation | Move freeze and upload to 6 Dec |
| "idea submission closes 3 Dec 23:59 IST" | Only a date is published ("before 3rd Dec, 2026"); no time of day anywhere | Submit by 2 Dec; stop quoting 23:59 as a fact |
| "Audio sessions are capped at 15 minutes and the API is still preview" | Audio-only 15 min / audio-video 2 min; **connection ~10 min**; `gemini-3.8-live` is **GA** | Add the 10-minute connection ceiling; drop preview-era reasoning |
| UGC "is free", "the cheapest 10%" | Rubric scores "reach and engagement" | Keep it, but engineer reach, not just a post |
| ABDM "whether credentials are obtainable in days or weeks decides" | Scoped to HIP/HRP/HIU entities; HFR facility registration needed; no published SLA | Resolve it as **deck-only + mocked seam**, do not gate a demo beat |
| Submission mechanics listed as unknown (item 8) | Still unknown, but now we know *where* the answer is (gated T&C) | Assign one person to open it today |
| Repo assumed local (Gitea, "No push to any existing repo") | A public-repo requirement would fail on a local Gitea remote | Mirror to GitHub when the T&C question is answered |

Nothing in the plan is contradicted on rubric weights, prize structure, or the Gemini Enterprise emphasis; those match the organiser's page exactly.
