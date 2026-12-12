#!/usr/bin/env node
/**
 * Record the mobile use-case demo of the final Sancho build (2026-12-12).
 *
 * This server has no /dev/kvm, so no Android emulator is used or claimed.
 * Playwright Chromium records the shipped mobile web interface in a
 * 360x640 touch viewport (deviceScaleFactor 2, recorded at 720x1280) --
 * the same UI the Capacitor Android app wraps. The title card and the
 * captions say so on screen.
 *
 * One patient story (Kamla, synthetic demo): Hindi intake with separate
 * consents, tap answers to a red-flag Yes and the deterministic emergency
 * screen (Call 112 shown, never tapped), clinician approval + FHIR
 * download + due reminder, the Research tab guard (consent OFF refuses,
 * consent ON shows the labelled REPLAY brief), and offline receipt
 * verification with a tamper/restore test.
 *
 * Usage:
 *   node scripts/record-mobile-demo.mjs [--url http://127.0.0.1:4181]
 *     [--out video/sancho-mobile-demo]
 *     [--final video/sancho-mobile-demo.mp4] [--no-render]
 *
 * Prerequisites: the API (DEMO_MODE=true, CASE_STORE=memory) and the web
 * preview are already running (see scripts/record-fallback.mjs for the
 * recipe); this script never starts a server. It also never commits,
 * pushes, or touches any other server.
 *
 * Captions are burned into a black bar padded below the 720x1280 frame
 * (720x1520, H.264/yuv420p, silent) so the mobile bottom nav and the
 * Call 112 button stay visible. A short HTML label pill is recorded
 * in-frame above the bottom nav; there is deliberately no top-right
 * badge pill at 360px, because it would cover the header controls.
 *
 * After approval the shipped reminder runtime re-shows the dialog at
 * every 15 s check; those reappearances are dismissed on camera with
 * the real Taken button (counted in shots.json deviations).
 *
 * Framing note (learned 2026-12-12, run 2): with deviceScaleFactor 2,
 * setting recordVideo size to 720x1280 does NOT give a filled frame --
 * Chromium screencast stays at CSS pixels, so the UI sits in the
 * top-left 360x640 of a grey 720x1280 canvas (verified by probe, and
 * visible in the earlier draft recording). Record at
 * 360x640 (fills the frame; screenshots still benefit from DSF 2) and
 * upscale 360x640 -> 720x1280 in the ffmpeg burn instead. That change
 * is applied below but was not re-recorded before the mobile video was
 * deferred to the final build -- verify framing on the first frames
 * of the re-run before letting it burn the whole timeline.
 */
import { spawnSync } from "node:child_process";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_URL = "http://127.0.0.1:4181";
const DEFAULT_OUT = "video/sancho-mobile-demo";
const DEFAULT_FINAL = "video/sancho-mobile-demo.mp4";
const VIEW_W = 360;
const VIEW_H = 640;
const REC_W = 720; // deviceScaleFactor 2
const REC_H = 1280;
const PAD_H = 1520; // REC_H + 240px caption bar

