import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { blockingViolations } from "../lib/a11y";
import { PATIENT_ROUTES, CLINICIAN_ROUTES } from "./routes";
test.describe("WP11 accessibility", () => {
  for (const route of [...PATIENT_ROUTES, ...CLINICIAN_ROUTES]) test(`[R3.1] axe has no blocking violations on ${route}`, async ({ page }) => {
    await page.goto(route); await page.waitForLoadState("domcontentloaded");
    // Lazy routes render a "Loading …" Suspense fallback first; axe against
    // the fallback proves nothing about the real page. Wait it out (no-op
    // on eager routes, where the locator never attaches).
    await page.locator('p[role="status"]').filter({ hasText: /^Loading / }).waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
    const result = await new AxeBuilder({ page }).analyze(); expect(blockingViolations(result.violations)).toEqual([]);
  });
  test("[R3.2] patient interactive targets are at least 56 CSS px", async ({ page }) => {
    await page.goto("/intake");
    // /intake is lazy ChatPage: wait for the real composer, not the fallback
    // (an empty main would pass vacuously with zero controls measured).
    await expect(page.getByLabel("Type what is bothering you")).toBeVisible();
    // Measure after webfonts settle: min-h-14 controls are exactly 56px at
    // rest but can report 55.99998px mid-font-swap (sub-pixel transient).
    await page.evaluate(() => document.fonts.ready);
    const problems = await page.locator("main button:visible, main a[href]:visible, main input:visible").evaluateAll((elements) => elements.map((element) => { const r = element.getBoundingClientRect(); return { label: element.textContent?.trim() || element.getAttribute("aria-label") || element.tagName, width: r.width, height: r.height }; }).filter((item) => item.width < 56 || item.height < 56));
    expect(problems).toEqual([]);
  });
});
