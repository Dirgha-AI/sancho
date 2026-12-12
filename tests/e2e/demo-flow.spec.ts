import { expect, test, type Page } from "@playwright/test";
import { recordRequests } from "./helpers";
const CASE_PATH = "/clinician/cases/10000000-0000-4000-8000-000000000001";
const START = /^(Start questions|सवाल शुरू करें)$/;
/** Progress text is localised: "Question 1 of 7" (en) / "… सवाल 1" (hi). */
const QUESTION_ONE = /(Question 1 of|सवाल 1)/;
/** Intake opens with the language picker; consent is one toggle per permission on the same screen. */
async function openControlledIntake(page: Page): Promise<void> {
  await page.goto("/intake");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
}
/** Toggle each permission on, in order, and wait for the state to stick. */
async function allowAllConsents(page: Page): Promise<void> {
  const toggles = page.locator("button[aria-pressed]");
  for (let index = 0; index < 3; index += 1) {
    await toggles.nth(index).click();
    await expect(toggles.nth(index)).toHaveAttribute("aria-pressed", "true");
  }
}
test("[R2.1] clinician inbox opens the emergency demo case in place (mirror approve)", async ({ page }) => {
  const requests = recordRequests(page); await page.goto("/clinician");
  // Clinbox PR4: /clinician is the inbox home; the emergency demo case opens
  // in place via its card (detail workspace remains at CASE_PATH, covered by
  // clinician.spec's direct-navigation tests).
  await expect(page.getByText("Clinician inbox")).toBeVisible();
  await expect(page.getByTestId("inbox-pill")).toContainText("Emergency 1");
  await page.locator('article[data-case-id="demo-emergency-1"]').getByRole("button", { name: "Asha demo" }).click();
  await expect(page.getByTestId("approve-action")).toContainText("Approve reminder tomorrow morning for Asha demo");
  expect(new URL(page.url()).pathname).toBe("/clinician");
  expect(requests.some((url) => /Cough|Test Medicine|Paracetamol|chest pain/i.test(url))).toBe(false);
});
test("[R2.4] approval requires the explicit confirmation action", async ({ page }) => {
  await page.goto(CASE_PATH); const approve = page.getByRole("button", { name: "Approve and create reminder" }); await expect(approve).toBeEnabled(); await approve.click();
  await expect(page.getByRole("button", { name: "Confirm approval" })).toBeVisible(); await page.getByRole("button", { name: "Cancel" }).click(); await expect(page.getByText("Approved. Reminder created", { exact: false })).toHaveCount(0);
});
test("[R2.2] emergency route exposes tel:112 without network access", async ({ page, context }) => {
  await page.goto("/emergency"); await context.setOffline(true); await expect(page.getByRole("link", { name: "Call 112" })).toHaveAttribute("href", "tel:112");
});
test("[R2.1] full Hindi/Hinglish consent-gated offline capture and reload", async ({ page, context }) => {
  await openControlledIntake(page);
  await page.getByRole("button", { name: /Hinglish/ }).click();
  await allowAllConsents(page);
  await context.setOffline(true);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(QUESTION_ONE)).toBeVisible();
  await page.reload();
  await expect(page.getByText(QUESTION_ONE)).toBeVisible();
  await expect(page.getByText(/Microphone is not available/)).toHaveCount(0);
});
test("[R2.3] offline capture uploads exactly once when connectivity returns", async ({ page, context }) => {
  let uploads = 0;
  page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname === "/v1/cases") uploads += 1; });
  await openControlledIntake(page);
  await page.getByRole("button", { name: /Hinglish/ }).click();
  await allowAllConsents(page);
  await context.setOffline(true);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByText(QUESTION_ONE)).toBeVisible();
  await page.reload();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => uploads, { timeout: 10000 }).toBe(1);
  await page.waitForTimeout(2500);
  expect(uploads).toBe(1);
});
