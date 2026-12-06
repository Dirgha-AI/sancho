# UGC — the two LinkedIn posts

The rubric scores UGC on **reach and engagement**, not existence, so these are written
to be posted, not filed. Post 1 on day one of the build phase; post 2 at submission with
the demo video embedded. Tag **Google Cloud**, **YourStory** and **Hack2skill**, and use
**#BuildwithGemini**.

Keep every claim to something the repo can show. Do not say "clinically validated",
"production-ready" or "deployed" — none is true yet, and a Google Cloud jury will check.

---

## Post 1 — build in public (day one)

> Many patients cannot read a written intake form. A form is not an intake for them.
>
> We are building Sancho for the **Build with Google Gemini** hackathon (PS 03 — Customer
> & Frontline Voice Agents): a voice-first clinic intake that runs on a cheap Android
> phone and keeps working with the network off.
>
> Three commitments we are writing into the code, not the slide deck:
>
> 1. **The emergency decision is deterministic.** Chest pain or breathlessness escalates
>    in plain rules that run before any model call — so it still fires with the Wi-Fi off.
> 2. **Every patient-facing instruction needs a clinician's signature**, verified on the
>    server over the exact payload. Strip the signature and the answer is no.
> 3. **Nothing is recorded without a per-permission "yes"**, and the receipt proving what
>    was approved verifies offline, in a browser, with no server.
>
> The hard parts are not the model. They are the gate before the model, the signature
> behind the approval, and the honest "unclear" when the system is not sure.
>
> Building in the open this week — more soon.
>
> #BuildwithGemini @Google Cloud @YourStory @Hack2skill

---

## Post 2 — at submission (video embedded)

> The demo is under 90 seconds. Here is the part most voice agents cannot do.
>
> In the video, the Wi-Fi is switched off and the system still escalates an urgent symptom —
> because safety runs in deterministic rules, not an AI guess. Next, an unapproved action
> is blocked at the server, and a doctor-signed approval receipt verifies offline in the
> browser — failing immediately if a single character is changed.
>
> What we built for **Build with Google Gemini** (PS 03):
>
> - Voice-first clinic intake for people who cannot read, demonstrated in Hindi, Hinglish and English (Tamil and Arabic are in the registry/fixtures at unreviewed tiers, not claimed as live spoken languages).
> - A four-agent workflow defined on **Google ADK** (intake, urgent triage, privacy redaction, and 15-second clinician briefs) behind a tool-approval gate, exercised by a model-free offline runner in this build.
> - Offline-verifiable cryptographic approval receipts and standard HL7 FHIR R4 export, packaged in one Docker command.
>
> Next on our roadmap: independent clinician review of the spoken emergency phrase packs
> before patient use, and live Gemini Live + Vertex Agent Engine deployment.
>
> [demo video]
>
> #BuildwithGemini @Google Cloud @YourStory @Hack2skill

---

## Before posting

- Attach the video to post 2; LinkedIn reaches more with native video than a link.
- Reply to every comment in the first two hours. That is where the engagement score
  comes from.