function parseArgs(argv) {
  const options = { url: DEFAULT_URL, out: DEFAULT_OUT, final: DEFAULT_FINAL, render: true };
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
      console.log("Usage: node scripts/record-mobile-demo.mjs [--url <baseUrl>] [--out <dir>] [--final <file.mp4>] [--no-render]");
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

const titleHtml = `<!doctype html><html lang="en"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(600px 900px at 50% 0%,#0d3b2e,#071f18 70%);color:#f4f1e8;font-family:Georgia,'Times New Roman',serif">
  <div style="text-align:center;max-width:330px;padding:28px 20px">
    <div style="font-size:12px;letter-spacing:.3em;text-transform:uppercase;color:#8fd3b8;font-family:system-ui,sans-serif">Sancho · mobile interface</div>
    <h1 style="font-size:54px;margin:18px 0 8px;font-weight:500">Sancho</h1>
    <p style="font-size:19px;line-height:1.45;margin:0 0 26px;color:#d8e8df">Voice-first intake<br/>+ personal research plan</p>
    <p style="font-size:15px;line-height:1.55;margin:0;color:#f4f1e8">Recorded 2026-12-12 in Chromium,<br/>360x640 touch viewport — the same UI<br/>the Capacitor Android app wraps.<br/><strong>Not emulator footage.</strong></p>
    <p style="margin-top:26px;font-family:system-ui,sans-serif;font-size:12px;line-height:1.5;color:#8fb3a4">Prototype · synthetic data<br/>Clinician keeps the pen</p>
  </div>
</body></html>`;

const closeHtml = `<!doctype html><html lang="en"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(600px 900px at 50% 100%,#0d3b2e,#071f18 70%);color:#f4f1e8;font-family:Georgia,'Times New Roman',serif">
  <div style="text-align:center;max-width:330px;padding:28px 20px">
    <h1 style="font-size:27px;line-height:1.4;margin:0 0 22px;font-weight:500">Sancho - voice-first intake + personal research plan. Prototype, synthetic data, clinician keeps the pen.</h1>
    <p style="font-size:14px;line-height:1.6;margin:0;color:#d8e8df;font-family:system-ui,sans-serif">Mobile interface recorded in Chromium (360x640 touch) · 2026-12-12<br/>Synthetic demo patient and case only<br/>Call 112 was shown, never tapped</p>
    <p style="margin-top:26px;font-family:system-ui,sans-serif;font-size:12px;color:#8fb3a4">Sancho · prototype · finale build demo/finale-2026-12-13</p>
  </div>
</body></html>`;

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: VIEW_W, height: VIEW_H },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "en-US",
  acceptDownloads: true,
  // Screencast stays at CSS pixels even with deviceScaleFactor 2 (see
  // header note): record at the CSS viewport size so the frame fills,
  // then upscale in ffmpeg. Do not raise this to REC_W/REC_H.
  recordVideo: { dir: rawDir, size: { width: VIEW_W, height: VIEW_H } },
});
const page = await context.newPage();
page.setDefaultTimeout(20_000);

const t0 = Date.now();
const clock = () => (Date.now() - t0) / 1000;
const hold = (ms) => page.waitForTimeout(ms);
const shots = [];
const deviations = [];
let shot = null;

function begin(id, caption, label) {
  if (shot !== null) throw new Error(`shot ${shot.id} was not closed`);
  shot = { id, caption, label, start: clock() };
}

async function overlay() {
  if (shot === null || !shot.label) return;
  const label = shot.label;
  await page.evaluate((text) => {
    let el = document.getElementById("rec-label");
    if (!el) {
      el = document.createElement("div");
      el.id = "rec-label";
      document.body.appendChild(el);
    }
    el.textContent = text;
    Object.assign(el.style, {
      position: "fixed", left: "12px", right: "12px", bottom: "64px", zIndex: "2147483647",
      pointerEvents: "none", textAlign: "center",
      background: "rgba(10, 12, 11, 0.85)", color: "#fff", padding: "7px 12px", borderRadius: "10px",
      font: "600 12px/1.35 system-ui, sans-serif",
    });
  }, label).catch(() => undefined);
}

async function end(name) {
  if (shot === null) throw new Error("no open shot");
  shot.end = clock();
  const index = shots.length + 1;
  await page.screenshot({ path: path.join(stillsDir, `${String(index).padStart(2, "0")}-${name}.png`) }).catch(() => undefined);
  shots.push(shot);
  console.log(`shot ${String(index).padStart(2, "0")} ${shot.id}: ${(shot.end - shot.start).toFixed(1)}s`);
  shot = null;
}

const go = async (url) => {
  await page.goto(`${options.url}${url}`, { waitUntil: "domcontentloaded" });
  await overlay();
};

/** Smooth-scroll an element into the middle of the (inner scroller) viewport. */
async function show(locator, ms = 900) {
  await dismissReminderIfVisible().catch(() => undefined);
  await locator.first().evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" })).catch(() => undefined);
  await hold(ms);
}

async function scrollTopOfPage() {
  await page.evaluate(() => {
    const scroller = document.querySelector("div.min-h-0.flex-1");
    if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }).catch(() => undefined);
  await hold(800);
}

const mobileNavLink = (href) => page.locator(`nav[aria-label="Primary mobile"] a[href="${href}"]`);

/** Close any due-dose reminder dialog(s) that are in the way. */
const incomingDialog = () => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: /Paracetamol/ }) }).first();
let reminderDismissals = 0;

