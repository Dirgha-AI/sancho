import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.describe("clinician demo", () => {
  test("shows the queue and opens an evidence-first case without putting content in the URL", async ({ page }) => {
    await page.goto("/clinician");
    await expect(page.getByText("Demo clinician")).toBeVisible();
    await expect(page.getByText("Clinician queue")).toBeVisible();
    const queueViolations = await new AxeBuilder({ page }).analyze();
    expect(queueViolations.violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
    await page.getByRole("button", { name: "Demo case" }).click();
    await expect(page.getByText("Unconfirmed, from photo")).toBeVisible();
    await expect(page.getByText("AI-drafted intake brief")).toBeVisible();
    await expect(page.getByText("Original transcript")).toBeVisible();
    await expect(page.getByText("English translation")).toBeVisible();
    await expect(page.getByText("Clinician evidence workspace")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/clinician/cases/10000000-0000-4000-8000-000000000001");
    const caseViolations = await new AxeBuilder({ page }).analyze();
    expect(caseViolations.violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
  });

  test("reveals source evidence and preserves an audit timeline after a fact change", async ({ page }) => {
    await page.goto("/clinician/cases/10000000-0000-4000-8000-000000000001");
    await page.getByText("Show source evidence").click();
    await expect(page.getByText("Characters 0–5: “Cough”")).toBeVisible();
    await page.getByRole("button", { name: "Confirm fact" }).click();
    await expect(page.getByText("Fact confirmed")).toBeVisible();
    await expect(page.getByText("These actions preserve the original evidence")).toBeVisible();
  });

  test("keeps the split workspace usable at 360 by 640 and requires two approval actions", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto("/clinician/cases/10000000-0000-4000-8000-000000000001");
    await expect(page.getByText("Structured prescription")).toBeVisible();
    await expect(page.getByText("Audit timeline")).toBeVisible();
    const approve = page.getByRole("button", { name: "Approve and create reminder" });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(page.getByRole("button", { name: "Confirm approval" })).toBeVisible();
    await expect(page.getByText("Paracetamol", { exact: false }).first()).toBeVisible();
    const focused = await page.evaluate(() => document.activeElement?.tagName);
    expect(focused).toBe("BUTTON");
  });
});
