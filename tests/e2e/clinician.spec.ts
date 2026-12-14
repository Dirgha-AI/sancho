import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.describe("clinician demo", () => {
  test("shows the inbox home and opens the emergency case in place (mirror approve), without putting content in the URL", async ({ page }) => {
    await page.goto("/clinician");
    // Clinbox PR4 mounted ClinicianHome at /clinician: inbox title + counts pill
    // replace the legacy demo queue heading/button (detail page below is unchanged).
    await expect(page.getByText("Clinician inbox")).toBeVisible();
    await expect(page.getByTestId("inbox-pill")).toContainText("Emergency 1");
    await expect(page.getByTestId("inbox-pill")).toContainText("Needs review 1");
    await expect(page.getByTestId("inbox-pill")).toContainText("Routine 1");
    await expect(page.getByTestId("group-emergency")).toBeVisible();
    const queueViolations = await new AxeBuilder({ page }).analyze();
    expect(queueViolations.violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
    const emergencyCard = page.locator('article[data-case-id="demo-emergency-1"]');
    await expect(emergencyCard).toBeVisible();
    await expect(emergencyCard.getByText("Asha demo")).toBeVisible();
    await expect(emergencyCard.locator('[data-state-chip="triggered"]')).toBeVisible();
    await emergencyCard.getByRole("button", { name: "Asha demo" }).click();
    // Selecting a card opens the approve-mirror panel in place (no navigation,
    // no case content in the URL) — the detail workspace below remains the
    // evidence-first case page reached from the queue route.
    const mirror = page.getByTestId("approve-mirror");
    await expect(mirror).toBeVisible();
    await expect(page.getByTestId("approve-action")).toContainText("Approve reminder tomorrow morning for Asha demo");
    expect(new URL(page.url()).pathname).toBe("/clinician");
    expect(page.url()).not.toContain("chest pain");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByRole("button", { name: "I have read it" }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.getByTestId("approve-confirmed")).toBeVisible();
    await expect(mirror).toHaveAttribute("data-confirm-via", "tap");
    const caseViolations = await new AxeBuilder({ page }).analyze();
    expect(caseViolations.violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
  });

  test("reveals source evidence and preserves an audit timeline after a fact change", async ({ page }) => {
    await page.goto("/clinician/cases/10000000-0000-4000-8000-000000000001");
    await page.getByText("Show source evidence").click();
    await expect(page.getByText("Characters 0–5: “Cough”")).toBeVisible();
    // X6: the fact's source segment is marked in the transcript; clicking the fact highlights it.
    const sourceMark = page.locator('mark[data-source-segment-for="20000000-0000-4000-8000-000000000001"]');
    await expect(sourceMark).toBeVisible();
    await expect(sourceMark).toHaveText("Cough");
    await expect(sourceMark).toHaveAttribute("data-source-message-id", "30000000-0000-4000-8000-000000000001");
    await page.getByRole("button", { name: "Highlight source segment" }).click();
    await expect(sourceMark).toHaveAttribute("aria-current", "true");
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
