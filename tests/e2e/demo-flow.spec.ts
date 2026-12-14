import { expect, test, type Page } from "@playwright/test";
import { recordRequests } from "./helpers";
const CASE_PATH = "/clinician/cases/10000000-0000-4000-8000-000000000001";
/** Hindi starter chip 1 (ChatConsult.tsx:58-60), shown only on a fresh thread (:895). */
const HINDI_FEVER_CHIP = "कल रात से चक्कर और हल्का बुखार आ रहा है";
/** Demo Hindi fever reply substring (apps/api/src/providers/demo.ts:230-234). */
const HINDI_FEVER_REPLY = "यह बुखार या चक्कर कब से है";
/** Typed emergency turn: साँस matches the demo emergency regex (demo.ts:218). */
const EMERGENCY_TEXT = "मुझे साँस लेने में तकलीफ़ हो रही है";
/** Demo Hindi emergency reply substring (demo.ts:224). */
const EMERGENCY_REPLY_112 = "112 पर कॉल करें";
/**
 * /intake aliases ChatPage/ChatConsult (pages/chat.tsx, ui/screens.tsx):
 * no language picker or consent toggles — preseed vc.lang instead
 * (dashboard.spec.ts:21 pattern, guarded as in workflows-personas openChat).
 */
async function openChat(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem("vc.lang")) window.localStorage.setItem("vc.lang", "hi");
  });
  await page.goto("/intake");
}
interface ChatUploads { chat: number; consultation: number; consultationCaseId: string | null; }
/** Count SUCCESSFUL uploads only: the offline attempt never reaches the server (workflows-personas G-A). */
function recordChatUploads(page: Page): ChatUploads {
  const uploads: ChatUploads = { chat: 0, consultation: 0, consultationCaseId: null };
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() !== "POST" || !response.ok()) return;
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/v1/chat") uploads.chat += 1;
    const consultation = /^\/v1\/cases\/([^/]+)\/consultation$/.exec(pathname);
    if (consultation) { uploads.consultationCaseId = consultation[1] ?? null; uploads.consultation += 1; }
  });
  return uploads;
}
/** X21: threads persist sealed in IndexedDB (consult/thread-store.ts) — poll
 *  the chatThreads row's updatedAt as the reload barrier, and assert the
 *  thread text is nowhere in localStorage. The row's updatedAt is plaintext
 *  metadata only; thread content stays inside the sealed envelope. */
