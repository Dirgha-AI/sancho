import { expect, test } from "@playwright/test";

test.describe("E06 patient dashboard", () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test("renders the two primary tasks and captures the narrow responsive view", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("patient-dashboard")).toBeVisible();
    await expect(page.getByRole("link", { name: "Start health intake" })).toHaveAttribute("href", "/intake");
    await expect(page.getByRole("link", { name: "Open voice notes" })).toHaveAttribute("href", "/voice-notes");
    const dimensions = await page.getByTestId("patient-dashboard").evaluate((element) => ({ width: element.getBoundingClientRect().width, scrollWidth: element.scrollWidth }));
    expect(dimensions.width).toBeLessThanOrEqual(360);
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(360);
    const screenshot = await page.screenshot({ path: "tests/results/dashboard-360.png", fullPage: true });
    expect(screenshot.byteLength).toBeGreaterThan(1000);
  });

  test("switches to Arabic RTL without exposing catalog keys", async ({ page }) => {
    // The header language control toggles EN/HI; Arabic is selected by the stored
    // preference, which is what a returning Arabic-speaking patient has.
    await page.addInitScript(() => { window.localStorage.setItem("vc.lang", "ar"); });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const content = await page.getByTestId("patient-dashboard").innerText();
    expect(content).not.toMatch(/(?:dashboard|voiceNotes)\.[A-Za-z]/);
    const screenshot = await page.screenshot({ path: "tests/results/dashboard-ar-rtl.png", fullPage: true });
    expect(screenshot.byteLength).toBeGreaterThan(1000);
  });

  test("keeps controls keyboard reachable and at least 56px tall", async ({ page }) => {
    await page.goto("/");
    // min-h-14 controls are exactly 56px at rest but layout can report a
    // sub-pixel height (e.g. 55.99993896484375px) after fonts settle; allow
    // only floating-point noise, not a genuinely shorter target.
    await page.evaluate(() => document.fonts.ready);
    const controls = page.locator("main a[href]:visible, main select:visible");
    const count = await controls.count();
    expect(count).toBeGreaterThanOrEqual(6);
    for (let index = 0; index < count; index += 1) {
      const control = controls.nth(index);
      const box = await control.boundingBox();
      expect(box?.height, `control ${index} is below the touch target`).toBeGreaterThanOrEqual(55.99);
      await control.focus();
      await expect(control).toBeFocused();
      const ring = await control.evaluate((element) => getComputedStyle(element).outlineStyle !== "none" || getComputedStyle(element).boxShadow !== "none");
      expect(ring, `control ${index} has no visible focus treatment`).toBe(true);
    }
  });
});
