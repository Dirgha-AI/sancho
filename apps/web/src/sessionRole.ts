/**
 * Session role source — STUB for the server session (Dual-Surface PR4).
 *
 * There is no auth/session context in the web app yet, so the role for a
 * mounted surface comes from this prop-driven stub. It is deliberately
 * fail-safe: the default stub role is `patient`, and `resolveSessionRole`
 * NEVER reads the URL — a `?role=` query parameter (or any other URL-carried
 * value) cannot escalate a session. Tests inject stub sources per role.
 *
 * PR5a note: the server endpoints (`POST /v1/audit/events`,
 * `GET /v1/regulator/trace`, `POST /v1/regulator/bundle`) now treat the
 * server-verified JWT claim as truth and re-check roles per call — that claim
 * is authoritative. This stub remains dev-only for mounting/demo until the web
 * session wiring lands; it must never read role from URL, localStorage, or any
 * client-writable source.
 */

export type SessionRole =
  | "patient"
  | "family"
  | "clinician"
  | "researcher"
  | "regulator"
  | "developer"
  | "admin";

export interface SessionRoleSource {
  readonly role: () => SessionRole;
  readonly sessionId: () => string;
}

/** Default stub: an ordinary patient session. Mounted surfaces deny by default. */
export const stubSessionRoleSource: SessionRoleSource = {
  role: () => "patient",
  sessionId: () => "stub-session",
};

/**
 * Resolve the effective role from the session source only. The optional
 * `search` argument exists to pin the contract in tests: it is accepted and
 * ignored — URL query parameters never carry role.
 */
export function resolveSessionRole(source: SessionRoleSource, _search?: string): SessionRole {
  void _search;
  return source.role();
}

export function resolveSessionId(source: SessionRoleSource): string {
  return source.sessionId();
}
