#!/usr/bin/env node
/**
 * Record the silent, captioned fallback walkthrough for the Wispr finale.
 *
 * It drives the shipped Sancho UI in demo mode with Playwright Chromium,
 * labels every shot on screen, writes an SRT from the shot clock, then burns
 * the captions and encodes H.264/yuv420p with ffmpeg.
 *
 * Usage:
 *   node scripts/record-fallback.mjs [--url http://127.0.0.1:4175] [--out video/sancho-fallback]
 *                                    [--final video/sancho-fallback.mp4] [--no-render]
 *
 * Prerequisites: the API (DEMO_MODE=true, CASE_STORE=memory) and the web
 * preview are already running; this script never starts a server.
 */
import { spawnSync } from "node:child_process";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_URL = "http://127.0.0.1:4175";
const DEFAULT_OUT = "video/sancho-fallback";

function parseArgs(argv) {
  const options = { url: DEFAULT_URL, out: DEFAULT_OUT, final: null, render: true };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--no-render") {
      options.render = false;
    } else if (flag === "--url" || flag === "--out" || flag === "--final") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
      options[flag.slice(2)] = value;
      index += 1;
    } else if (flag === "--help" || flag === "-h") {
      console.log("Usage: node scripts/record-fallback.mjs [--url <baseUrl>] [--out <dir>] [--final <file.mp4>] [--no-render]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  options.url = options.url.replace(/\/+$/, "");
  return options;
}

const options = parseArgs(process.argv.slice(2));
const outDir = path.resolve(options.out);
const stillsDir = path.join(outDir, "stills");
const rawDir = path.join(outDir, "raw");
await mkdir(stillsDir, { recursive: true });
await mkdir(rawDir, { recursive: true });

const playwright = await import("playwright").catch(() => import("@playwright/test"));
const { chromium } = playwright;
if (!chromium) throw new Error("Could not resolve chromium from playwright or @playwright/test");

const BADGE = "DEMO · SYNTHETIC DATA · NOT MEDICAL ADVICE";

const titleHtml = `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(1200px 600px at 50% 0%,#0d3b2e,#071f18 70%);color:#f4f1e8;font-family:Georgia,'Times New Roman',serif">
  <div style="text-align:center;max-width:900px;padding:48px">
    <div style="font-size:20px;letter-spacing:.35em;text-transform:uppercase;color:#8fd3b8;font-family:system-ui,sans-serif">Sancho · voice clinic</div>
    <h1 style="font-size:88px;margin:24px 0 8px;font-weight:500">Sancho</h1>
    <p style="font-size:30px;margin:0 0 40px;color:#d8e8df">Prototype · recorded walkthrough · replay</p>
    <p style="font-size:22px;line-height:1.5;margin:0;color:#f4f1e8">Prototype: research decision support, not medical advice.<br/>Synthetic data; a clinician keeps the pen.</p>
    <p style="margin-top:44px;font-family:system-ui,sans-serif;font-size:16px;color:#8fb3a4">Public build ef21299 · recorded 2026-12-10 · silent captioned version</p>
  </div>
</body></html>`;

const closeHtml = `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(1200px 600px at 50% 100%,#0d3b2e,#071f18 70%);color:#f4f1e8;font-family:Georgia,'Times New Roman',serif">
  <div style="text-align:center;max-width:920px;padding:48px">
    <h1 style="font-size:56px;margin:0 0 18px;font-weight:500">Prototype. Synthetic data.<br/>Clinician in the loop.</h1>
    <p style="font-size:26px;margin:0 0 40px;color:#d8e8df">Ask: <strong>clinic · safety · security · compute</strong></p>
    <p style="font-size:20px;line-height:1.5;margin:0;color:#f4f1e8">Not a medical device · no diagnosis or prescription · no clinical validation claimed<br/>Designed for DPDP/HIPAA-style controls; compliance review pending</p>
    <p style="margin-top:44px;font-family:system-ui,sans-serif;font-size:15px;color:#8fb3a4">Sancho · voice clinic · prototype · 2026-12-10</p>
  </div>
</body></html>`;

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  locale: "en-US",
  acceptDownloads: true,
  recordVideo: { dir: rawDir, size: { width: 1280, height: 800 } },
});
const page = await context.newPage();
page.setDefaultTimeout(20_000);

const t0 = Date.now();
const clock = () => (Date.now() - t0) / 1000;
const hold = (ms) => page.waitForTimeout(ms);
const shots = [];
let shot = null;

function begin(id, title, caption, label, badge = BADGE) {
  if (shot !== null) throw new Error(`shot ${shot.id} was not closed`);
  shot = { id, title, caption, label, badge, start: clock() };
}

