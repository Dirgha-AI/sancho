# UGC — the two LinkedIn posts

The rubric scores UGC on **reach and engagement**, not existence, so these are written
to be posted, not filed. Post 1 on day one of the build phase; post 2 at submission with
the demo video embedded. Tag **Google Cloud**, **YourStory** and **Hack2skill**, and use
**#BuildwithGemini**.

Keep every claim to something the repo can show. Do not say "clinically validated",
"production-ready" or "deployed" — none is true yet, and a Google Cloud jury will check.

---

## Post 1 — build in public (day one)

> 287 million Indian adults cannot read. A form is not an intake for them.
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

> The demo is 105 seconds. Here is the part most voice agents cannot do.
>
> In the video, the Wi-Fi is switched off and the system still escalates a red flag —
> because that decision is deterministic rules, not a model. Later, a clinician's
> approval is replayed with the signature stripped, and the server refuses it. Then a
> seven-field receipt verifies in the browser, offline, and fails the moment one
> character changes.
>
> What we built for **Build with Google Gemini** (PS 03):
>
> - Voice-first intake for people who cannot read, in Hindi, Hinglish, Tamil and Arabic.
> - A four-agent workflow on **Google ADK**, with the safety gate running in-process
>   before any model.
> - Ed25519 + BLAKE3 receipts, so a clinic or a regulator can prove what was approved
>   years later without trusting us.
> - A green pipeline: 689 TypeScript tests, 51 browser tests, and 56/56 evaluation cases,
>   all offline.
>
> Still true, and we will say it plainly: the red-flag phrase lists still need clinician
> review before this is used on a real patient, and the cloud lane is not deployed. That
> is the next step, not a footnote.
>
> [demo video]
>
> #BuildwithGemini @Google Cloud @YourStory @Hack2skill

---

## Before posting

- Replace the bracketed numbers if the suite has moved on (`npm test`, `npm run e2e`,
  `python evals/adk/run.py`).
- Attach the video to post 2; LinkedIn reaches more with native video than a link.
- Reply to every comment in the first two hours. That is where the engagement score
  comes from.
