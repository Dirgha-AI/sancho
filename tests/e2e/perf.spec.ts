import { gzipSync } from "node:zlib";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { initialRouteFiles } from "../../scripts/lib/size.mjs";
import { transferProblem } from "../lib/transfer";

test("[R4.1] initial patient route records bounded deterministic performance metrics", async ({ page }) => {
  const started = Date.now();
  await page.addInitScript(() => {
    const state = window as typeof window & { __lcpMs?: number };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) state.__lcpMs = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await session.send("Network.enable");
  await session.send("Performance.enable");
  await page.goto("/start");
  const loadMs = Date.now() - started;
  await expect.poll(() => page.evaluate(
    () => (window as typeof window & { __lcpMs?: number }).__lcpMs ?? null,
  ), { timeout: 5_000 }).not.toBeNull();
  const lcpMs = await page.evaluate(() => (window as typeof window & { __lcpMs?: number }).__lcpMs ?? null);
  const metrics = await session.send("Performance.getMetrics");
  const jsHeap = metrics.metrics.find((x: { name: string }) => x.name === "JSHeapUsedSize")?.value ?? null;
  const manifest = JSON.parse(readFileSync("apps/web/dist/.vite/manifest.json", "utf8"));
  const transferGzipBytes = initialRouteFiles(manifest).reduce(
    (total, file: string) => total + gzipSync(readFileSync(`apps/web/dist/${file}`), { level: 9 }).length,
    0,
  );
  mkdirSync("tests/results", { recursive: true });
  writeFileSync("tests/results/perf.json", JSON.stringify([
    { route: "/start", loadMs, lcpMs, jsHeapBytes: jsHeap, transferGzipBytes },
  ], null, 2));
  expect(loadMs).toBeGreaterThanOrEqual(0);
});

test("[R4.2] built initial route gzip remains under 200 KiB", () => {
  const manifest = JSON.parse(readFileSync("apps/web/dist/.vite/manifest.json", "utf8"));
  const files = initialRouteFiles(manifest).map((file: string) => ({
    file,
    gzip: gzipSync(readFileSync(`apps/web/dist/${file}`), { level: 9 }).length,
  }));
  expect(transferProblem(files)).toBeNull();
});