/**
 * The shipped reminder runtime re-shows the next upcoming dose at every
 * 15 s check (probed: it cycles indefinitely), so after the approval beat
 * the dialog can pop over later shots. Each reappearance is dismissed on
 * camera with its real Taken button and counted for the transcript; no
 * screen is faked and no app state is edited behind the UI.
 */
async function dismissReminderIfVisible() {
  if (!(await incomingDialog().isVisible().catch(() => false))) return false;
  const taken = page.getByRole("button", { name: "Taken", exact: true });
  if (await taken.isVisible().catch(() => false)) await taken.click({ timeout: 4000 }).catch(() => undefined);
  else await page.getByRole("button", { name: /Skip/ }).first().click({ timeout: 4000 }).catch(() => undefined);
  reminderDismissals += 1;
  console.log(`dismissed re-shown reminder dialog with Taken (total ${reminderDismissals})`);
  await hold(900);
  return true;
}

async function closeDueReminders(max = 4) {
  for (let index = 0; index < max; index += 1) {
    if (!(await dismissReminderIfVisible())) return;
  }
}

/** Hold for `ms` while dismissing any re-shown reminder dialog on camera. */
async function holdWatching(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await dismissReminderIfVisible()) continue;
    await page.waitForTimeout(Math.min(600, Math.max(50, until - Date.now())));
  }
}

/** Click, dismissing a re-shown reminder dialog first if it intercepts. */
async function clickWhenClear(locator, label) {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    if (await dismissReminderIfVisible()) continue;
    try {
      await locator.click({ timeout: 3500 });
      return;
    } catch {
      await hold(600);
    }
  }
  throw new Error(`clickWhenClear: could not click ${label} after dismissing reminder dialogs`);
}

let ttsVoices = [];
let ttsProbed = false;

