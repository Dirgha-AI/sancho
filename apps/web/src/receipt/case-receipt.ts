/**
 * Loads the receipt a case's latest approval issued, for the `/receipt` page.
 *
 * The path is built with core's `apiPath`, so only a UUID v4 case ID can reach
 * the URL. Failures are named with fixed codes only: no server body and no
 * supplied value is ever shown.
 */

import { apiPath } from "@sancho/core";
import { parseSignedReceipt, type SignedReceipt } from "./verify";

/** The first `caseId` query parameter in a search string, or undefined when it is absent or empty. */
export function caseIdFromSearch(search: string): string | undefined {
  const value = new URLSearchParams(search).get("caseId");
  return value === null || value === "" ? undefined : value;
}

export interface FetchCaseReceiptOptions {
  readonly accessToken?: string;
  readonly origin?: string;
}

export async function fetchCaseReceipt(
  fetchFn: typeof fetch,
  caseId: string,
  options: FetchCaseReceiptOptions = {},
): Promise<SignedReceipt> {
  let path: string;
  try {
    path = apiPath("/v1/cases/:id/receipt", { id: caseId });
  } catch {
    throw new Error("invalid_case_id");
  }
  const headers: Record<string, string> = { accept: "application/json" };
  const token = options.accessToken?.trim();
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetchFn(`${options.origin ?? ""}${path}`, { headers });
  if (!response.ok) {
    throw new Error("receipt_unavailable");
  }
  const receipt = parseSignedReceipt(await response.json().catch(() => undefined));
  if (receipt === undefined) {
    throw new Error("invalid_receipt");
  }
  return receipt;
}
