import { expect, type Page } from "@playwright/test";
export async function grantConsent(page: Page): Promise<void> {
  await page.goto("/intake");
  await page.getByRole("button", { name: "हिन्दी" }).click().catch(async () => { await page.getByRole("button", { name: /English/ }).first().click(); });
  await page.getByRole("button", { name: /Allow microphone/ }).click();
  await page.getByRole("button", { name: /Allow camera/ }).click();
  await page.getByRole("button", { name: /Allow cloud/ }).click();
  await expect(page.getByRole("button", { name: "Start intake" })).toBeVisible();
}
export async function seedCase(page: Page): Promise<string> { await page.goto("/clinician"); await page.getByRole("button", { name: /en unclear/ }).click(); return "10000000-0000-4000-8000-000000000001"; }
export function recordRequests(page: Page): string[] { const urls: string[] = []; page.on("request", (request) => urls.push(request.url())); return urls; }
