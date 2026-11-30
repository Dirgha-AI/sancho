---
inclusion: always
---
# Global language rules

- Languages are data, not code. Each registry entry has a BCP-47 tag, an ISO 639-3 code, an ISO 15924 script, a text direction, native and English names, a capability tier and review flags.
- Capability tiers: `full_voice`, `voice_no_tts`, `transcribe_only`, `record_only`, `text_only`, `unsupported`. The UI always shows the real tier.
- Never hard-code a union type of languages. Read the registry.
- Any language can record. When speech recognition is unavailable, the case is saved as `record_only` and processed later. Never fall back to English silently.
- Consent text, red-flag questions and medicine instructions are clinically enabled only after native-speaker review. Machine drafts are labelled as drafts.
- Keep the original-language transcript next to any translation. Keep drug names, strengths and numbers verbatim.
- Support RTL with the `dir` attribute and logical CSS properties, strings 40% longer than English, mixed scripts, and Noto fonts lazy-loaded per script.
- Demo languages: Hindi/Hinglish and Tamil are polished. English is the baseline. Arabic is the RTL test language.