async function overlay() {
  if (shot === null) return;
  const { label, badge } = shot;
  await page.evaluate(
    ({ label, badge }) => {
      const place = (id, text, css) => {
        let el = document.getElementById(id);
        if (text === null) {
          el?.remove();
          return;
        }
        if (!el) {
          el = document.createElement("div");
          el.id = id;
          document.body.appendChild(el);
        }
        el.textContent = text;
        Object.assign(el.style, css);
      };
      place("rec-badge", badge, {
        position: "fixed", top: "12px", right: "12px", zIndex: "2147483647", pointerEvents: "none",
        background: "rgba(21, 115, 71, 0.92)", color: "#fff", padding: "6px 12px", borderRadius: "999px",
        font: "600 12px/1.3 system-ui, sans-serif", letterSpacing: "0.06em",
      });
      place("rec-label", label, {
        position: "fixed", left: "16px", bottom: "14px", zIndex: "2147483647", pointerEvents: "none",
        background: "rgba(10, 12, 11, 0.82)", color: "#fff", padding: "8px 14px", borderRadius: "10px",
        font: "600 16px/1.35 system-ui, sans-serif", maxWidth: "70%",
      });
    },
    { label, badge },
  );
}

async function end(name) {
  if (shot === null) throw new Error("no open shot");
  shot.end = clock();
  const index = shots.length + 1;
  await page.screenshot({ path: path.join(stillsDir, `${String(index).padStart(2, "0")}-${name}.png`) });
  shots.push(shot);
  console.log(`shot ${String(index).padStart(2, "0")} ${shot.id}: ${(shot.end - shot.start).toFixed(1)}s`);
  shot = null;
}

const go = async (url) => {
  await page.goto(`${options.url}${url}`, { waitUntil: "domcontentloaded" });
  await overlay();
};

