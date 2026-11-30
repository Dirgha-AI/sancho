import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
// The same route logic that the size gate uses, so the test and the gate agree on the initial route.
import { initialRouteFiles, type ViteManifestEntry } from "../../scripts/lib/size.mjs";

const LANGUAGES = ["en", "hi", "ta", "ar"] as const;
const THEMES = ["light", "dark"] as const;
const TEXT_SIZES = ["default", "large"] as const;

/** Slow 3G, approximately: 400 kbit/s each way and 400 ms latency. CDP takes bytes per second. */
const SLOW_3G = { offline: false, latency: 400, downloadThroughput: 51_200, uploadThroughput: 51_200 };
const CPU_SLOWDOWN = 4;

function galleryUrl(lang: string, theme: string, text: string, stretch: boolean): string {
  return `/design/?lang=${lang}&theme=${theme}&text=${text}&stretch=${stretch ? "1" : "0"}`;
}

async function openGallery(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.getByTestId("motion-probe")).toBeAttached();
}

async function throttle(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditions", SLOW_3G);
}

test.describe("gallery accessibility (axe)", () => {
  for (const lang of LANGUAGES) {
    for (const theme of THEMES) {
      for (const text of TEXT_SIZES) {
        test(`no serious or critical violations: ${lang} ${theme} ${text}`, async ({ page }) => {
          await openGallery(page, galleryUrl(lang, theme, text, false));
          const results = await new AxeBuilder({ page }).analyze();
          const blocking = results.violations
            .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
            .map((violation) => violation.id);
          expect(blocking).toEqual([]);
        });
      }
    }
  }
});

test.describe("small screen with stretched strings", () => {
  test.use({ viewport: { width: 360, height: 640 } });

  for (const lang of LANGUAGES) {
    test(`no clipping and no horizontal scroll: ${lang}`, async ({ page }) => {
      await throttle(page);
      await openGallery(page, galleryUrl(lang, "light", "default", true));

      const problems = await page.evaluate(() => {
        const root = document.documentElement;
        const width = window.innerWidth;
        // Visually hidden text (sr-only, 1 px wide) is not on screen, so it cannot clip anything the user sees.
        const visible = (element: HTMLElement) => element.getClientRects().length > 0 && element.getBoundingClientRect().width > 1;
        const clipped: string[] = [];
        for (const element of document.querySelectorAll<HTMLElement>("main [lang] *")) {
          if (element.textContent?.trim() === "" || element.children.length > 0 || !visible(element)) continue;
          if (element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX !== "visible") {
            clipped.push(`${element.tagName}:${element.textContent?.trim().slice(0, 24)}`);
          }
        }
        const wide: string[] = [];
        for (const element of document.querySelectorAll<HTMLElement>("body *")) {
          if (!visible(element)) continue;
          if (element.getBoundingClientRect().right > width + 1) {
            wide.push(`${element.tagName}.${element.className}:${element.textContent?.trim().slice(0, 24)}`);
          }
        }
        return { horizontalScroll: root.scrollWidth > root.clientWidth, clipped, wide };
      });

      expect(problems).toEqual({ horizontalScroll: false, clipped: [], wide: [] });
    });
  }
});

test.describe("touch targets and focus", () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test("every control is at least 56 by 56 px", async ({ page }) => {
    await openGallery(page, galleryUrl("en", "light", "default", false));
    const small = await page.$$eval("main button, main a[href]", (elements) =>
      elements
        .map((element) => ({ rect: element.getBoundingClientRect(), label: element.textContent?.trim() ?? "" }))
        .filter(({ rect }) => rect.width > 0 && rect.height > 0 && (rect.width < 56 || rect.height < 56))
        .map(({ label }) => label),
    );
    expect(small).toEqual([]);
  });

  test("every control shows a focus ring when focused from the keyboard", async ({ page }) => {
    await openGallery(page, galleryUrl("en", "light", "default", false));
    const controls = page.locator("main button:visible, main a[href]:visible");
    const count = await controls.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const control = controls.nth(index);
      await control.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const shadow = await control.evaluate((element) => getComputedStyle(element).boxShadow);
      expect(shadow, `control ${index} has no focus ring`).not.toBe("none");
    }
  });
});

test.describe("motion", () => {
  test("reduced motion sets the base transition duration to 0 s", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await openGallery(page, galleryUrl("en", "light", "default", false));
    const duration = await page.getByTestId("motion-probe").evaluate((element) => getComputedStyle(element).transitionDuration);
    expect(duration).toBe("0s");
    await context.close();
  });

  test("normal motion keeps the 200 ms base transition", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "no-preference" });
    const page = await context.newPage();
    await openGallery(page, galleryUrl("en", "light", "default", false));
    const duration = await page.getByTestId("motion-probe").evaluate((element) => getComputedStyle(element).transitionDuration);
    expect(duration).toBe("0.2s");
    await context.close();
  });
});

test.describe("bundle", () => {
  test("the gallery chunk is not in the initial patient route", () => {
    const manifestUrl = new URL("../../apps/web/dist/.vite/manifest.json", import.meta.url);
    const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as Record<string, ViteManifestEntry>;
    const gallery = manifest["src/routes/design/DesignGallery.tsx"];
    expect(gallery, "gallery is built in this e2e build").toBeDefined();
    expect(initialRouteFiles(manifest)).not.toContain(gallery?.file);
  });
});
