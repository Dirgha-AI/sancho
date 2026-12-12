#!/usr/bin/env node
/**
 * Record the shipped Sancho × Dirgha UI across core clinical intake and receipt flows.
 *
 * Captures crisp stills (1280x720 viewport at deviceScaleFactor 1.5, i.e.
 * 1920x1080 pixels) and one continuous walkthrough WebM of the real UI:
 *
 *   01-home.png                   /            patient landing view
 *   02-intake-consent.png         /intake       language choice, then consent toggles
 *   03-clinician-queue.png        /clinician    prioritized queue
 *   04-clinician-brief.png        case page     source evidence expanded, photo evidence
 *   05-clinician-approve.png      case page     two-step approval dialog
 *   06-receipt-verified.png       /receipt      verified Ed25519 receipt
 *   07-receipt-tampered.png       /receipt      tampered receipt fails verification
 *   sancho-ui-walkthrough.webm    continuous recording of the whole walkthrough
 *
 * Usage:
 *   node scripts/record-ui-clips.mjs [--url <baseUrl>] [--out <outputDir>]
 *
 * The server must already be running at --url (this script never starts one).
 * All locators below were verified against the shipped source under apps/web/src.
 */
import { readdir, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

const DEFAULT_URL = "http://127.0.0.1:4173";
const DEFAULT_OUT = "video/sancho/live-ui-clips";
const CASE_ID = "10000000-0000-4000-8000-000000000001";
const TRANSITION_MS = 700;

function parseArgs(argv) {
  const options = { url: DEFAULT_URL, out: DEFAULT_OUT };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      console.log("Usage: node scripts/record-ui-clips.mjs [--url <baseUrl>] [--out <outputDir>]");
      console.log(`  --url  Base URL of the running Sancho web app (default ${DEFAULT_URL})`);
      console.log(`  --out  Directory for PNGs and sancho-ui-walkthrough.webm (default ${DEFAULT_OUT})`);
      process.exit(0);
    }
    const value = flag.startsWith("--") && flag.includes("=")
      ? flag.slice(flag.indexOf("=") + 1)
      : argv[index + 1];
    const name = flag.startsWith("--") ? flag.slice(0, flag.indexOf("=") === -1 ? undefined : flag.indexOf("=")) : flag;
    if (name === "--url" || name === "--out") {
      if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
      if (!flag.includes("=")) index += 1;
      options[name === "--url" ? "url" : "out"] = value;
    } else {
      throw new Error(`Unknown argument: ${flag} (expected --url <baseUrl> and/or --out <outputDir>)`);
    }
  }
  options.url = options.url.replace(/\/+$/, "");
  return options;
}

// scripts/e2e.mjs drives Playwright through `npx playwright test` (@playwright/test,
// pinned in apps/web/package.json), which also provides the `playwright` package
// and re-exports `chromium`. Prefer the plain package, fall back to @playwright/test.
const playwright = await import("playwright").catch(() => import("@playwright/test"));
const { chromium } = playwright;
if (!chromium) throw new Error("Could not resolve chromium from `playwright` or `@playwright/test`");

const { url: baseUrl, out: outDir } = parseArgs(process.argv.slice(2));
const outPath = path.resolve(outDir);
await mkdir(outPath, { recursive: true });

