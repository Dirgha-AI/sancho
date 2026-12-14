import { expect, test, type Page } from "@playwright/test";

/**
 * A3 top demo-risk gaps (G-A, G-B, G-D, G-E), rewritten for the chat front
 * door: /intake now aliases ChatConsult (ui/screens.tsx) — there is no
 * language picker, no consent toggles and no 7-question guided flow on
 * that route; ChatConsult only branches hi vs en (ChatConsult.tsx:83).
 * Language is preseeded via vc.lang, the dashboard.spec.ts pattern.
 *
 * Deleted in this rewrite (no such surface exists to assert against):
 * - G-B/G-C Tamil legs: no Tamil chat copy exists (ta falls back to English
 *   UI; demo provider has no Tamil branch).
 * - G-G: chat never writes the local case store that /cases, Settings
 *   counts and export read; seeding via UI is impossible while the guided
 *   intake is unrouted. Revisit if chat writes the local store.
 */
async function openChat(page: Page, lang: "hi" | "en"): Promise<void> {
  await page.addInitScript((tag: string) => {
    if (!window.localStorage.getItem("vc.lang")) window.localStorage.setItem("vc.lang", tag);
  }, lang);
  await page.goto("/intake");
}

/** Hindi starter chip 1 (consult/ChatConsult.tsx:58), shown only while the
 *  fresh thread holds just the welcome message (ChatConsult.tsx:895). */
const HINDI_FEVER_CHIP = "कल रात से चक्कर और हल्का बुखार आ रहा है";
/** Demo Hindi fever reply substring (apps/api/src/providers/demo.ts:234). */
const HINDI_FEVER_REPLY = "यह बुखार या चक्कर कब से है";

async function sendTyped(page: Page, label: string, text: string): Promise<void> {
  // Textarea aria-label: hi "अपनी परेशानी लिखें" / en "Type what is bothering you"
  // (ChatConsult.tsx:1033). Enter sends (ChatConsult.tsx:494-498).
  await page.getByLabel(label).fill(text);
  await page.keyboard.press("Enter");
}

async function expectThreadsSaved(page: Page): Promise<void> {
  // X21: threads persist sealed in IndexedDB (consult/thread-store.ts) —
  // poll the chatThreads row's updatedAt as the reload barrier (plaintext
  // metadata only), and assert no thread text remains in localStorage.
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
      return updatedAt !== "" && (updatedAt !== baseline || Date.now() - started > 2_000);
    },
    { timeout: 5_000 },
  ).toBe(true);
  expect(await page.evaluate(() => window.localStorage.getItem("sancho.chat.threads.v1"))).toBeNull();
}

async function expectNoCatalogKeys(page: Page): Promise<void> {
  const text = await page.locator("body").innerText();
  expect(text).not.toMatch(/\b(?:choice|emergency|intake|notice|research|banner)\.[A-Za-z]/);
}

test.beforeEach(async ({ page: _page }, testInfo) => {
  testInfo.setTimeout(90_000);
});

test("[workflows-personas] G-A offline chat send: Hindi chip sent offline, exactly one /v1/chat on reconnect, thread survives reload", async ({ page, context }) => {
  // Exactly-once = exactly one *successful* POST /v1/chat delivered. The
  // offline attempt never reaches the server; the pending bubble is resent
  // once via resendPending (ChatConsult.tsx:408-469, online listener :478-484)
  // guarded by sendingRef (:332,:410) and pendingResendConversation
  // (consult/threads.ts:168-184).
  let chatPosts = 0;
  let consultationPosts = 0;
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() !== "POST" || !response.ok()) return;
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/v1/chat") chatPosts += 1;
    if (/^\/v1\/cases\/[^/]+\/consultation$/.test(pathname)) consultationPosts += 1;
  });

  await openChat(page, "hi");
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await expect(page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) })).toBeVisible();

  await context.setOffline(true);
  await page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) }).click();

  // Bubble stays, fetch fails -> Hindi network-error alert (ChatConsult.tsx:396-400);
  // no assistant reply is fabricated offline.
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText(/नेटवर्क त्रुटि/);
  await expect(page.locator("main")).not.toContainText(HINDI_FEVER_REPLY);
  expect(chatPosts).toBe(0);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => chatPosts, { timeout: 10_000 }).toBe(1);
  // Assistant bubbles may be karaoke-split into spans while speaking
  // (ChatConsult.tsx:663-680,855) — assert on main's text, not getByText.
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);
  await expect(page.getByRole("status").filter({ hasText: /सहेजी गई/ })).toBeVisible(); // ChatConsult.tsx:934-938

  await page.waitForTimeout(1500);
  expect(chatPosts).toBe(1);
  expect(consultationPosts).toBe(1);
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);

  await expectThreadsSaved(page);
  await page.reload();
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);
});