async function expectThreadSaved(page: Page, text: string): Promise<void> {
  const started = Date.now();
  let baseline: string | null = null;
  await expect.poll(
    async () => {
      const updatedAt = await page.evaluate(async () => {
        const readRowTime = (): Promise<string> => new Promise((resolve) => {
          const req = window.indexedDB.open("sancho");
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("chatThreads")) { resolve(""); return; }
            const get = db.transaction("chatThreads", "readonly").objectStore("chatThreads").get("list");
            get.onsuccess = () => resolve(get.result ? String(get.result.createdAt ?? "") : "");
            get.onerror = () => resolve("");
          };
          req.onerror = () => resolve("");
        });
        return readRowTime();
      });
      if (baseline === null) baseline = updatedAt;
      // A newer save than the baseline, or (save already landed before the
      // first poll) the row existing after a short grace window.
      return updatedAt !== "" && (updatedAt !== baseline || Date.now() - started > 2_000);
    },
    { timeout: 5_000 },
  ).toBe(true);
  const localStorageDump = await page.evaluate(() =>
    Object.keys(window.localStorage).map((k) => window.localStorage.getItem(k) ?? "").join("\n"));
  expect(localStorageDump).not.toContain(text);
  expect(await page.evaluate(() => window.localStorage.getItem("sancho.chat.threads.v1"))).toBeNull();
  expect(await page.evaluate(() => window.localStorage.getItem("sancho.chat.pending-send.v1"))).toBeNull();
}
// Chat legs need headroom on loaded hosts (cf. workflows-personas.spec.ts).
test.beforeEach(async ({ page: _page }, testInfo) => { testInfo.setTimeout(90_000); });
test("[R2.1] clinician inbox opens the emergency demo case in place (mirror approve)", async ({ page }) => {
  const requests = recordRequests(page); await page.goto("/clinician");
  // Clinbox PR4: /clinician is the inbox home; the emergency demo case opens
  // in place via its card (detail workspace remains at CASE_PATH, covered by
  // clinician.spec's direct-navigation tests).
  await expect(page.getByText("Clinician inbox")).toBeVisible();
  await expect(page.getByTestId("inbox-pill")).toContainText("Emergency 1");
  await page.locator('article[data-case-id="demo-emergency-1"]').getByRole("button", { name: "Asha demo" }).click();
  await expect(page.getByTestId("approve-action")).toContainText("Approve reminder tomorrow morning for Asha demo");
  expect(new URL(page.url()).pathname).toBe("/clinician");
  expect(requests.some((url) => /Cough|Test Medicine|Paracetamol|chest pain/i.test(url))).toBe(false);
});
test("[R2.4] approval requires the explicit confirmation action", async ({ page }) => {
  await page.goto(CASE_PATH); const approve = page.getByRole("button", { name: "Approve and create reminder" }); await expect(approve).toBeEnabled(); await approve.click();
  await expect(page.getByRole("button", { name: "Confirm approval" })).toBeVisible(); await page.getByRole("button", { name: "Cancel" }).click(); await expect(page.getByText("Approved. Reminder created", { exact: false })).toHaveCount(0);
});
test("[R2.2] emergency route exposes tel:112 without network access", async ({ page, context }) => {
  await page.goto("/emergency"); await context.setOffline(true); await expect(page.getByRole("link", { name: "Call 112" })).toHaveAttribute("href", "tel:112");
});
test("[R2.1] full Hindi chat: offline emergency capture delivers on reconnect, saves a clinician case, and survives reload", async ({ page, context }) => {
  const uploads = recordChatUploads(page);
  await openChat(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  // No picker/consent gate: a fresh chat offers starter chips immediately (ChatConsult.tsx:895-916).
  await expect(page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) })).toBeVisible();

  await context.setOffline(true);
  // Textarea aria-label, hi branch (ChatConsult.tsx:1033); Send aria-label "भेजें" (:1059).
  await page.getByLabel("अपनी परेशानी लिखें").fill(EMERGENCY_TEXT);
  await page.getByRole("button", { name: "भेजें" }).click();

  // Offline send: bubble stays, fetch fails -> Hindi network-error alert (:396-400); no reply fabricated.
  await expect(page.locator("main").getByText(EMERGENCY_TEXT, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText(/नेटवर्क त्रुटि/);
  await expect(page.locator("main")).not.toContainText(EMERGENCY_REPLY_112);
  expect(uploads.chat).toBe(0);
  expect(uploads.consultation).toBe(0);

  // Reconnect: the synthetic `online` event drives resendPending exactly once (:478-484, :408-469).
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => uploads.chat, { timeout: 10_000 }).toBe(1);
  // Emergency branch wins first in the demo provider (demo.ts:218-225). Assistant text may be
  // karaoke-split into spans while speaking (:663-680,:855) — assert on main, not getByText.
  await expect(page.locator("main")).toContainText(EMERGENCY_REPLY_112);
  // Auto-save after the reply (:384 -> persistConsultation :304-327); banner appears only on POST ok (:319-323).
  await expect(page.getByRole("status").filter({ hasText: /सहेजी गई/ })).toBeVisible();
  await expect.poll(() => uploads.consultation, { timeout: 10_000 }).toBe(1);
  expect(uploads.consultationCaseId).toBeTruthy();

  // Clinician-queue side (API): the consultation POST creates a needs_review case
  // (routes/cases.ts:667-686) with the formatted transcript (:650-656).
  const caseResponse = await page.request.get(`/v1/cases/${uploads.consultationCaseId}`);
  expect(caseResponse.ok()).toBe(true);
  const savedCase = (await caseResponse.json()) as { clinicianStatus?: string; transcriptOriginal?: string };
  expect(savedCase.clinicianStatus).toBe("needs_review");
  expect(savedCase.transcriptOriginal).toContain(EMERGENCY_TEXT);

  // Reload persistence: thread survives via localStorage; no fabricated mic error.
  await expectThreadSaved(page, EMERGENCY_TEXT);
  await page.reload();
  await expect(page.locator("main").getByText(EMERGENCY_TEXT, { exact: true })).toHaveCount(1);
  await expect(page.locator("main")).toContainText(EMERGENCY_REPLY_112);
  await expect(page.getByText(/Microphone is not available|आवाज़ उपलब्ध नहीं/)).toHaveCount(0);
});
test("[R2.3] offline capture uploads exactly once when connectivity returns", async ({ page, context }) => {
  const uploads = recordChatUploads(page);
  await openChat(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await expect(page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) })).toBeVisible();

  await context.setOffline(true);
  await page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) }).click();
  // Bubble stays local; the offline fetch fails with a Hindi network-error alert (:396-400).
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText(/नेटवर्क त्रुटि/);
  expect(uploads.chat).toBe(0);
  expect(uploads.consultation).toBe(0);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => uploads.chat, { timeout: 10_000 }).toBe(1);
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);
  await expect(page.getByRole("status").filter({ hasText: /सहेजी गई/ })).toBeVisible();
  await expect.poll(() => uploads.consultation, { timeout: 10_000 }).toBe(1);

  // Exactly once each: the old single POST /v1/cases is now POST /v1/chat followed by
  // POST /v1/cases/:id/consultation. The settle window catches a duplicate resend or
  // double persist (sendingRef / clearPendingSend guards).
  await page.waitForTimeout(2500);
  expect(uploads.chat).toBe(1);
  expect(uploads.consultation).toBe(1);
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);

  // Reload AFTER delivery: remount must not re-upload (pending marker already consumed).
  await page.reload();
  await page.waitForTimeout(1500);
  expect(uploads.chat).toBe(1);
  expect(uploads.consultation).toBe(1);
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);
});
test("[X7] airplane-mode reload keeps the pending bubble and delivers exactly once on reconnect", async ({ page, context }) => {
  const uploads = recordChatUploads(page);
  await openChat(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await expect(page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) })).toBeVisible();
  // Installed-PWA shape: wait for the service worker, then reload once while
  // online so the client is SW-controlled before the airplane-mode reload.
  await page.evaluate(async () => { await navigator.serviceWorker?.ready; });
  await page.reload();
  await expect(page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) })).toBeVisible();

  await context.setOffline(true);
  await page.getByLabel("अपनी परेशानी लिखें").fill(EMERGENCY_TEXT);
  await page.getByRole("button", { name: "भेजें" }).click();
  await expect(page.locator("main").getByText(EMERGENCY_TEXT, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText(/नेटवर्क त्रुटि/);
  await expectThreadSaved(page, EMERGENCY_TEXT);
  // X21: the pending marker is sealed inside the same IndexedDB payload
  // (expectThreadSaved polls that row and asserts both legacy localStorage
  // keys are gone) — never plaintext beside the threads.
  expect(uploads.chat).toBe(0);

  // Airplane-mode reload: app shell comes from the service worker; the
  // unanswered bubble and its Retry affordance survive the remount.
  await page.reload();
  await expect(page.locator("main").getByText(EMERGENCY_TEXT, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "फिर प्रयास करें" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(EMERGENCY_REPLY_112);
  expect(uploads.chat).toBe(0);
  expect(uploads.consultation).toBe(0);

  // Reconnect: exactly one chat POST and one consultation save, one bubble.
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => uploads.chat, { timeout: 10_000 }).toBe(1);
  await expect(page.locator("main")).toContainText(EMERGENCY_REPLY_112);
  await expect.poll(() => uploads.consultation, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(2000);
  expect(uploads.chat).toBe(1);
  expect(uploads.consultation).toBe(1);
  await expect(page.locator("main").getByText(EMERGENCY_TEXT, { exact: true })).toHaveCount(1);

  // Remount after delivery: marker consumed, nothing re-uploads.
  await page.reload();
  await page.waitForTimeout(1500);
  expect(uploads.chat).toBe(1);
  expect(uploads.consultation).toBe(1);
  await expect(page.locator("main").getByText(EMERGENCY_TEXT, { exact: true })).toHaveCount(1);
});
