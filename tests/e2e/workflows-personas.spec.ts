import { expect, test, type Page } from "@playwright/test";
import { stat } from "node:fs/promises";

/**
 * A3 top demo-risk gaps (G-A..G-E, G-G). Ported from the workflow-test lane
 * (/root/WORKFLOW-TESTS-S1S10-2026-12-13.md) after fixes F1/F2:
 * - tap answers use the language-independent BigChoice mirrors
 *   `button[data-value="yes|no|unsure|..."]` (apps/web/src/ui/BigChoice.tsx:28).
 * - open questions advance via the visible "Next question" / "अगला सवाल" tap
 *   button (apps/web/src/intake/QuestionView.tsx): an explicit tap with no
 *   spoken answer records `missing` (didn't-catch) and advances; it never
 *   fabricates a spoken/no answer and never auto-advances.
 * - a Settings language switch mid-flow must persist into the intake (F2).
 */
const START = /^(Start questions|सवाल शुरू करें)$/;

async function openControlledIntake(page: Page): Promise<void> {
  await page.goto("/intake");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
}

async function allowConsents(page: Page, indexes: readonly number[]): Promise<void> {
  const toggles = page.locator("button[aria-pressed]");
  for (const index of indexes) {
    await toggles.nth(index).click();
    await expect(toggles.nth(index)).toHaveAttribute("aria-pressed", "true");
  }
}

async function tapChoice(page: Page, value: "yes" | "no" | "unsure"): Promise<void> {
  await page.locator(`button[data-value="${value}"]`).click();
}

async function expectNoCatalogKeys(page: Page): Promise<void> {
  const text = await page.locator("body").innerText();
  expect(text).not.toMatch(/\b(?:choice|emergency|intake|notice|research|banner)\.[A-Za-z]/);
}

test.beforeEach(async ({}, testInfo) => {
  testInfo.setTimeout(90_000);
});

test("[workflows-personas] G-A offline intake completion: Hinglish, answers to summary offline, exactly one upload on reconnect, case in /cases", async ({ page, context }) => {
  // Exactly-once = exactly one successful POST delivered to the server.
  // Raw request attempts are also counted by Playwright while offline, but
  // those never reach the server: the queue retries with backoff under the
  // same Idempotency-Key (apps/web/src/queue/queue.ts). Counting only ok
  // responses keeps the assertion at full strength against duplicate
  // successful posts while ignoring offline attempts that cannot deliver.
  let uploads = 0;
  const uploadKeys = new Set<string>();
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() === "POST" && new URL(request.url()).pathname === "/v1/cases" && response.ok()) {
      uploads += 1;
      const key = request.headers()["idempotency-key"];
      if (key) uploadKeys.add(key);
    }
  });
  await openControlledIntake(page);
  await page.getByRole("button", { name: /Hinglish/ }).click();
  await allowConsents(page, [0, 1, 2]);
  await context.setOffline(true);
  await page.getByRole("button", { name: START }).click();

  // Q1/Q2 are yes/no red-flag questions: tap the BigChoice mirrors.
  await expect(page.getByText(/सवाल 1 \/ 7|Question 1 of 7/)).toBeVisible();
  await tapChoice(page, "no");
  await expect(page.getByText(/सवाल 2 \/ 7|Question 2 of 7/)).toBeVisible();
  await tapChoice(page, "no");

  // Q3..Q7 are open questions: the only tap-only advance offered is
  // "Next question" / "अगला सवाल" (QuestionView.tsx:267). Assert each step.
  for (let q = 3; q <= 7; q += 1) {
    await expect(page.getByText(new RegExp(`सवाल ${q} / 7|Question ${q} of 7`))).toBeVisible();
    await page.getByRole("button", { name: /अगला सवाल|Next question/ }).click();
  }

  // Camera consent was granted, so completion passes the optional photo step.
  await expect(page.getByText(/दवाई के पत्ते की फ़ोटो|Medicine label/)).toBeVisible();
  await page.getByRole("button", { name: /आगे बढ़ें|Continue/ }).click();

  // Summary reached entirely offline; reload at summary retains answers.
  await expect(page.getByText(/आपकी जानकारी सहेजी गई है|Intake summary/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/आपकी जानकारी सहेजी गई है|Intake summary/)).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => uploads, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(2500);
  expect(uploads).toBe(1);
  expect(uploadKeys.size).toBe(1);
  // Summary status flips to sent only after the upload response is processed
  // (IntakeScreen queue onState); wait for it before reading the store screen.
  await expect(page.getByText(/डॉक्टर की समीक्षा के लिए भेजा गया|sent to clinician/)).toBeVisible();

  await page.goto("/cases");
  await expect(page.getByText("Saved cases")).toBeVisible();
  await expect(page.getByText(/Case [0-9a-f]{8}/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Sent to your care team/)).toBeVisible();
});

