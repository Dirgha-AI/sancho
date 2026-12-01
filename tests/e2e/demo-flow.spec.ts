import { expect, test, type Page } from "@playwright/test";
import { recordRequests } from "./helpers";
const CASE_PATH = "/clinician/cases/10000000-0000-4000-8000-000000000001";
/**
 * Consent is a Yes/No sequence on /consent now (microphone, camera, cloud). A visit
 * needs all three before intake will open, so the helper grants them first.
 */
async function grantConsent(page: Page): Promise<void> {
  await page.goto("/consent");
  for (let step = 0; step < 3; step += 1) {
    await page.getByRole("button", { name: "Yes", exact: true }).click();
  }
}
async function openControlledIntake(page: Page): Promise<void> {
  await page.goto("/intake");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await grantConsent(page);
  await page.goto("/intake");
}
test("[R2.1] clinician queue opens the deterministic synthetic case", async ({ page }) => {
  const requests = recordRequests(page); await page.goto("/clinician");
  await expect(page.getByText("Clinician queue")).toBeVisible(); await page.getByRole("button", { name: "Demo case" }).click();
  await expect(page.getByText("AI-drafted intake brief")).toBeVisible(); expect(new URL(page.url()).pathname).toBe(CASE_PATH);
  expect(requests.some((url) => /Cough|Test Medicine|Paracetamol/.test(url))).toBe(false);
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
  // Consent (microphone, camera, cloud) was granted by openControlledIntake.
  await context.setOffline(true);
  await page.getByRole("button", { name: /Start intake/ }).click();
  await expect(page.getByText(/Question 1 of/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Question 1 of/)).toBeVisible();
  await expect(page.getByText(/Microphone is not available/)).toHaveCount(0);
});
test("[R2.3] offline capture uploads exactly once when connectivity returns", async ({ page, context }) => {
  let uploads = 0;
  page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname === "/v1/cases") uploads += 1; });
  await openControlledIntake(page);
  await page.getByRole("button", { name: /Hinglish/ }).click();
  // Consent (microphone, camera, cloud) was granted by openControlledIntake.
  await context.setOffline(true);
  await page.getByRole("button", { name: /Start intake/ }).click();
  await expect(page.getByText(/Question 1 of/)).toBeVisible();
  await page.reload();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => uploads, { timeout: 10000 }).toBe(1);
  await page.waitForTimeout(2500);
  expect(uploads).toBe(1);
});
