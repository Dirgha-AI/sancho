// E6 integration CLI entry point for the WER/CER report pipeline.
//
// The pipeline itself lives in ./report.mjs (buildWerReport, mirroring
// evaluation/report.mjs); this file is the executable wrapper, following
// the wer/score.mjs CLI pattern (exit 0 ok, 1 integrity/input error,
// 2 usage error, `wer-report: ...` on stderr, no partial outputs).
//
//   node evaluation/wer/run.mjs --freeze-dir <frozen-corpus-dir> \
//     --hyp-en transcripts-en.jsonl [--hyp-hi <f>] [--hyp-hi-latn <f>] \
//     [--out wer-report.json] [--markdown wer-report.md] \
//     [--min-utterances 150] [--min-base-scripts 40] [--min-speakers 6] \
//     [--min-ref-words 1500] [--min-token-opportunities 100] \
//     [--max-abstention-rate 0.2] [--bootstrap 10000] [--seed 20261212]
//
// Hypothesis JSONL rows: {id, languageTag, snrDb, hypothesis, speakerId}
// (aliases transcript/text accepted; see report.mjs header for the full
// format). `node evaluation/wer/report.mjs ...` accepts identical flags.

import { pathToFileURL } from "node:url";
import { runWerReportCli } from "./report.mjs";

export { runWerReportCli };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runWerReportCli(process.argv);
  } catch (error) {
    process.stderr.write(`wer-report: ${error.message}\n`);
    process.exit(error.code === "WER_USAGE" ? 2 : 1);
  }
}
