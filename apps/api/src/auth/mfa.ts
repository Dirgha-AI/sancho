import { createHash, randomBytes } from "node:crypto";
import { ApiError } from "../errors.js";
import { generateTotpSecret, verifyTotp } from "./totp.js";

/**
 * Built-in TOTP MFA + short-lived step-up tokens for deployments that do not
 * delegate MFA to their identity provider. Enrollment and step-up state live
 * in process memory in this build (honest limit: not durable across restarts);
 * a production deployment can either persist this seam or rely on IdP MFA
 * (`amr` claim), which the step-up guard also accepts.
 */
export interface MfaEnrollment {
  readonly secret: string;
  readonly confirmed: boolean;
  readonly lastCounter: number;
}

export interface StepUpGrant {
  readonly subjectId: string;
  readonly organizationId: string;
  readonly expiresAtMs: number;
}

export interface MfaServiceOptions {
  readonly now?: () => number;
  readonly stepUpTtlMs?: number;
  readonly maxFailures?: number;
  readonly failureWindowMs?: number;
}

const DEFAULT_STEP_UP_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_FAILURE_WINDOW_MS = 5 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function keyFor(organizationId: string, subjectId: string): string {
  return `${organizationId}\u0000${subjectId}`;
}

export class MfaService {
  readonly #enrollments = new Map<string, MfaEnrollment>();
  readonly #stepUps = new Map<string, StepUpGrant>();
  readonly #failures = new Map<string, { count: number; resetAtMs: number }>();
  readonly #now: () => number;
  readonly #stepUpTtlMs: number;
  readonly #maxFailures: number;
  readonly #failureWindowMs: number;

  constructor(options: MfaServiceOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#stepUpTtlMs = options.stepUpTtlMs ?? DEFAULT_STEP_UP_TTL_MS;
    this.#maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
    this.#failureWindowMs = options.failureWindowMs ?? DEFAULT_FAILURE_WINDOW_MS;
  }

  #checkFailureBudget(key: string): void {
    const entry = this.#failures.get(key);
    if (entry === undefined) return;
    if (this.#now() >= entry.resetAtMs) {
      this.#failures.delete(key);
      return;
    }
    if (entry.count >= this.#maxFailures) throw new ApiError("rate_limited");
  }

  #recordFailure(key: string): void {
    const now = this.#now();
    const entry = this.#failures.get(key);
    if (entry === undefined || now >= entry.resetAtMs) {
      this.#failures.set(key, { count: 1, resetAtMs: now + this.#failureWindowMs });
      return;
    }
    entry.count += 1;
  }

  /** Starts enrollment for one subject. Returns the secret and otpauth URI once. */
  enroll(organizationId: string, subjectId: string): { readonly secret: string; readonly otpauthUri: string } {
    const key = keyFor(organizationId, subjectId);
    const existing = this.#enrollments.get(key);
    if (existing?.confirmed === true) throw new ApiError("conflict");
    const secret = generateTotpSecret();
    this.#enrollments.set(key, { secret, confirmed: false, lastCounter: -1 });
    const label = encodeURIComponent(`Sancho:${organizationId}:${subjectId}`);
    const issuer = encodeURIComponent("Sancho");
    return {
      secret,
      otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,
    };
  }

  /** Confirms a pending enrollment with one valid code. */
  confirm(organizationId: string, subjectId: string, code: string): void {
    const key = keyFor(organizationId, subjectId);
    const enrollment = this.#enrollments.get(key);
    if (enrollment === undefined) throw new ApiError("invalid_request", ["code"]);
    if (enrollment.confirmed) throw new ApiError("conflict");
    this.#checkFailureBudget(key);
    const result = verifyTotp(enrollment.secret, code, this.#now());
    if (!result.valid || result.counter === undefined || result.counter <= enrollment.lastCounter) {
      this.#recordFailure(key);
      throw new ApiError("invalid_request", ["code"]);
    }
    this.#enrollments.set(key, { ...enrollment, confirmed: true, lastCounter: result.counter });
  }

  isEnrolled(organizationId: string, subjectId: string): boolean {
    return this.#enrollments.get(keyFor(organizationId, subjectId))?.confirmed === true;
  }

  /** Verifies a fresh code for an enrolled subject and returns a short-lived step-up token. */
  stepUp(organizationId: string, subjectId: string, code: string): { readonly token: string; readonly expiresAtMs: number } {
    const key = keyFor(organizationId, subjectId);
    const enrollment = this.#enrollments.get(key);
    if (enrollment === undefined || !enrollment.confirmed) throw new ApiError("step_up_required");
    this.#checkFailureBudget(key);
    const result = verifyTotp(enrollment.secret, code, this.#now());
    if (!result.valid || result.counter === undefined || result.counter <= enrollment.lastCounter) {
      this.#recordFailure(key);
      throw new ApiError("step_up_required");
    }
    this.#enrollments.set(key, { ...enrollment, lastCounter: result.counter });
    const token = randomBytes(32).toString("base64url");
    const expiresAtMs = this.#now() + this.#stepUpTtlMs;
    this.#stepUps.set(hashToken(token), { subjectId, organizationId, expiresAtMs });
    return { token, expiresAtMs };
  }

  /** Checks a step-up token is live and bound to exactly this subject and organization. */
  verifyStepUp(token: string, organizationId: string, subjectId: string): boolean {
    if (token.trim().length === 0) return false;
    const hash = hashToken(token);
    const grant = this.#stepUps.get(hash);
    if (grant === undefined) return false;
    if (this.#now() >= grant.expiresAtMs) {
      this.#stepUps.delete(hash);
      return false;
    }
    return grant.organizationId === organizationId && grant.subjectId === subjectId;
  }

  /** Test/ops seam: revoke all live step-up grants. */
  clearStepUps(): void {
    this.#stepUps.clear();
  }
}