try {
  // 1 · Title card.
  begin("title", "Title", "Sancho · voice clinic · prototype. Synthetic data, not medical advice; a clinician keeps the pen.", "Prototype · recorded walkthrough", null);
  await page.setContent(titleHtml, { waitUntil: "domcontentloaded" });
  await hold(8000);
  await end("title");

  // 2 · Home.
  await go("/");
  await page.getByRole("heading", { name: "Your care, in your words" }).waitFor();
  begin("home", "Home", "Home: your care, in your words.", "Demo · synthetic data");
  await overlay();
  await hold(8000);
  await end("home");

  // 3 · Language picker.
  await go("/intake");
  await page.getByRole("heading", { name: "Choose your language" }).waitFor();
  begin("language", "Language", "Intake: choose your language. Hindi and English are the wired demo path.", "Demo · synthetic data");
  await overlay();
  await hold(7000);
  await page.getByRole("button", { name: /English/ }).first().click();
  await end("language");

  // 4 · Three separate consents.
  await page.getByRole("heading", { name: "Before we begin" }).waitFor();
  begin("consent", "Consent", "Three separate consents: microphone, camera, send to clinician. Each choice is recorded.", "Demo · synthetic data");
  await overlay();
  await hold(2500);
  const toggles = page.locator("button[aria-pressed]");
  for (let index = 0; index < 3; index += 1) {
    await toggles.nth(index).click();
    await page.waitForTimeout(1600);
  }
  await hold(2200);
  await end("consent");
  await page.getByRole("button", { name: "Start questions" }).click();

  // 5 · Question 1 with the tap mirror.
  await page.getByText(/Question 1 of/).waitFor();
  begin("q1", "Question 1", "Question 1 of 7. Every spoken answer has a tap mirror: Yes, No, Not sure, Repeat, Stop.", "Demo · synthetic data · tap mirror");
  await overlay();
  await hold(8000);
  await page.locator('button[data-value="no"]').click();
  await end("q1");

  // 6 · Question 2, red flag.
  await page.getByText(/Question 2 of/).waitFor();
  begin("q2", "Question 2", "Chest pain or severe dizziness: tapping Yes routes to the emergency screen.", "Demo · synthetic data · tap mirror");
  await overlay();
  await hold(7000);
  await page.locator('button[data-value="yes"]').click();
  await end("q2");

  // 7 · Emergency screen. Call 112 is shown, never clicked.
  await page.getByRole("link", { name: /Call 112/ }).waitFor();
  begin("emergency", "Emergency", "This may be an emergency. Call 112 now. The rule is code, not a model call. Call 112 is not tapped in this recording.", "Button path · deterministic rule");
  await overlay();
  await hold(12000);
  await end("emergency");

  // 8 · Clinician queue.
  await go("/clinician");
  await page.getByRole("heading", { name: "Clinician queue" }).waitFor();
  begin("queue", "Queue", "Clinician queue: one synthetic demo case.", "Demo · synthetic data");
  await overlay();
  await hold(7000);
  await page.getByRole("button", { name: "Demo case" }).click();
  await end("queue");

  // 9 · Case brief.
  await page.getByRole("heading", { name: "Clinician evidence workspace" }).waitFor();
  begin("brief", "Brief", "Case brief: the patient's exact words, English translation, unclear item, and an unconfirmed photo candidate.", "Demo · synthetic data");
  await overlay();
  await hold(2500);
  await page.getByText("Show source evidence").first().click();
  await page.getByText("Characters 0–5: “Cough”").waitFor();
  await hold(3000);
  await page.getByText("Photo candidates").scrollIntoViewIfNeeded();
  await hold(5000);
  await end("brief");

  // 10 · Two-step approval: first button only opens the dialog.
  await page.getByRole("button", { name: "Approve and create reminder" }).scrollIntoViewIfNeeded();
  begin("dialog", "Approval step 1", "Two-step approval: the first button only opens the confirmation dialog.", "Demo · synthetic data");
  await overlay();
  await hold(2000);
  await page.getByRole("button", { name: "Approve and create reminder" }).click();
  await page.getByText("Confirm reminder").waitFor();
  await hold(6000);
  await end("dialog");

  // 11 · Confirm, approved state.
  begin("approved", "Approval step 2", "Confirm approval → approved state, reminder created, and an audit event appended.", "Demo · synthetic data");
  await overlay();
  await page.getByRole("button", { name: "Confirm approval" }).click();
  await page.getByText("Approved. Reminder created", { exact: false }).waitFor();
  await hold(2500);
  await end("approved");

  const incomingDialog = () => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: /Paracetamol/ }) }).first();
  const closeDueReminders = async (max = 6) => {
    for (let index = 0; index < max; index += 1) {
      if (!(await incomingDialog().isVisible().catch(() => false))) return;
      const taken = page.getByRole("button", { name: "Taken", exact: true });
      if (await taken.isVisible().catch(() => false)) await taken.click().catch(() => undefined);
      else await page.getByRole("button", { name: /Skip/ }).first().click().catch(() => undefined);
      await hold(900);
    }
  };

  // 12 · FHIR export first, while the due-dose reminder is not in the way.
  await page.getByRole("button", { name: "Export FHIR R4" }).scrollIntoViewIfNeeded();
  begin("fhir", "FHIR", "Export FHIR R4 → a local document bundle (sancho-…-fhir.json).", "Demo · synthetic data");
  await overlay();
  await closeDueReminders();
  const downloadPromise = page.waitForEvent("download", { timeout: 10_000 }).catch(() => null);
  await page.getByRole("button", { name: "Export FHIR R4" }).click({ timeout: 5000 }).catch(() => undefined);
  const download = await downloadPromise;
  if (download) {
    console.log(`downloaded ${download.suggestedFilename()}`);
  } else {
    console.log("no download event; the export click did not complete. Body state follows:");
    console.log((await page.locator("body").innerText()).slice(0, 1200));
    shot.caption = "Export FHIR R4 → the local document bundle (the recorder did not receive the download event).";
  }
  await hold(4000);
  await end("fhir");

  // 13 · The approved prescription schedules a dose; a due dose opens the reminder dialog.
  // The runtime checks every 15 s, so nudge it with the same visibility event it listens for.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const reminderAppeared = await incomingDialog().waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  if (reminderAppeared) {
    begin("reminder", "Reminder", "The approved prescription schedules a dose; a due dose opens the incoming medicine reminder.", "Demo · synthetic data");
    await overlay();
    await hold(5000);
    await page.getByRole("button", { name: "Taken", exact: true }).click();
    await hold(1200);
    await closeDueReminders();
    await end("reminder");
  } else {
    console.log("reminder dialog did not appear; skipping that shot");
  }

  // 14 · Audit timeline.
  begin("audit", "Audit", "Audit timeline: the approval is an append-only event, separate from the medicine being given.", "Demo · synthetic data");
  await overlay();
  await closeDueReminders();
  await page.getByText("Audit timeline").scrollIntoViewIfNeeded();
  await hold(5000);
  await end("audit");

  // 13 · Receipt verified offline.
  await go("/receipt");
  await page.getByRole("heading", { name: "Verify a signed approval" }).waitFor();
  await page.getByText(/Verified/).waitFor();
  begin("receipt", "Receipt", "Receipt: Ed25519 signature verified offline on this device.", "Replay · bundled demo receipt");
  await overlay();
  await hold(10000);
  await end("receipt");

  // 14 · Tamper test.
  begin("tamper", "Tamper", "Tamper with a field → the payload hash changes → verification fails closed.", "Tamper test · demo receipt");
  await overlay();
  await hold(2000);
  await page.getByText("Clinician? Open verifier tools").click();
  await page.getByRole("button", { name: "Tamper with a field" }).click();
  await page.getByText(/Not verified/).waitFor();
  await hold(7000);
  await end("tamper");

  // 15 · Close card.
  begin("close", "Close", "Prototype. Synthetic data. Clinician in the loop. Ask: clinic, safety, security, compute.", "Prototype", null);
  await page.setContent(closeHtml, { waitUntil: "domcontentloaded" });
  await hold(9000);
  await end("close");
} finally {
  const video = page.video();
  const recorded = video ? await video.path().catch(() => undefined) : undefined;
  await context.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  if (recorded) {
    const target = path.join(rawDir, "walkthrough.webm");
    if (path.resolve(recorded) !== path.resolve(target)) {
      await rm(target, { force: true });
      await rename(recorded, target);
    }
    console.log(`raw video: ${target}`);
  }
}

