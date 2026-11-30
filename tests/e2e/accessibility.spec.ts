import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { blockingViolations } from "../lib/a11y";
import { PATIENT_ROUTES, CLINICIAN_ROUTES } from "./routes";
test.describe("WP11 accessibility", () => {
  for (const route of [...PATIENT_ROUTES, ...CLINICIAN_ROUTES]) test(`[R3.1] axe has no blocking violations on ${route}`, async ({ page }) => {
    await page.goto(route); await page.waitForLoadState("domcontentloaded");
    const result = await new AxeBuilder({ page }).analyze(); expect(blockingViolations(result.violations)).toEqual([]);
  });
  test("[R3.2] patient interactive targets are at least 56 CSS px", async ({ page }) => {
    await page.goto("/intake");
    const problems = await page.locator("main button:visible, main a[href]:visible, main input:visible").evaluateAll((elements) => elements.map((element) => { const r = element.getBoundingClientRect(); return { label: element.textContent?.trim() || element.getAttribute("aria-label") || element.tagName, width: r.width, height: r.height }; }).filter((item) => item.width < 56 || item.height < 56));
    expect(problems).toEqual([]);
  });
});
