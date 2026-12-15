import { expect, test } from "@playwright/test";

test("[research] consent off by default: guard refuses the brief and shows the snapshot preview", async ({ page }) => {
  await page.goto("/research");
  await expect(page.getByRole("heading", { name: "Personal research plan" })).toBeVisible();
  await expect(page.getByText("REPLAY - recorded synthetic example").first()).toBeVisible();
  // Step 1: separate research consent defaults off and the guard visibly blocks.
  const toggle = page.getByRole("checkbox");
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId("research-guard-decision")).toHaveText("refuse");
  await expect(page.getByText(/Research consent is OFF, so a research brief is refused/).first()).toBeVisible();
  await expect(page.getByText(/research_consent_missing_or_declined/)).toHaveCount(0);
  await expect(page.getByText("Research brief blocked by the guard")).toBeVisible();
  await expect(page.getByText("synthetic-t2d-001")).toHaveCount(0);
  // Step 2: snapshot preview with the explicit never-leave list.
  await expect(page.getByText("case_7f3a")).toBeVisible();
  await expect(page.getByText("not recorded")).toBeVisible();
  await expect(page.getByText("Name, phone, email and IDs never leave this device.", { exact: true })).toBeVisible();
  await expect(page.getByText("government IDs: OFF")).toBeVisible();
});

test("[research] consent on: labelled replay brief appears with safety literals and hear button", async ({ page }) => {
  await page.goto("/research");
  await page.getByRole("checkbox").check();
  await expect(page.getByTestId("research-guard-decision")).toHaveText("clinician_review");
  await expect(page.getByText("Research brief blocked by the guard")).toHaveCount(0);
  await expect(page.getByText("synthetic-t2d-001").first()).toBeVisible();
  await expect(page.getByText(/Blood sugar may still be above target/)).toBeVisible();
  await expect(page.getByText("Questions for the clinician")).toBeVisible();
  await expect(page.getByText("REPLAY - recorded synthetic example").nth(1)).toBeVisible();
  await expect(page.getByText("Research synthesis - non-diagnostic, requires clinician verification")).toBeVisible();
  await expect(page.getByText(/clinicalAuthority: false/)).toBeVisible();
  await expect(page.getByText(/diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Hear the summary" })).toBeVisible();
});
