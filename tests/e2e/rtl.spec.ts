import { expect, test } from "@playwright/test";
import { recordRequests } from "./helpers";
test("[R2.5] Arabic sets RTL metadata and request URLs contain no case content", async ({ page }) => {
  const requests = recordRequests(page); await page.goto("/intake"); await page.getByRole("button", { name: "العربية" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ar"); await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  expect(requests.some((url) => /Cough|Test%20Medicine|Test Medicine|Paracetamol/.test(url))).toBe(false);
});