test("[workflows-personas] G-B red-flag phrase in Hindi: साँस… -> demo 112 reply text (no tel link, online only)", async ({ page }) => {
  await openChat(page, "hi");
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");

  // Baseline: fever/dizziness gets the follow-up reply, NOT the 112 reply
  // (demo.ts:230-234 vs emergency branch :218-225).
  await page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) }).click();
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);
  await expect(page.locator("main")).not.toContainText("112 पर कॉल करें");

  // साँस matches the demo emergency regex (demo.ts:218); hi preseed selects
  // the Hindi emergency reply (demo.ts:213-216,224).
  await sendTyped(page, "अपनी परेशानी लिखें", "मुझे साँस लेने में तकलीफ़ हो रही है");
  await expect(page.locator("main")).toContainText("यह गंभीर लक्षण हो सकता है। कृपया तुरंत 112 पर कॉल करें");
  await expectNoCatalogKeys(page);
});

test("[workflows-personas] G-D consent decline: research guard refuses brief; typed chat turn works with no mic calls", async ({ page }) => {
  // Leg 1 (cloud/research declined): the research guard must refuse.
  await page.goto("/research");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByTestId("research-guard-decision")).toHaveText("refuse");
  await expect(page.getByText("Research brief blocked by the guard")).toBeVisible();
  await expect(page.getByText("synthetic-t2d-001")).toHaveCount(0);

  // Leg 2 (was: mic declined -> buttons-only intake + banner). Chat has no
  // banner and no consent toggles; the honest equivalent is typed-only:
  // spy on getUserMedia, send by keyboard, assert it is never called.
  await page.addInitScript(() => {
    const w = window as unknown as { __micCalls?: number; __origGUM?: unknown };
    w.__micCalls = 0;
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        w.__origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (...args: unknown[]) => {
          w.__micCalls = (w.__micCalls ?? 0) + 1;
          return (w.__origGUM as (...a: unknown[]) => Promise<unknown>)(...args) as never;
        };
      } catch {
        w.__micCalls = -1;
      }
    }
  });
  await openChat(page, "hi");
  await expect(page.getByLabel("अपनी परेशानी लिखें")).toBeVisible();

  await sendTyped(page, "अपनी परेशानी लिखें", HINDI_FEVER_CHIP);
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);

  // Mic pill never engaged (aria-pressed=false, ChatConsult.tsx:1049-1050)
  // and no listening state surfaced (dock status, ChatConsult.tsx:625-628).
  await expect(page.getByRole("button", { name: "बोलकर लिखें" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText(/सुन रहे हैं/)).toHaveCount(0);
  const micCalls = await page.evaluate(() => (window as unknown as { __micCalls?: number }).__micCalls ?? 0);
  expect(micCalls).toBe(0);
});

test("[workflows-personas] G-E mid-flow language switch: Hindi chat -> Settings English -> thread preserved, English chrome, no catalog keys", async ({ page }) => {
  await openChat(page, "hi");
  await expect(page.locator("html")).toHaveAttribute("lang", "hi");
  await page.getByRole("button", { name: new RegExp(HINDI_FEVER_CHIP) }).click();
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);
  await expectThreadsSaved(page);

  // Settings language select writes vc.lang + LANGUAGE_CHANGE_EVENT
  // (SettingsScreen.tsx:196-206); useStrings consumers follow
  // (i18n/useStrings.ts:26-33). The guarded preseed in openChat does not
  // overwrite "en" on re-navigation.
  await page.goto("/settings");
  await page.locator("select").first().selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await page.goto("/intake");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  // English chrome on the remounted chat (ChatConsult.tsx:1033 en branch)…
  await expect(page.getByLabel("Type what is bothering you")).toBeVisible();
  // …with the Hindi exchange preserved verbatim.
  await expect(page.locator("main").getByText(HINDI_FEVER_CHIP, { exact: true })).toHaveCount(1);
  await expect(page.locator("main")).toContainText(HINDI_FEVER_REPLY);
  await expectNoCatalogKeys(page);

  // Conversation continues in the switched language: English loose-motion
  // turn hits the English demo branch (demo.ts:265-270).
  await sendTyped(page, "Type what is bothering you", "Two loose motions since morning");
  await expect(page.locator("main")).toContainText("ORS or clean water");
});