const browser = await chromium.launch();
let context;
const saved = [];
try {
  context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1.5,
    locale: "en-US",
    recordVideo: { dir: outPath, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const videoPath = await page.video()?.path();

  const pause = () => page.waitForTimeout(TRANSITION_MS);
  const waitVisible = async (locator, label) => {
    await locator.first().waitFor({ state: "visible" });
    console.log(`visible: ${label}`);
  };
  const shot = async (name, options = {}) => {
    const filePath = path.join(outPath, name);
    await page.screenshot({ path: filePath, ...options });
    saved.push(filePath);
    console.log(`saved ${filePath}`);
    await pause();
  };

  // 01 · Patient landing view (HomePage -> PatientDashboard, heading dashboard.title).
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await waitVisible(page.getByRole("heading", { name: "Your care, in your words" }), "home heading");
  await pause();
  await shot("01-home.png");

  // 02 · Patient intake: language choice first, then the three consent toggles.
  // LanguagePicker ("Choose your language", English entry) -> ConsentStep
  // ("Before we begin"; microphone / camera / cloud rows, each an "Allow" button).
  await page.goto(`${baseUrl}/intake`, { waitUntil: "domcontentloaded" });
  await waitVisible(page.getByRole("heading", { name: "Choose your language" }), "language picker heading");
  await pause();
  await page.getByRole("button", { name: /English/ }).click();
  await waitVisible(page.getByRole("heading", { name: "Before we begin" }), "consent heading");
  await waitVisible(page.getByText("Microphone (speak answers)"), "microphone consent label");
  await waitVisible(page.getByText("Camera (medicine strip photo)"), "camera consent label");
  await waitVisible(page.getByText("Send to doctor review"), "cloud consent label");
  const allowButtons = page.getByRole("button", { name: "Allow", exact: true });
  for (let index = (await allowButtons.count()) - 1; index >= 0; index -= 1) {
    await allowButtons.nth(index).click();
    await pause();
  }
  await shot("02-intake-consent.png");

  // 03 · Clinician queue, then open the demo case through the real button.
  // ClinicianQueuePage passes caseLabel="Demo case"; header shows "Demo clinician".
  await page.goto(`${baseUrl}/clinician`, { waitUntil: "domcontentloaded" });
  await waitVisible(page.getByRole("heading", { name: "Clinician queue" }), "queue heading");
  await waitVisible(page.getByText("Demo clinician"), "demo clinician label");
  await pause();
  await shot("03-clinician-queue.png");
  await page.getByRole("button", { name: "Demo case" }).click();

  // 04 · Evidence-first case brief: expand source evidence on the drafted fact and
  // keep the unconfirmed photo candidate (ocrCandidateView label) in frame.
  // fullPage so the expanded evidence and Photo candidates section share one still.
  await page.waitForURL(`**/clinician/cases/${CASE_ID}`);
  await waitVisible(page.getByRole("heading", { name: "Clinician evidence workspace" }), "case heading");
  await waitVisible(page.getByText("AI-drafted intake brief"), "brief heading");
  await waitVisible(page.getByText("Original transcript"), "original transcript label");
  await waitVisible(page.getByText("English translation"), "english translation label");
  await waitVisible(page.getByText("Unconfirmed, from photo"), "unconfirmed photo evidence");
  await page.getByText("Show source evidence").first().click();
  await waitVisible(page.getByText("Characters 0–5: “Cough”"), "source transcript span");
  await page.getByText("Unconfirmed, from photo").scrollIntoViewIfNeeded();
  await pause();
  await shot("04-clinician-brief.png", { fullPage: true });

  // 05 · Two-step clinician approval: the first button only opens the confirm dialog.
  await page.getByRole("button", { name: "Approve and create reminder" }).click();
  await waitVisible(page.getByText("Confirm reminder"), "confirm approval dialog title");
  await waitVisible(page.getByRole("button", { name: "Confirm approval" }), "confirm approval button");
  await shot("05-clinician-approve.png");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await pause();

  // 06 · Signed receipt verified on-device (bundled demo receipt, receipt.verified).
  await page.goto(`${baseUrl}/receipt`, { waitUntil: "domcontentloaded" });
  await waitVisible(page.getByRole("heading", { name: "Verify a signed approval" }), "receipt heading");
  await waitVisible(page.getByText(/Verified/), "verified receipt status");
  await pause();
  await shot("06-receipt-verified.png");

  // 07 · Tampering flips payloadHash and verification must fail closed.
  await page.getByText("Clinician? Open verifier tools").click();
  await page.getByRole("button", { name: "Tamper with a field" }).click();
  await waitVisible(page.getByText(/Not verified/), "cannot verify receipt status");
  await page.getByText(/Not verified/).first().scrollIntoViewIfNeeded();
  await pause();
  await shot("07-receipt-tampered.png");

  // Closing the context finalizes the walkthrough video; rename it deterministically.
  await context.close();
  context = undefined;
  let recordedPath = videoPath;
  if (!recordedPath) {
    const webms = (await readdir(outPath)).filter((entry) => entry.endsWith(".webm"));
    recordedPath = webms.length ? path.join(outPath, webms.sort().at(-1)) : undefined;
  }
  if (!recordedPath) throw new Error(`No recorded WebM found in ${outPath}`);
  const walkthroughPath = path.join(outPath, "sancho-ui-walkthrough.webm");
  if (path.resolve(recordedPath) !== walkthroughPath) {
    await rm(walkthroughPath, { force: true });
    await rename(recordedPath, walkthroughPath);
  }
  saved.push(walkthroughPath);
  const { size } = await stat(walkthroughPath);
  console.log(`saved ${walkthroughPath} (${size} bytes)`);
} finally {
  await context?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
}

console.log(`ui walkthrough complete: ${saved.length} files in ${outPath}`);
for (const filePath of saved) console.log(filePath);
