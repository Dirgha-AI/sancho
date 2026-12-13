import type { Page } from "@playwright/test";

/**
 * Records every request URL (all methods, incl. static assets) into an
 * array. URLs only — case content must never appear in a request URL; specs
 * assert that negatively (see demo-flow/rtl request-URL checks).
 * (The old grantConsent/seedCase helpers targeted the retired guided
 * intake UI and had no callers; removed in the v0.2.0 consolidation.)
 */
export function recordRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  return urls;
}
