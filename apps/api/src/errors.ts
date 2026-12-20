/**
 * Typed errors and the one error envelope the gateway returns. Messages are fixed strings. Bodies never contain input
 * values: `fields` lists schema paths or parameter names only.
 */

export const ERROR_CODES = [
  "unauthenticated",
  "invalid_request",
  "not_found",
  "conflict",
  "consent_required",
  "guardrail_refused",
  "payload_too_large",
  "unsupported_language",
  "incomplete_approval",
  "approval_signature_invalid",
  "rate_limited",
  "timeout",
  "provider_error",
  "provider_unconfigured",
  "tenant_context_required",
  "tenant_access_denied",
  "origin_not_allowed",
  "step_up_required",
  "session_expired",
  "internal_error",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 502 | 503 | 504;

const STATUS: Readonly<Record<ErrorCode, ErrorStatus>> = {
  unauthenticated: 401,
  invalid_request: 400,
  not_found: 404,
  conflict: 409,
  consent_required: 403,
  guardrail_refused: 403,
  payload_too_large: 413,
  unsupported_language: 422,
  incomplete_approval: 422,
  approval_signature_invalid: 403,
  rate_limited: 429,
  timeout: 504,
  provider_error: 502,
  provider_unconfigured: 503,
  tenant_context_required: 403,
  tenant_access_denied: 403,
  origin_not_allowed: 403,
  step_up_required: 403,
  session_expired: 401,
  internal_error: 500,
};

const MESSAGES: Readonly<Record<ErrorCode, string>> = {
  unauthenticated: "A verified bearer token is required for this request.",
  invalid_request: "The request is not valid.",
  not_found: "The requested item was not found.",
  conflict: "The change conflicts with data that is already stored.",
  consent_required: "Cloud processing consent is required before this request.",
  // `fields` carries fixed guardrail reason codes only (design §1.4/E4 §2.1).
  guardrail_refused: "The guardrail refused this request.",
  payload_too_large: "The request body is too large.",
  unsupported_language: "This language is not supported for this step.",
  incomplete_approval: "The prescription is missing fields needed for approval.",
  approval_signature_invalid: "The clinician approval signature is missing or invalid.",
  rate_limited: "Too many requests. Try again in a minute.",
  timeout: "The provider did not answer in time.",
  provider_error: "The provider could not complete the request.",
  provider_unconfigured: "No speech or language provider is configured.",
  tenant_context_required: "A tenant context is required for this request.",
  tenant_access_denied: "The tenant context cannot access this resource.",
  origin_not_allowed: "The request origin is not allowed.",
  step_up_required: "Multi-factor step-up verification is required for this action.",
  session_expired: "Your session has expired. Sign in again.",
  internal_error: "The gateway could not complete the request.",
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly fields: readonly string[] | undefined;

  constructor(code: ErrorCode, fields?: readonly string[]) {
    super(code);
    this.name = "ApiError";
    this.code = code;
    this.fields = fields;
  }
}

export function statusFor(code: ErrorCode): ErrorStatus {
  return STATUS[code];
}

export interface ErrorBody {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly fields?: readonly string[];
  };
}

export function errorBody(code: ErrorCode, fields?: readonly string[]): ErrorBody {
  if (fields === undefined || fields.length === 0) {
    return { error: { code, message: MESSAGES[code] } };
  }
  return { error: { code, message: MESSAGES[code], fields: [...fields] } };
}

/** Schema paths only, from zod issues. Values are never returned. A failure with no path is reported as `body`. */
export function issuePaths(issues: readonly { readonly path: readonly PropertyKey[] }[]): string[] {
  const paths = issues.map((issue) => (issue.path.length === 0 ? "body" : issue.path.map(String).join(".")));
  return [...new Set(paths)];
}
