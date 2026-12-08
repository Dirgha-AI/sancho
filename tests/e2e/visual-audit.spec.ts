import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { blockingViolations } from "../lib/a11y";

/**
 * Rendered visual + accessibility audit of the real product routes.
 *
 * Screenshots are artifacts for human visual review; axe, horizontal
 * overflow, and touch-target checks are objective gates. This complements
 * the component gallery in design.spec.ts by capturing the actual app.
 */
const ROUTES = [
  { path: "/start", name: "start" },
  { path: "/intake", name: "intake" },
  { path: "/emergency", name: "emergency" },
  { path: "/clinician", name: "clinician-queue" },
  { path: "/clinician/cases/10000000-0000-4000-8000-000000000001", name: "clinician-case" },
  { path: "/receipt", name: "receipt" },
] as const;

const VIEWPORTS = [
  { name: "mobile", width: 360, height: 640 },
  { name: "desktop", width: 1440, height: 900 },
] as const;

const THEMES = ["light", "dark"] as const;
const OUT = join(process.cwd(), "tests", "results", "visual-audit");
mkdirSync(OUT, { recursive: true });

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test.describe(`visual audit ${viewport.name} ${theme}`, () => {
      for (const route of ROUTES) {
        test(`${route.name} renders, passes axe, and does not overflow`, async ({ page }) => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
          await page.addInitScript((selectedTheme) => {
            localStorage.setItem("vc.theme", selectedTheme);
          }, theme);
          await page.goto(route.path, { waitUntil: "domcontentloaded" });
          await expect(page.locator("main")).toBeVisible();
          await page.evaluate(() => document.fonts.ready);

          const result = await new AxeBuilder({ page }).analyze();
          const blocking = blockingViolations(result.violations);
          expect(blocking, `axe blocking violations on ${route.path}`).toEqual([]);

          const layout = await page.evaluate(() => {
            const root = document.documentElement;
            const smallTargets = Array.from(
              document.querySelectorAll<HTMLElement>("main button, main a[href], main input"),
            )
              .filter((element) => {
                const style = getComputedStyle(element);
                return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
              })
              .map((element) => {
                const rect = element.getBoundingClientRect();
                return {
                  label: (element.textContent || element.getAttribute("aria-label") || element.tagName).trim().slice(0, 60),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                };
              })
              .filter((item) => item.width > 0 && item.height > 0 && (item.width < 56 || item.height < 56));
            return {
              horizontalOverflow: root.scrollWidth > root.clientWidth + 1,
              scrollWidth: root.scrollWidth,
              clientWidth: root.clientWidth,
              smallTargets,
            };
          });
          expect(layout.horizontalOverflow, `horizontal overflow on ${route.path}`).toBe(false);
          expect(layout.smallTargets, `sub-56px targets on ${route.path}`).toEqual([]);

          const file = `${route.name}-${viewport.name}-${theme}.png`;
          await page.screenshot({ path: join(OUT, file), fullPage: true });
          writeFileSync(
            join(OUT, `${route.name}-${viewport.name}-${theme}.json`),
            JSON.stringify(
              {
                route: route.path,
                viewport,
                theme,
                screenshot: file,
                axeBlocking: blocking,
                layout,
              },
              null,
              2,
            ),
          );
        });
      }
    });
  }
}
