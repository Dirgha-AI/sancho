#!/usr/bin/env node
/** Build the static, anonymously downloadable Sancho judge kit. */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import qrcode from "qrcode-generator";

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

const apk = resolve(arg("apk"));
const out = resolve(arg("out", "_site"));
const gatesPath = resolve(arg("gates", "tests/results/gates.json"));
const metricsPath = resolve(arg("metrics", "tests/results/metrics.json"));
const repo = arg("repo", "Dirgha-AI/sancho");
const commit = arg("commit", "unknown");
const runUrl = arg("run-url", "");
for (const file of [apk, gatesPath, metricsPath]) {
  if (!existsSync(file)) throw new Error(`required input missing: ${file}`);
}

const apkBytes = readFileSync(apk);
const sha256 = createHash("sha256").update(apkBytes).digest("hex");
const short = commit.replace(/[^a-f0-9]/gi, "").slice(0, 7) || "unknown";
const apkName = `sancho-1.0-${short}-debug.apk`;
const generatedAt = new Date().toISOString();
const siteUrl = `https://${repo.split("/")[0].toLowerCase()}.github.io/${repo.split("/")[1]}/`;
const sourceUrl = `https://github.com/${repo}/tree/${commit}`;
const gates = JSON.parse(readFileSync(gatesPath, "utf8"));
const metrics = JSON.parse(readFileSync(metricsPath, "utf8"));

mkdirSync(join(out, "download"), { recursive: true });
mkdirSync(join(out, "evidence"), { recursive: true });
copyFileSync(apk, join(out, "download", apkName));
copyFileSync(gatesPath, join(out, "evidence", "gates.json"));
copyFileSync(metricsPath, join(out, "evidence", "metrics.json"));
writeFileSync(join(out, "download", "SHA256SUMS.txt"), `${sha256}  ${apkName}\n`);
writeFileSync(join(out, "robots.txt"), "User-agent: *\nDisallow: /\n");

const build = {
  schema: "sancho.judge-kit/1",
  generatedAt,
  repository: repo,
  commit,
  sourceUrl,
  runUrl: runUrl || null,
  apk: {
    name: apkName,
    bytes: statSync(apk).size,
    sha256,
    signing: "Android debug signing; evaluation only, not a production release",
    minimumAndroid: "7.0 (API 24)",
  },
  scope: {
    data: "synthetic demo fixtures only",
    liveVoice: "requires an operator-configured Sancho API and provider credentials",
    clinicalValidation: "not collected",
    physicalDeviceMatrix: "not collected",
  },
  notMeasured: metrics?.notCollected ?? metrics?.notMeasured ?? [],
};
writeFileSync(join(out, "evidence", "build.json"), JSON.stringify(build, null, 2) + "\n");

const qr = qrcode(0, "M");
qr.addData(siteUrl);
qr.make();
writeFileSync(join(out, "qr.svg"), qr.createSvgTag({ margin: 0, scalable: true }));

const gateRows = Array.isArray(gates)
  ? gates
  : (gates.gates ?? gates.results ?? []);
const gateHtml = gateRows.length
  ? gateRows.map((gate) => `<tr><td>${escapeHtml(gate.step ?? gate.name ?? gate.command ?? "gate")}</td><td>${escapeHtml(gate.result ?? gate.status ?? gate.conclusion ?? (gate.ok ? "pass" : "fail"))}</td></tr>`).join("")
  : `<tr><td colspan="2">See <a href="evidence/gates.json">gates.json</a> for the machine-readable record.</td></tr>`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sancho judge kit</title>