try {
  // 1 · Title card (honest labelling: mobile interface, not emulator).
  begin("title", "Sancho mobile demo (2026-12-12): mobile interface in Chromium, 360x640 - not emulator footage.", null);
  await page.setContent(titleHtml, { waitUntil: "domcontentloaded" });
  // Headless TTS probe, used only to decide the Hear-summary beat honestly.
  ttsVoices = await page.evaluate(async () => {
    if (!("speechSynthesis" in window)) return [];
    try {
      const existing = window.speechSynthesis.getVoices();
      if (existing.length > 0) return existing.map((v) => v.lang);
      await new Promise((resolve) => setTimeout(resolve, 350));
      return window.speechSynthesis.getVoices().map((v) => v.lang);
    } catch {
      return [];
    }
  }).catch(() => []);
  ttsProbed = true;
  console.log(`TTS probe: ${ttsVoices.length} speech voice(s) in headless Chromium: ${JSON.stringify(ttsVoices.slice(0, 5))}`);
  if (ttsVoices.length === 0) {
    deviations.push("Headless Chromium exposes speechSynthesis but zero voices, so the Research 'Hear the summary' button is left untouched and captioned as such.");
  }
  await hold(5000);
  await end("title");

  // 2 · Home (mobile), then tap the new Research tab in the bottom nav.
  await go("/");
  await page.getByRole("heading", { name: "Your care, in your words" }).waitFor();
  begin("home", "Home on mobile. The new Research tab is in the bottom nav - tap it next.", "Mobile interface · synthetic demo");
  await overlay();
  await hold(4500);
  await mobileNavLink("/research").click();
  await end("home");

  // 3 · Research first look: consent OFF, guard refuses.
  await page.getByRole("heading", { name: "Personal research plan" }).waitFor();
  begin("research-teaser", "Research opens with consent OFF: guard decision refuse for create_research_brief.", "Research · consent OFF");
  await overlay();
  await hold(2000);
  await show(page.getByText(/blocked by the guard/).first(), 800);
  await hold(2200);
  await end("research-teaser");

  // 4 · Back Home via the bottom nav, then Start intake.
  await mobileNavLink("/").click();
  await page.getByRole("heading", { name: "Your care, in your words" }).waitFor();
  begin("home-again", "Back Home, then Start intake (the big green Consult Sancho button).", "Home · start intake");
  await overlay();
  await hold(3000);
  await page.getByRole("link", { name: /Consult Sancho/ }).first().click();
  await end("home-again");

  // 5 · Language: Hindi for Kamla's intake.
  await page.getByRole("heading", { name: "Choose your language" }).waitFor();
  begin("language", "Kamla's intake in Hindi: choose Hindi - speak and listen by voice.", "Language · Hindi");
  await overlay();
  await hold(3200);
  const hindiButton = page.getByRole("button", { name: /Hindi/ }).filter({ hasText: /Speak & listen/ }).first();
  await (await hindiButton.count()) > 0 ? hindiButton.click() : page.getByRole("button", { name: /Hindi/ }).first().click();
  await end("language");

  // 6 · Three separate consents: microphone ON, camera ON, cloud OFF.
  await page.getByRole("heading", { name: "शुरू करने से पहले आपकी अनुमति" }).waitFor();
  begin("consent", "Three consents, separate choices: microphone ON, camera ON, cloud OFF.", "Consent · mic ON · camera ON · cloud OFF");
  await overlay();
  await hold(2000);
  const toggles = page.locator("button[aria-pressed]");
  await show(page.getByText("माइक्रोफ़ोन (बोलकर जवाब दें)"), 500);
  await toggles.nth(0).click();
  await hold(1600);
  await show(page.getByText("कैमरा (दवाई के पत्ते की फ़ोटो)"), 500);
  await toggles.nth(1).click();
  await hold(1600);
  await show(page.getByText("डॉक्टर की समीक्षा के लिए भेजें"), 500);
  await hold(2200);
  const consentStates = [];
  for (let index = 0; index < 3; index += 1) consentStates.push(await toggles.nth(index).getAttribute("aria-pressed"));
  console.log(`consent aria-pressed states (mic, camera, cloud): ${JSON.stringify(consentStates)}`);
  if (JSON.stringify(consentStates) !== JSON.stringify(["true", "true", "false"])) {
    shot.caption = `Consent states on screen are mic=${consentStates[0]}, camera=${consentStates[1]}, cloud=${consentStates[2]} (see transcript).`;
    deviations.push(`Consent toggles ended as ${JSON.stringify(consentStates)}, not [true,true,false]; caption was rewritten to match the screen.`);
  }
  await end("consent");
  await page.getByRole("button", { name: /सवाल शुरू करें/ }).click();

  // 7 · Q1 tap mirror: breathing trouble? No.
  await page.getByText(/सवाल 1/).waitFor();
  begin("q1", "Q1 of 7 in Hindi: trouble breathing or speaking? Tap No - every question has a tap mirror.", "Intake · tap answers (Hindi)");
  await overlay();
  await scrollTopOfPage();
  await hold(1800);
  await show(page.locator('button[data-value="no"]'), 600);
  await hold(1800);
  await page.locator('button[data-value="no"]').click();
  await end("q1");

  // 8 · Q2 tap mirror: chest pain? Yes -> emergency.
  await page.getByText(/सवाल 2/).waitFor();
  begin("q2", "Q2: chest pain, tightness or severe dizziness? Tap Yes.", "Intake · chest pain = Yes");
  await overlay();
  await scrollTopOfPage();
  await hold(1800);
  await show(page.locator('button[data-value="yes"]'), 600);
  await hold(1800);
  await page.locator('button[data-value="yes"]').click();
  await end("q2");

  // 9 · Emergency screen. Call 112 is visible, NEVER tapped.
  await page.getByRole("link", { name: /112/ }).waitFor();
  begin("emergency", "Emergency: Call 112 shown, never tapped. Deterministic rule - no model, no network.", null);
  await overlay();
  await hold(6500);
  await end("emergency");

  // 10 · Clinician queue -> Demo case.
  await go("/clinician");
  await page.getByRole("heading", { name: "Clinician queue" }).waitFor();
  begin("queue", "Clinician queue in demo mode: one synthetic demo case, unclear flag.", "Clinician queue · synthetic");
  await overlay();
  await hold(3200);
  await page.getByRole("button", { name: "Demo case" }).click();
  await end("queue");

  // 11 · Case brief + expanded source evidence + unconfirmed photo candidate.
  await page.getByRole("heading", { name: "Clinician evidence workspace" }).waitFor();
  begin("brief", "Demo case brief: exact words, English translation, source span, unconfirmed photo.", "Demo case · source evidence");
  await overlay();
  await hold(2000);
  await page.getByText("Show source evidence").first().click();
  await page.getByText(/Characters 0–5/).waitFor();
  await show(page.getByText(/Characters 0–5/), 600);
  await hold(2600);
  await show(page.getByText(/Unconfirmed, from photo/), 600);
  await hold(2600);
  await end("brief");

  // 12 · Two-step approval, step 1: dialog only.
  await page.getByRole("button", { name: "Approve and create reminder" }).scrollIntoViewIfNeeded();
  begin("approval-dialog", "Two-step approval: this button only opens the Confirm reminder dialog.", "Approval · step 1 of 2");
  await overlay();
  await hold(1600);
  await page.getByRole("button", { name: "Approve and create reminder" }).click();
  await page.getByText("Confirm reminder").waitFor();
  await hold(3000);
  await end("approval-dialog");

  // 13 · Confirm approval, then Export FHIR R4 (download observed).
  begin("approved-fhir", "Confirm approval creates the reminder. Export FHIR R4 downloads the bundle.", "Approved · FHIR export");
  await overlay();
  await page.getByRole("button", { name: "Confirm approval" }).click();
  await page.getByText(/Approved\. Reminder created/).waitFor();
  await holdWatching(1600);
  await page.getByRole("button", { name: "Export FHIR R4" }).scrollIntoViewIfNeeded();
  await hold(600);
  const downloadPromise = page.waitForEvent("download", { timeout: 10_000 }).catch(() => null);
  await page.getByRole("button", { name: "Export FHIR R4" }).click().catch(() => undefined);
  const download = await downloadPromise;
  if (download) {
    const name = download.suggestedFilename();
    console.log(`downloaded ${name}`);
    shot.download = name;
  } else {
    console.log("no download event; the FHIR export click did not complete");
    shot.caption = "Confirm approval creates the reminder. Export FHIR R4 was tapped but no download arrived in this recording.";
    deviations.push("FHIR export produced no download event in this recording; caption rewritten to match the screen.");
  }
  await holdWatching(2400);
  await end("approved-fhir");

  // 14 · Due-dose reminder dialog, if it appears (runtime checks on an
  // interval and on visibilitychange; nudge that same event, as the
  // desktop fallback recorder does -- no screen is faked).
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))).catch(() => undefined);
  const reminderAppeared = await incomingDialog().waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  if (reminderAppeared) {
    begin("reminder", "Approved dose is due: the incoming reminder dialog opens. Tap Taken (demo).", null);
    await overlay();
    await hold(3200);
    await page.getByRole("button", { name: "Taken", exact: true }).click().catch(() => undefined);
    await hold(1100);
    await closeDueReminders();
    deviations.push("Reminder dialog was surfaced by dispatching the visibilitychange event the app's reminder check listens for (the interval check had not fired yet); the dialog itself is the real app screen and Taken was really tapped.");
    await end("reminder");
  } else {
    console.log("reminder dialog did not appear; skipping that shot");
    deviations.push("Due-dose reminder dialog did not appear within 5s of the visibilitychange nudge, so that beat is absent from the video (not staged).");
  }

  // 15 · Research tab: consent OFF -> guard refuses (visible).
  await closeDueReminders();
  await mobileNavLink("/research").click();
  await page.getByTestId("research-guard-decision").waitFor();
  begin("research-off", "Research again: separate consent OFF, guard refuses - nothing created or sent.", "Research · guard refuses");
  await overlay();
  await holdWatching(2000);
  await show(page.getByText(/गार्ड ने शोध|blocked by the guard/).first(), 700);
  await holdWatching(2800);
  await end("research-off");

  // 16 · Consent ON -> clinician_review + scrubbed snapshot preview.
  await show(page.locator('input[type="checkbox"]').first(), 500);
  begin("research-on", "Consent ON: guard moves to clinician_review. Scrubbed snapshot - identifiers stay OFF.", "Research · consent ON");
  await overlay();
  await clickWhenClear(page.locator('input[type="checkbox"]').first(), "research consent checkbox");
  await page.waitForFunction(() => document.querySelector('[data-testid="research-guard-decision"]')?.textContent?.trim() === "clinician_review", null, { timeout: 10_000 }).catch(() => undefined);
  await holdWatching(1600);
  await show(page.getByText(/Symptoms \(scrubbed\)/), 600);
  await holdWatching(2400);
  await show(page.getByRole("heading", { name: /: OFF/ }).first(), 600);
  await holdWatching(2400);
  await end("research-on");

  // 17 · Labelled REPLAY brief with citations.
  // NOTE (run 2, 2026-12-12): this shot took 30.7s instead of ~11s and
  // the reminder dialog covered it for ~20s despite the watcher, which
  // suggests one of the smooth scrollIntoView calls blocked for a
  // default-timeout cycle. If the re-run reproduces it, switch show()
  // to behavior:"auto" (instant, like record-fallback) and/or trim
  // these holds -- total run-2 duration was 156.4s, over the 150s aim.
  begin("research-brief", "Labelled REPLAY brief: synthetic papers cited, non-diagnostic - clinician must verify.", "Research · REPLAY brief");
  await overlay();
  await show(page.getByText(/REPLAY - RECORDED/).first(), 700);
  await holdWatching(2400);
  await show(page.getByText(/synthetic-t2d-001/).first(), 700);
  await holdWatching(2800);
  await show(page.getByText(/Two possible explanations/), 700);
  await holdWatching(2400);
  await end("research-brief");

  // 18 · Hear the summary: tap only if headless TTS voices actually exist.
  const hearButton = page.getByRole("button", { name: /सारांश सुनें|Hear the summary/ }).first();
  const hearDisabled = await hearButton.isDisabled().catch(() => true);
  if (ttsProbed && ttsVoices.length > 0 && !hearDisabled) {
    begin("hear-summary", "Hear the summary: tapped - playback status appears on screen.", "Research · hear summary");
    await overlay();
    await hearButton.scrollIntoViewIfNeeded().catch(() => undefined);
    await clickWhenClear(hearButton, "Hear the summary button").catch(() => undefined);
    await holdWatching(3500);
  } else {
    begin("hear-summary", "Hear the summary left untouched: no speech voices headless, so TTS cannot be proved here.", "Research · hear (untouched)");
    await overlay();
    await dismissReminderIfVisible().catch(() => undefined);
    await hearButton.scrollIntoViewIfNeeded().catch(() => undefined);
    await holdWatching(3800);
  }
  await end("hear-summary");

  // 19 · Receipt: plain /receipt (bundled demo receipt, Hindi UI first),
  // then switch the visible UI language back to English via the header toggle.
  await go("/receipt");
  await page.getByText(/हस्ताक्षर ऑफ़लाइन सत्यापित|Signature verified offline/).waitFor();
  begin("receipt-switch", "Plain /receipt: bundled demo receipt verified offline. Switch UI language to English.", "Receipt · verified offline");
  await overlay();
  await holdWatching(2400);
  await clickWhenClear(page.getByRole("button", { name: /switch to English/ }), "header language toggle").catch(async () => {
    await clickWhenClear(page.getByRole("button", { name: /EN|हिन्दी/ }).first(), "header language toggle (fallback)");
  });
  await page.getByText(/Signature verified offline/).waitFor().catch(() => undefined);
  await holdWatching(1200);
  await end("receipt-switch");

  // 20 · Signature verified offline (English UI).
  begin("receipt-verified", "Signature verified offline: Ed25519 and hash rechecked on this device, no network.", "Receipt · signature_valid");
  await overlay();
  await holdWatching(2200);
  await show(page.getByText(/Signature verified offline/), 600);
  await holdWatching(1800);
  await end("receipt-verified");

  // 21 · Tamper -> Cannot verify -> Restore.
  begin("tamper", "Tamper with a field: hash changes, Cannot verify. Restore returns to verified.", "Receipt · tamper test");
  await overlay();
  await dismissReminderIfVisible().catch(() => undefined);
  await page.getByRole("button", { name: "Tamper with a field" }).scrollIntoViewIfNeeded();
  await holdWatching(1200);
  await clickWhenClear(page.getByRole("button", { name: "Tamper with a field" }), "Tamper with a field");
  await page.getByText(/Cannot verify/).waitFor();
  await show(page.getByText(/Cannot verify/).first(), 500);
  await holdWatching(2600);
  await clickWhenClear(page.getByRole("button", { name: "Restore the receipt" }), "Restore the receipt");
  await page.getByText(/Signature verified offline/).waitFor().catch(() => undefined);
  await show(page.getByText(/Signature verified offline/), 500);
  await holdWatching(2200);
  await end("tamper");

  // 22 · End card with the required closing text.
  begin("close", "Sancho - voice-first intake + personal research plan. Prototype, synthetic data, clinician keeps the pen.", null);
  await page.setContent(closeHtml, { waitUntil: "domcontentloaded" });
  await hold(6500);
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

