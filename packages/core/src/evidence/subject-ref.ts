import { createHmac } from "node:crypto";

/**
 * Pseudonymises a subject identifier: HMAC-SHA-256 under a secret salt, so a guessable
 * identifier cannot be recovered from an evidence pack without the salt.
 * Returns `subject:` followed by the lowercase hex digest (64 characters).
 */
export function subjectRefFor(secret: string, subject: string): string {
  if (secret.trim().length === 0) {
    throw new TypeError("pseudonymisation secret must not be blank");
  }
  if (subject.trim().length === 0) {
    throw new TypeError("subject must not be blank");
  }
  return `subject:${createHmac("sha256", secret).update(subject, "utf8").digest("hex")}`;
}