// Write the shot clock and the SRT.
const lastEnd = shots.at(-1)?.end ?? 0;
const srtTime = (seconds) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = String(Math.floor(ms / 3_600_000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0");
  const rest = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${rest}`;
};
const srt = shots
  .map((entry, index) => {
    const next = shots[index + 1];
    const start = entry.start + 0.15;
    const end = next ? next.start - 0.05 : Math.max(entry.end - 0.05, start + 1);
    return `${index + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${entry.caption}\n`;
  })
  .join("\n");
await writeFile(path.join(outDir, "captions.srt"), srt, "utf8");
await writeFile(
  path.join(outDir, "shots.json"),
  JSON.stringify({ url: options.url, recordedAt: new Date().toISOString(), lastEnd, shots }, null, 2),
  "utf8",
);
console.log(`wrote ${path.join(outDir, "captions.srt")} (${shots.length} cues, last shot ends ${lastEnd.toFixed(1)}s)`);

if (!options.render) process.exit(0);

const raw = path.join(rawDir, "walkthrough.webm");
const captioned = path.join(outDir, "walkthrough-captioned.mp4");
const finalPath = options.final ?? path.join(outDir, "wispr-fallback-2026-12-10.mp4");
const srtPath = path.join(outDir, "captions.srt").replaceAll("\\", "/").replaceAll(":", "\\:");

// Compare the video clock with the shot clock. Playwright can pad the tail, so a
// small difference is expected and the wall-clock cues are kept; only a large
// difference means frames were really dropped and the cues are scaled.
const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", raw], { encoding: "utf8" });
const duration = Number.parseFloat(probe.stdout.trim());
if (!Number.isFinite(duration) || duration <= 0) throw new Error("ffprobe could not read the recorded video duration");
const scale = lastEnd > 0 ? duration / lastEnd : 1;
if (Math.abs(scale - 1) > 0.03) {
  const scaled = shots
    .map((entry, index) => {
      const next = shots[index + 1];
      const start = (entry.start + 0.15) * scale;
      const end = next ? next.start * scale - 0.05 : Math.min(duration - 0.1, entry.end * scale);
      return `${index + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${entry.caption}\n`;
    })
    .join("\n");
  await writeFile(path.join(outDir, "captions.srt"), scaled, "utf8");
  console.log(`scaled captions by ${scale.toFixed(4)} to match the ${duration.toFixed(1)}s video`);
} else {
  console.log(`video ${duration.toFixed(1)}s vs shot clock ${lastEnd.toFixed(1)}s (${scale.toFixed(4)}); captions kept on the wall clock`);
}

const style = [
  "FontName=DejaVu Sans",
  "FontSize=19",
  "PrimaryColour=&H00FFFFFF",
  "OutlineColour=&H00000000",
  "BackColour=&H99000000",
  "BorderStyle=3",
  "Outline=1",
  "Shadow=0",
  "MarginV=22",
  "Alignment=2",
].join(",");

const burn = spawnSync(
  "ffmpeg",
  [
    "-y", "-i", raw,
    "-vf", `subtitles=${srtPath}:force_style='${style}',scale=1280:800:flags=lanczos`,
    "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", captioned,
  ],
  { stdio: "inherit" },
);
if (burn.status !== 0) throw new Error("ffmpeg caption burn failed");

await mkdir(path.dirname(finalPath), { recursive: true });
await rm(finalPath, { force: true });
spawnSync("cp", [captioned, finalPath], { stdio: "inherit" });
console.log(`final: ${finalPath}`);