test("[workflows-personas] G-B red-flag tap yes in Hindi: breathing trouble -> emergency tel:112 visible offline", async ({ page, context }) => {
  await openControlledIntake(page);
  await page.getByRole("button", { name: /हिन्दी/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await allowConsents(page, [0, 1, 2]);
  await context.setOffline(true);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(/सवाल 1 \/ 7/)).toBeVisible();
  await expectNoCatalogKeys(page);

  await tapChoice(page, "yes");

  // EmergencyScreen (apps/web/src/emergency/EmergencyScreen.tsx:36-41).
  await expect(page.getByRole("link", { name: /112/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /112/ })).toHaveAttribute("href", "tel:112");
  // Heading role: the same phrase also occurs in the body paragraph
  // (EmergencyScreen.tsx:25-30), so getByText would strict-mode-violate.
  await expect(page.getByRole("heading", { name: /आपातकालीन सहायता/ })).toBeVisible();
  await expect(page.getByText(/सवाल 2 \/ 7/)).toHaveCount(0);
});

test("[workflows-personas] G-B/G-C red-flag tap yes in Tamil interface: tap yes -> emergency tel:112 visible offline", async ({ page, context }) => {
  await openControlledIntake(page);
  await page.getByRole("button", { name: /தமிழ்/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ta");
  await allowConsents(page, [0, 1, 2]);
  await context.setOffline(true);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(/Question 1 of 7/)).toBeVisible();
  // Tamil interface: BigChoice labels come from the ta catalog.
  await expect(page.locator('button[data-value="yes"]')).toContainText("ஆம்");
  await expectNoCatalogKeys(page);

  await tapChoice(page, "yes");

  await expect(page.getByRole("link", { name: /112/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /112/ })).toHaveAttribute("href", "tel:112");
  await expect(page.getByText(/அவசர உதவி/)).toBeVisible();
  await expect(page.getByText(/Question 2 of 7/)).toHaveCount(0);
});

test("[workflows-personas] G-D consent decline: research/cloud guard refuses brief; mic declined -> buttons-only intake with honest banner, no mic calls", async ({ page }) => {
  // Leg 1 (cloud/research declined): the research guard must refuse.
  // ResearchPlanScreen.tsx:16-25,54-55,155-161; default research consent off.
  await page.goto("/research");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByTestId("research-guard-decision")).toHaveText("refuse");
  await expect(page.getByText("Research brief blocked by the guard")).toBeVisible();
  await expect(page.getByText("synthetic-t2d-001")).toHaveCount(0);

  // Leg 2 (mic declined): spy on getUserMedia, grant camera+cloud only.
  await page.addInitScript(() => {
    const w = window as unknown as { __micCalls?: number; __origGUM?: unknown };
    w.__micCalls = 0;
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        w.__origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (...args: unknown[]) => {
          w.__micCalls = (w.__micCalls ?? 0) + 1;
          return (w.__origGUM as (...a: unknown[]) => Promise<unknown>)(...args) as never;
        };
      } catch { w.__micCalls = -1; }
    }
  });
  await openControlledIntake(page);
  await page.getByRole("button", { name: /Hinglish/ }).click();
  const toggles = page.locator("button[aria-pressed]");
  await expect(toggles.nth(0)).toHaveAttribute("aria-pressed", "false");
  await allowConsents(page, [1, 2]);
  await expect(toggles.nth(0)).toHaveAttribute("aria-pressed", "false");

  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(/सवाल 1 \/ 7|Question 1 of 7/)).toBeVisible();
  // Honest buttons-only banner (QuestionView.tsx:181-187), Hinglish => Hindi copy.
  await expect(page.getByRole("alert")).toContainText(/माइक्रोफ़ोन अभी बंद है|Microphone is not enabled/);

  await tapChoice(page, "no");
  await expect(page.getByText(/सवाल 2 \/ 7|Question 2 of 7/)).toBeVisible();
  await tapChoice(page, "no");

  // Buttons-only advance through the open questions must reach summary:
  // no recording control loop, no getUserMedia invocation.
  for (let q = 3; q <= 7; q += 1) {
    await expect(page.getByText(new RegExp(`सवाल ${q} / 7|Question ${q} of 7`))).toBeVisible();
    await page.getByRole("button", { name: /अगला सवाल|Next question/ }).click();
  }
  await expect(page.getByText(/दवाई के पत्ते की फ़ोटो|Medicine label/)).toBeVisible();
  await page.getByRole("button", { name: /आगे बढ़ें|Continue/ }).click();
  await expect(page.getByText(/आपकी जानकारी सहेजी गई है|Intake summary/)).toBeVisible();
  await expect(page.getByText(/रिकॉर्ड हो रहा है|Recording ·/)).toHaveCount(0);
  const micCalls = await page.evaluate(() => (window as unknown as { __micCalls?: number }).__micCalls ?? 0);
  expect(micCalls).toBe(0);
});