<style>
:root{--paper:#fbfaf6;--ink:#14251b;--muted:#4b5f52;--line:#cfd8d0;--green:#0f6b40;--green-soft:#e8f3ec;--white:#fff}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(1080px,calc(100% - 40px));margin:0 auto;padding:56px 0 72px}header{display:grid;gap:22px;max-width:820px}
.kicker{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--green);font-weight:700}h1,h2{font-family:Georgia,"Times New Roman",serif;line-height:1.05;letter-spacing:-.025em}h1{font-size:clamp(44px,7vw,76px);margin:0}h2{font-size:clamp(28px,4vw,40px);margin:0 0 18px}p{margin:0;color:var(--muted)}.lead{font-size:clamp(19px,2.5vw,24px);max-width:760px}
.download{margin-top:38px;display:grid;grid-template-columns:minmax(0,1fr) 180px;gap:28px;align-items:center;background:var(--white);border:1px solid var(--line);border-radius:20px;padding:28px}.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:18px}.button{display:inline-block;background:var(--green);color:#fff;text-decoration:none;font-weight:700;padding:13px 18px;border-radius:10px}.secondary{border:1px solid var(--line);color:var(--ink);background:var(--white)}code{font:13px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}.hash{background:var(--green-soft);padding:12px 14px;border-radius:10px;margin-top:16px}.qr{width:100%;max-width:180px}.qr img{width:100%;height:auto;display:block}
section{margin-top:54px}.evidence{width:100%;border-collapse:collapse;background:var(--white);border:1px solid var(--line);border-radius:14px;overflow:hidden}th,td{text-align:left;padding:13px 16px;border-bottom:1px solid var(--line);vertical-align:top}th{background:var(--green-soft);font-size:13px;letter-spacing:.04em;text-transform:uppercase}tr:last-child td{border-bottom:0}.notice{border-left:0;border:1px solid var(--line);border-radius:14px;padding:20px;background:var(--white)}ul{padding-left:20px;color:var(--muted)}li{margin:7px 0}a{color:var(--green)}footer{margin-top:56px;padding-top:22px;border-top:1px solid var(--line);font-size:14px;color:var(--muted)}
@media(max-width:700px){main{padding-top:34px}.download{grid-template-columns:1fr}.qr{max-width:150px}.actions .button{width:100%;text-align:center}}
</style>
</head>
<body><main>
<header><div class="kicker">Sancho × Dirgha</div><h1>Verify the demo yourself.</h1><p class="lead">Voice-first, offline-capable clinic intake with deterministic safety routing, source-linked briefs, clinician approval, and offline-verifiable receipts.</p></header>
<div class="download"><div><h2>Android evaluation build</h2><p>Install the debug-signed APK on Android 7.0 or newer. It contains synthetic demo data only. Live speech and provider features require an operator-configured Sancho API; the offline safety and tap pathways work without a server.</p><div class="actions"><a class="button" href="download/${escapeHtml(apkName)}">Download APK</a><a class="button secondary" href="evidence/VERIFY.md">Verification commands</a></div><div class="hash"><strong>SHA-256</strong><br><code>${sha256}</code></div></div><div class="qr"><img src="qr.svg" alt="QR code for this judge kit" width="180" height="180"></div></div>
<section><h2>Build evidence</h2><table class="evidence"><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody>${gateHtml}</tbody></table><p style="margin-top:14px">Source: <a href="${escapeHtml(sourceUrl)}">${escapeHtml(repo)} @ ${escapeHtml(commit.slice(0, 12))}</a>${runUrl ? ` · <a href="${escapeHtml(runUrl)}">CI run</a>` : ""}</p></section>
<section><h2>What this proves</h2><div class="notice"><ul><li>The packaged Android app launches and renders its real WebView UI in airplane mode.</li><li>The public source and CI commands can reproduce the offline demo and receipt verification.</li><li>The APK hash identifies the exact evaluation build.</li></ul></div></section>
<section><h2>What it does not prove</h2><div class="notice"><ul><li>Clinical accuracy, real-patient safety, or regulatory approval.</li><li>Production WisprFlow, Gemini, or other provider behavior without operator credentials.</li><li>A physical-device matrix or a signed production release.</li><li>That every later commit passed this build. Check the commit and CI run above.</li></ul></div></section>
<footer>Sancho is an intake and record-keeping tool, not a diagnostic or prescribing device. Demo data is synthetic. For emergencies, call 112.</footer>
</main></body></html>`;
writeFileSync(join(out, "index.html"), html);

const verify = `# Sancho judge kit verification\n\nCommit: ${commit}\nRepository: ${repo}\nAPK: ${apkName}\nSHA-256: ${sha256}\n\n## Android\n\n1. Download the APK from this site.\n2. Verify the hash with \`sha256sum -c SHA256SUMS.txt\` (Linux/macOS) or \`Get-FileHash -Algorithm SHA256 <apk>\` (PowerShell).\n3. Install it on Android 7.0+ and enable airplane mode.\n4. Open Sancho and use the tap pathway. The offline safety route and receipt verifier do not need a server.\n\nThe APK is debug-signed for evaluation. It is not a production release.\n\n## Reproduce the offline demo\n\n\`\`\`bash\ngit clone https://github.com/${repo}.git\ncd ${repo.split("/")[1]}\ngit checkout ${commit}\nnpm ci\nnpm run demo:offline\nnode scripts/finale-check.mjs\nnode scripts/verify-certificate.mjs --self-test\n\`\`\`\n\nExpected: zero network attempts in the offline demo, receipt verification passes, tampering fails, and the finale gate reports 7/7 checks passed.\n`;
writeFileSync(join(out, "evidence", "VERIFY.md"), verify);

console.log(`judge kit -> ${out}`);
console.log(`apk ${apkName} (${build.apk.bytes} bytes)`);
console.log(`sha256 ${sha256}`);
console.log(`site ${siteUrl}`);
