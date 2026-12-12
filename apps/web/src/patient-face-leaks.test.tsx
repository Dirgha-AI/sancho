import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatConsult } from "./consult/ChatConsult";
import { ConsentScreen } from "./consent/ConsentScreen";
import { CATALOGS } from "./i18n/catalogs";
import { resolveString } from "./i18n/resolve";
import { ReceiptVerifier } from "./receipt/ReceiptVerifier";
import { TechnicalDetails } from "./settings/TechnicalDetails";

function catalogText(entry: LanguageEntry): (key: string) => string {
  return (key: string): string => {
    const resolved = resolveString(key, entry, bundledRegistry, CATALOGS, () => undefined);
    return resolved.text !== "" ? resolved.text : key;
  };
}

function expectAbsent(markup: string, banned: readonly string[]): void {
  for (const text of banned) {
    expect(markup, `patient render must not contain: ${text}`).not.toContain(text);
  }
}

const RECEIPT_BANNED = [
  "Bearer",
  "Ed25519",
  "payloadHash",
  "sk-",
  "SignedReceipt JSON",
  "UUID",
  "Tamper-Proof Hash",
  "7 Signed Fields",
  "Load a live receipt",
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("receipt page (F1): patients see a plain verdict only", () => {
  it("English default render has no token/JSON/crypto chrome", () => {
    const entry = lookupLanguage(bundledRegistry, "en");
    const markup = renderToStaticMarkup(<ReceiptVerifier text={catalogText(entry)} languageTag="en" />);
    expectAbsent(markup, RECEIPT_BANNED);
    expect(markup).toContain("Checking…");
    expect(markup).toContain("Clinician? Open verifier tools");
  });

  it("Hindi default render has no token/JSON/crypto chrome", () => {
    const entry = lookupLanguage(bundledRegistry, "hi");
    const markup = renderToStaticMarkup(<ReceiptVerifier text={catalogText(entry)} languageTag="hi" />);
    expectAbsent(markup, RECEIPT_BANNED);
    expect(markup).toContain("क्लिनिक स्टाफ़ के लिए? जाँच के उपकरण खोलें");
  });
});

describe("consult chat (F2): no patient API-key entry", () => {
  it("demo render never asks for a key", () => {
    const markup = renderToStaticMarkup(<ChatConsult languageTag="en" onClose={() => undefined} />);
    expectAbsent(markup, ["sk-", "Connect service", "Connect Live Service", "access key", "openrouter"]);
    expect(markup).not.toContain("Clinic chat is not configured");
  });

  it("live (non-demo) render says the chat is not configured instead of asking for a key", () => {
    vi.stubEnv("VITE_DEMO_MODE", "false");
    const markup = renderToStaticMarkup(<ChatConsult languageTag="en" onClose={() => undefined} />);
    expect(markup).toContain("Clinic chat is not configured");
    expectAbsent(markup, ["sk-", "Connect service", "Connect Live Service", "access key", "openrouter"]);
  });
});

describe("consent screen (F3): plain checked-text badge and kind labels", () => {
  it("English render uses plain permission wording", () => {
    const markup = renderToStaticMarkup(<ConsentScreen language="en" onDone={() => undefined} />);
    expect(markup).toContain("Permission 1 of 3: microphone");
    expectAbsent(markup, ["Machine draft", "cloud_processing"]);
  });

  it("Hindi render is Hindi, with plain permission wording", () => {
    const markup = renderToStaticMarkup(<ConsentScreen language="hi" onDone={() => undefined} />);
    expect(markup).toContain("अनुमति 1 / 3: माइक्रोफ़ोन");
    expectAbsent(markup, ["Machine draft", "cloud processing", "cloud_processing", "Before we begin"]);
  });

  it("source uses plain cloud wording and a plain still-being-checked badge", () => {
    const source = readFileSync(fileURLToPath(new URL("./consent/ConsentScreen.tsx", import.meta.url)), "utf8");
    expect(source).toContain("Sending to the clinic computer");
    expect(source).toContain("क्लिनिक के कंप्यूटर को भेजना");
    expect(source).toContain("This text is still being checked.");
    expect(source).toContain("यह पाठ अभी जाँचा जा रहा है।");
    expect(source).not.toContain("Machine draft");
    expect(source).not.toContain('replace("_", " ")');
  });
});

describe("question view (F4/F5): no level percent, plain fallback notice", () => {
  it("source has no percent readout and uses the plain fallback wording", () => {
    const source = readFileSync(fileURLToPath(new URL("./intake/QuestionView.tsx", import.meta.url)), "utf8");
    expect(source).not.toContain("Math.round(level * 100)");
    expect(source).toContain("I can hear you");
    expect(source).toContain("This question is shown in another language for now.");
    expect(source).not.toContain("Shown in reviewed fallback language");
  });

  it("catalogs carry the plain EN/HI notice and verdict words", () => {
    expect(CATALOGS.get("en")?.["notice.notReviewed"]?.text).toBe("This question is shown in another language for now.");
    expect(CATALOGS.get("hi")?.["notice.notReviewed"]?.text).toBe("यह सवाल अभी दूसरी भाषा में दिखाया गया है।");
    expect(CATALOGS.get("en")?.["receipt.verified"]?.text).toBe("Verified");
    expect(CATALOGS.get("en")?.["receipt.notVerified"]?.text).toBe("Not verified");
    expect(CATALOGS.get("hi")?.["receipt.offlineNote"]?.text).not.toContain("Ed25519");
    expect(CATALOGS.get("en")?.["receipt.offlineNote"]?.text).not.toContain("Ed25519");
  });
});

describe("technical details (F6): enums rendered as plain words", () => {
  const banned = [
    "not_installed",
    "Enable offline pack metadata",
    "exact alarms ready",
    "offline or unavailable",
    "Clinic gateway status",
    "MIT for the application",
  ] as const;

  it("English render maps every enum to plain words", () => {
    const markup = renderToStaticMarkup(<TechnicalDetails language="en" />);
    expectAbsent(markup, banned);
    expect(markup).toContain("Not downloaded yet");
    expect(markup).toContain("Download the offline language pack");
    expect(markup).toContain("Checking…");
  });

  it("Hindi render maps every enum to plain Hindi words", () => {
    const markup = renderToStaticMarkup(<TechnicalDetails language="hi" />);
    expectAbsent(markup, banned);
    expect(markup).toContain("अभी डाउनलोड नहीं हुआ");
    expect(markup).toContain("ऑफ़लाइन भाषा पैक डाउनलोड करें");
  });
});