test("[workflows-personas] G-E mid-flow language switch: start Hindi, at Q2 switch to English via Settings, progress preserved, no catalog keys", async ({ page }) => {
  await openControlledIntake(page);
  await page.getByRole("button", { name: /हिन्दी/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await allowConsents(page, [0, 1, 2]);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(/सवाल 1 \/ 7/)).toBeVisible();
  await tapChoice(page, "no");
  await expect(page.getByText(/सवाल 2 \/ 7/)).toBeVisible();
  // Let the saveActiveIntake effect (seal + IndexedDB put) flush before
  // navigating away; instant navigation can race that async write.
  await page.waitForTimeout(1000);

  // The intake route is immersive (App.tsx:17,48; AppShell.tsx:116-159 hides
  // the header EN/HI toggle there), so the in-code re-entry path is Settings:
  // select at SettingsScreen.tsx:166-175 writing vc.lang + LANGUAGE_CHANGE_EVENT.
  await page.goto("/settings");
  await page.locator("select").first().selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await page.goto("/intake");
  // Progress preserved: still Q2 (Q1 answer retained, caseId/step restored).
  await expect(page.getByText(/सवाल 2 \/ 7|Question 2 of 7/)).toBeVisible();
  // Language actually switched for the intake itself, not just global chrome.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByText(/Question 2 of 7/)).toBeVisible();
  await expect(page.locator('button[data-value="yes"]')).toContainText("Yes");
  await expectNoCatalogKeys(page);
});

test("[workflows-personas] G-G delete-all + export: seeded case exports as download, delete everything removes it after reload", async ({ page }) => {
  // Seed one saved case. Completion-to-summary is covered by G-A above;
  // here Stop at the first open question is only a seeding shortcut
  // (machine.ts:11 stop -> summary) so this test isolates export/delete.
  await openControlledIntake(page);
  await page.getByRole("button", { name: /English/ }).first().click();
  await allowConsents(page, [0, 1, 2]);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(/Question 1 of 7/)).toBeVisible();
  await tapChoice(page, "no");
  await expect(page.getByText(/Question 2 of 7/)).toBeVisible();
  await tapChoice(page, "no");
  await expect(page.getByText(/Question 3 of 7/)).toBeVisible();
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect(page.getByText(/Intake summary/)).toBeVisible();
  // Let the saveCase effect (IntakeScreen.tsx:161-166) flush to IndexedDB
  // before CasesScreen mounts its one-shot listCases() read.
  await page.waitForTimeout(1000);

  await page.goto("/cases");
  await expect(page.getByText("Saved cases")).toBeVisible();
  await expect(page.getByText(/1 saved case|Case [0-9a-f]{8}/).first()).toBeVisible();
  const casesTextBefore = await page.locator("body").innerText();
  // CasesScreen.tsx:51 renders the label with CSS `uppercase`, so innerText
  // reads "CASE 8D0C8AAF"; match case-insensitively.
  expect(casesTextBefore).toMatch(/CASE [0-9A-F]{8}/i);

  await page.goto("/settings");
  await expect(page.getByText(/1 saved case on this device/)).toBeVisible();

  // Export BEFORE delete (A3 S7 ordering): observe the download event only.
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: /Export my data/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const downloaded = await stat(downloadPath!);
  expect(downloaded.size).toBeGreaterThan(0);
  await expect(page.getByText(/Exported 1 case/)).toBeVisible();

  // Delete everything (SettingsScreen.tsx:96-106,263-277), then reload proof.
  await page.getByRole("button", { name: /Delete all data/ }).click();
  await page.getByRole("button", { name: /Yes, delete everything/ }).click();
  await expect(page.getByText(/All data on this device was deleted/)).toBeVisible();
  await expect(page.getByText(/0 saved cases on this device/)).toBeVisible();

  await page.reload();
  await expect(page.getByText(/0 saved cases on this device/)).toBeVisible();
  await page.goto("/cases");
  await expect(page.getByText(/Nothing saved yet/)).toBeVisible();
});