deviations.push("Research page at 360px wide: the content column measures ~404px, so the right edge (~44px) is clipped in the viewport (measured in a probe: scrollWidth 404 vs clientWidth 360). The video shows the page as shipped; text remains mostly readable because lines wrap, but right-edge words are cut. No UI change was made for this recording.");
if (reminderDismissals > 0) {
  deviations.push(`Reminder runtime re-showed the reminder dialog at later 15s checks during the research/receipt segment (shipped behaviour in this build: the next upcoming dose is shown at every check). Each reappearance was dismissed on camera with the real Taken button, ${reminderDismissals} time(s) in total by the recorder's watcher, plus the deliberate Taken tap in the reminder beat itself.`);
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
const writeSrt = (scale) => shots
  .map((entry, index) => {
    const next = shots[index + 1];
    const start = (entry.start + 0.15) * scale;
    const end = next ? next.start * scale - 0.05 : Math.max(entry.end * scale - 0.05, start + 1);
    return `${index + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${entry.caption}\n`;
  })
  .join("\n");
await writeFile(path.join(outDir, "captions.srt"), writeSrt(1), "utf8");
await writeFile(
  path.join(outDir, "shots.json"),
  JSON.stringify({
    url: options.url,
    recordedAt: new Date().toISOString(),
    viewport: { width: VIEW_W, height: VIEW_H, deviceScaleFactor: 2, recordSize: `${REC_W}x${REC_H}` },
    ttsVoicesHeadless: ttsVoices,
    lastEnd,
    deviations,
    shots,
  }, null, 2),
  "utf8",
);
console.log(`wrote ${path.join(outDir, "captions.srt")} (${shots.length} cues, last shot ends ${lastEnd.toFixed(1)}s)`);

if (!options.render) process.exit(0);

const raw = path.join(rawDir, "walkthrough.webm");
const captioned = path.join(outDir, "walkthrough-captioned.mp4");
const finalPath = options.final ?? path.join(outDir, "sancho-mobile-demo-2026-12-12.mp4");
const srtPath = path.join(outDir, "captions.srt").replaceAll("\\", "/").replaceAll(":", "\\:");

// Compare the video clock with the shot clock; scale cues only on a real drift.
const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", raw], { encoding: "utf8" });
const duration = Number.parseFloat(probe.stdout.trim());
if (!Number.isFinite(duration) || duration <= 0) throw new Error("ffprobe could not read the recorded video duration");
const scale = lastEnd > 0 ? duration / lastEnd : 1;
if (Math.abs(scale - 1) > 0.03) {
  await writeFile(path.join(outDir, "captions.srt"), writeSrt(scale), "utf8");
  console.log(`scaled captions by ${scale.toFixed(4)} to match the ${duration.toFixed(1)}s video`);
} else {
  console.log(`video ${duration.toFixed(1)}s vs shot clock ${lastEnd.toFixed(1)}s (${scale.toFixed(4)}); captions kept on the wall clock`);
}

// Captions sit in a black bar padded below the frame, so the mobile nav,
// Call 112 and dialog buttons stay visible in the 720x1280 UI area.
const style = [
  "FontName=DejaVu Sans",
  "FontSize=9",
  "PrimaryColour=&H00FFFFFF",
  "OutlineColour=&H00000000",
  "BackColour=&H99000000",
  "BorderStyle=3",
  "Outline=1",
  "Shadow=0",
  "MarginV=16",
  "MarginL=20",
  "MarginR=20",
  "Alignment=2",
].join(",");

const burn = spawnSync(
  "ffmpeg",
  [
    "-y", "-i", raw,
    "-vf", `scale=${REC_W}:${REC_H}:flags=lanczos,pad=${REC_W}:${PAD_H}:0:0:black,subtitles=${srtPath}:force_style='${style}'`,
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
