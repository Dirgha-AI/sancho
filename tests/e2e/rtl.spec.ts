import { expect, test } from "@playwright/test";
import { recordRequests } from "./helpers";

test("[R2.5] Arabic sets RTL metadata and request URLs contain no case content", async ({ page }) => {
  const requests = recordRequests(page);
  // No "العربية" button exists on /intake anymore: the route aliases ChatConsult
  // (ui/screens.tsx). Arabic is a returning user's stored preference, preseeded
  // exactly as in dashboard.spec.ts — plain string, no JSON quoting.
  await page.addInitScript(() => {
    window.localStorage.setItem("vc.lang", "ar");
  });
  await page.goto("/intake");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  // ChatConsult only branches on hi/hi-Latn (+ ta synth), so "ar" renders
  // English strings under RTL metadata — assert those fallbacks.
  await expect(page.getByRole("heading", { name: "New health chat" })).toBeVisible();
  await expect(page.getByText("Hello. I'm Sancho.")).toBeVisible();
  await expect(page.getByLabel("Type what is bothering you")).toBeVisible();
  await expect(page.getByRole("button", { name: "Feeling dizzy with mild fever since last night" })).toBeVisible();
  expect(requests.some((url) => /Cough|Test%20Medicine|Test Medicine|Paracetamol/.test(url))).toBe(false);
});

test("[R2.5] Arabic chosen in Settings persists vc.lang and sets RTL on /intake", async ({ page }) => {
  await page.goto("/settings");
  // Sole <select> on the page (SettingsScreen); option value is the bcp47 tag.
  await page.locator("select").first().selectOption("ar");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("vc.lang"))).toBe("ar");
  await page.goto("/intake");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByLabel("Type what is bothering you")).toBeVisible();
});
