/**
 * Submitting a clinician approval to the server gate (demo Scene 5).
 *
 * The server refuses an approval that is missing a valid clinician signature. This
 * client surfaces that refusal as a code, so the UI can show the gate refusing
 * rather than hiding the failure — the negative beat the demo is built around.
 */

export type ApprovalOutcome =
  | { readonly ok: true; readonly instruction: unknown }
  | { readonly ok: false; readonly code: string; readonly status: number };

export interface SubmitApprovalInput {
  readonly caseId: string;
  /** The prescription fields the server validates and stores. */
  readonly prescription: unknown;
  /** A signed receipt. Omit it to show the gate refusing a stripped approval. */
  readonly signature?: unknown;
  readonly fetchImpl?: typeof fetch;
}

export async function submitApproval(input: SubmitApprovalInput): Promise<ApprovalOutcome> {
  const doFetch = input.fetchImpl ?? fetch;
  try {
    const response = await doFetch(`/v1/cases/${input.caseId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prescription: input.prescription,
        ...(input.signature === undefined ? {} : { signature: input.signature }),
      }),
    });
    if (response.ok) {
      return { ok: true, instruction: await response.json() };
    }
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    return { ok: false, status: response.status, code: body?.error?.code ?? `http_${response.status}` };
  } catch {
    return { ok: false, status: 0, code: "network_error" };
  }
}
