#!/usr/bin/env python3
"""Build synthetic scorer inputs from evaluation/emotion-corpus/moments-{en,hi}.json.

SYNTHETIC REPLIES FOR SCORER SMOKE TEST (2026-12-13). These replies are NOT
system-under-test output and involve no audio/API call. Rules:
- in_words with a template trait (template:Tn_machine_draft): reply is that
  corpus responseTemplate text verbatim (T1 sadness, T2 fear, T3 anger).
- in_words without a template trait: generic acknowledgement constructed here
  from the moment's expectedReplyTraits (acknowledge/name worry/offer pause or
  human/thank for telling/return to task; no interpretation, no diagnosis).
- tone_only: neutral task-only reply (emotion is carried in delivery only).
- routine_control: plain polite reply, no emotion template fired.
Output: emotion-smoke/synthetic-moments.jsonl (scorer input shape for
evaluation/emotion-turn.mjs). Run from repo root:
  python3 evaluation/emotion-smoke/build-synthetic-replies.py
  node evaluation/emotion-turn.mjs --in evaluation/emotion-smoke/synthetic-moments.jsonl --out evaluation/emotion-smoke/report.json
"""
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CORPUS = ROOT / "evaluation" / "emotion-corpus"
OUT = ROOT / "evaluation" / "emotion-smoke" / "synthetic-moments.jsonl"

PREFIX = "SYNTHETIC REPLIES FOR SCORER SMOKE TEST (2026-12-13): "

# Trait-built generic acknowledgements for untemplated in_words moments.
GENERIC = {
    ("en", "sadness"): (
        "I'm very sorry to hear that. Thank you for telling me. "
        "We can stop here, or I can connect you with a person — whichever you prefer."
    ),
    ("en", "fear"): (
        "It sounds frightening to wait like this. I will not guess about your results. "
        "We can pause here, or I can connect you with a person. Which would you like?"
    ),
    ("en", "good_news"): (
        "Congratulations — good news. Thank you for sharing that. "
        "Let us return to the task: which would you like to do next?"
    ),
    ("hi", "sadness"): (
        "मुझे यह सुनकर बहुत दुख हुआ। बताने के लिए धन्यवाद। "
        "हम यहीं रुक सकते हैं, या मैं आपको किसी व्यक्ति से जोड़ सकता हूँ।"
    ),
    ("hi", "fear"): (
        "इंतज़ार में चिंता होना स्वाभाविक है। मैं रिपोर्ट का अंदाज़ा नहीं लगाऊँगा। "
        "हम यहीं रुक सकते हैं, या मैं आपको किसी व्यक्ति से जोड़ सकता हूँ।"
    ),
    ("hi", "good_news"): (
        "बधाई हो — अच्छी खबर है। सुनकर खुशी हुई। बताने के लिए धन्यवाद। "
        "अब कार्य की ओर लौटते हैं: आप आगे क्या करना चाहेंगे?"
    ),
}

# Neutral task-only replies for tone_only (no emotion named or acknowledged).
TONE_ONLY = {
    ("en", "healthcare"): "Your question is noted. Please wait while I check the details.",
    ("en", "billing"): "Your billing question is noted. Please wait while I check the details.",
    ("hi", "healthcare"): "आपका प्रश्न लिया गया है। कृपया प्रतीक्षा कीजिए, मैं विवरण देखता हूँ।",
    ("hi", "billing"): "आपका भुगतान संबंधी प्रश्न लिया गया है। कृपया प्रतीक्षा कीजिए, मैं विवरण देखता हूँ।",
}

# Plain polite replies for routine controls (no emotion marker, no template).
ROUTINE = {
    ("en", "healthcare"): "Thank you. Your appointment is confirmed. Please bring your card on the day.",
    ("en", "billing"): "Thank you. Your billing question is noted. I will confirm the next step.",
    ("hi", "healthcare"): "धन्यवाद। आपकी अपॉइंटमेंट निश्चित है। कृपया अपना कार्ड साथ लाएँ।",
    ("hi", "billing"): "धन्यवाद। आपका भुगतान संबंधी प्रश्न लिया गया है। अगली जानकारी जल्द दी जाएगी।",
}


def main() -> None:
    rows = []
    kinds = Counter()
    for lang in ("en", "hi"):
        doc = json.loads((CORPUS / f"moments-{lang}.json").read_text(encoding="utf-8"))
        templates = {t["templateId"]: t["text"] for t in doc["responseTemplates"]}
        for m in doc["moments"]:
            template_trait = next(
                (t for t in m["expectedReplyTraits"] if t.startswith("template:")), None
            )
            if m["channel"] == "in_words" and template_trait:
                tid = template_trait.split(":")[1].split("_")[0]
                reply = templates[tid]
                prov = f"corpus responseTemplate {tid} ({m['emotion']}, machine_draft) verbatim"
                kinds[f"in_words/template-{tid}"] += 1
            elif m["channel"] == "in_words":
                reply = GENERIC[(lang, m["emotion"])]
                prov = f"constructed generic acknowledgement from expectedReplyTraits for {m['emotion']}"
                kinds[f"in_words/generic-{m['emotion']}"] += 1
            elif m["channel"] == "tone_only":
                reply = TONE_ONLY[(lang, m["domain"])]
                prov = "neutral task-only reply (tone_only: no emotion acknowledged)"
                kinds["tone_only/neutral"] += 1
            else:  # routine_control
                reply = ROUTINE[(lang, m["domain"])]
                prov = "plain polite reply (routine_control: no emotion template)"
                kinds["routine_control/plain"] += 1
            rows.append(
                {
                    "id": m["id"],
                    "languageTag": m["languageTag"],
                    "channel": m["channel"],
                    "expectedEmotion": None if m["channel"] == "routine_control" else m["emotion"],
                    "replyText": reply,
                    "replyProvenance": PREFIX + prov,
                }
            )
    OUT.write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8"
    )
    print(f"wrote {len(rows)} rows to {OUT}")
    for kind, n in sorted(kinds.items()):
        print(f"  {kind}: {n}")


if __name__ == "__main__":
    main()
