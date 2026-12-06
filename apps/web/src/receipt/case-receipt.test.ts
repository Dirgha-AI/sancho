import { describe, expect, it, vi } from "vitest";
import { caseIdFromSearch, fetchCaseReceipt } from "./case-receipt";
import demoReceipt from "./demo-receipt.json";
import type { SignedReceipt } from "./verify";

const CASE_ID = "60000000-0000-4000-8000-000000000006";
const signed = demoReceipt as SignedReceipt;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("caseIdFromSearch", () => {
  it("reads the caseId parameter and ignores everything else", () => {
    expect(caseIdFromSearch(`?caseId=${CASE_ID}`)).toBe(CASE_ID);
    expect(caseIdFromSearch(`?other=1&caseId=${CASE_ID}&x=2`)).toBe(CASE_ID);
    expect(caseIdFromSearch("")).toBeUndefined();
    expect(caseIdFromSearch("?other=1")).toBeUndefined();
    expect(caseIdFromSearch("?caseId=")).toBeUndefined();
  });
});

describe("fetchCaseReceipt", () => {
  it("loads and validates the receipt for a case through the core apiPath route", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(signed));

    await expect(fetchCaseReceipt(fetchFn as unknown as typeof fetch, CASE_ID)).resolves.toEqual(signed);

    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(`/v1/cases/${CASE_ID}/receipt`);
    expect(new Headers(init?.headers).get("accept")).toBe("application/json");
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
  });

  it("sends a bearer Authorization header when an access token is supplied for live mode", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(signed));

    await expect(
      fetchCaseReceipt(fetchFn as unknown as typeof fetch, CASE_ID, {
        accessToken: "jwt-token-value",
        origin: "https://clinic.example.test",
      }),
    ).resolves.toEqual(signed);

    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(`https://clinic.example.test/v1/cases/${CASE_ID}/receipt`);
    const headers = new Headers(init?.headers);
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("authorization")).toBe("Bearer jwt-token-value");
  });

  it("names an unavailable receipt when the server has none to serve", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ error: { code: "not_found" } }, 404),
    );

    await expect(fetchCaseReceipt(fetchFn as unknown as typeof fetch, CASE_ID)).rejects.toThrowError(
      "receipt_unavailable",
    );
  });

  it("rejects a 200 body that is not a valid SignedReceipt", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ receipt: {}, signature: "ab", publicKey: "x" }),
    );

    await expect(fetchCaseReceipt(fetchFn as unknown as typeof fetch, CASE_ID)).rejects.toThrowError(
      "invalid_receipt",
    );
  });

  it("refuses a non-UUID case ID without calling fetch", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(signed));

    await expect(fetchCaseReceipt(fetchFn as unknown as typeof fetch, "not-a-uuid")).rejects.toThrowError(
      "invalid_case_id",
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
