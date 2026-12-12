import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "../case/primitives.js";

/**
 * Family vault + share-grant records (Family/Share PR-1, types only).
 *
 * A family vault *groups* people; it never merges their data. Every member
 * is a separate subject with their own consent state — vault membership
 * alone confers no access to anyone else's records (access comes only from
 * a ShareGrant, design §2/§3). Share scopes are an allowlist: caregiver
 * (summaries + reminders view), friend (released explainer/timeline view),
 * consultant (evidence view, expiring).
 */

const boundedName = z.string().trim().min(1).max(120);

/** Relationship of a vault member to the vault owner (plain-words labels). */
export const FamilyRelation = z.enum([
  "spouse",
  "parent",
  "child",
  "sibling",
  "friend-as-family",
  "other",
]);
export type FamilyRelation = z.infer<typeof FamilyRelation>;

/** `YYYY-MM-DD` calendar date (date of birth), validated as a real date in refine below. */
export const DateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine((value) => {
    const [y = 0, m = 0, d = 0] = value.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, "must be a real calendar date");
export type DateOnly = z.infer<typeof DateOnly>;

/**
 * One vault member: a distinct subject (own consent), never merged into the
 * owner's or another member's record. `dateOfBirth` is optional and used
 * only for the minor→adult transition derivation (see `./access`).
 */
export const FamilyMember = z.strictObject({
  id: UuidV4,
  /** The member's own subject identity — distinct from the vault owner and every other member. */
  subjectId: NonEmpty,
  relation: FamilyRelation,
  displayName: boundedName,
  dateOfBirth: DateOnly.optional(),
});
export type FamilyMember = z.infer<typeof FamilyMember>;

/**
 * A family vault: roster only. Membership grants no access by itself;
 * member summaries are visible to the owner only under that member's own
 * summary-sharing consent (enforced via ShareGrants, PR-2+).
 */
export const FamilyVault = z
  .strictObject({
    id: UuidV4,
    /** The patient subject whose device/tenant this vault sits under. */
    ownerSubjectId: NonEmpty,
    members: z.array(FamilyMember),
  })
  .superRefine((vault, ctx) => {
    const memberIds = new Set<string>();
    const subjectIds = new Set<string>();
    for (const member of vault.members) {
      if (memberIds.has(member.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate member id ${member.id}`, path: ["members"] });
      }
      memberIds.add(member.id);
      if (subjectIds.has(member.subjectId)) {
        ctx.addIssue({ code: "custom", message: `duplicate member subject ${member.subjectId}`, path: ["members"] });
      }
      subjectIds.add(member.subjectId);
      if (member.subjectId === vault.ownerSubjectId) {
        ctx.addIssue({
          code: "custom",
          message: "member subject must differ from the vault owner subject",
          path: ["members", member.id, "subjectId"],
        });
      }
    }
  });
export type FamilyVault = z.infer<typeof FamilyVault>;

/** Share scopes (allowlist). Anything outside these three is refused. */
export const ShareScope = z.enum(["caregiver", "friend", "consultant"]);
export type ShareScope = z.infer<typeof ShareScope>;

/**
 * A per-person, per-scope share grant. `subjectId` is the patient whose
 * material is shared; `granteeId` is the person who may view within scope.
 * A grant to oneself is meaningless and refused. Expiry/revocation are
 * timestamps; the *derived* status lives in `./access.grantStatus`.
 */
export const ShareGrant = z
  .strictObject({
    id: UuidV4,
    subjectId: NonEmpty,
    granteeId: NonEmpty,
    scope: ShareScope,
    createdAtISO: IsoInstant,
    expiresAtISO: IsoInstant.optional(),
    revokedAtISO: IsoInstant.optional(),
  })
  .superRefine((grant, ctx) => {
    if (grant.granteeId === grant.subjectId) {
      ctx.addIssue({ code: "custom", message: "grantee must differ from subject (no self-grants)", path: ["granteeId"] });
    }
    if (grant.expiresAtISO !== undefined && Date.parse(grant.expiresAtISO) <= Date.parse(grant.createdAtISO)) {
      ctx.addIssue({ code: "custom", message: "expiresAtISO must be after createdAtISO", path: ["expiresAtISO"] });
    }
    if (grant.revokedAtISO !== undefined && Date.parse(grant.revokedAtISO) < Date.parse(grant.createdAtISO)) {
      ctx.addIssue({ code: "custom", message: "revokedAtISO must not precede createdAtISO", path: ["revokedAtISO"] });
    }
  });
export type ShareGrant = z.infer<typeof ShareGrant>;

/**
 * Contribute opt-ins (design §1): three *separate* toggles, each its own
 * consent. Default is OFF for every tier; toggling one never affects the
 * others (structural invariant, tested in `./access`).
 */
export const ContributeOptIns = z.strictObject({
  careResearch: z.boolean(),
  screeningTest: z.boolean(),
  familyCascadeInvite: z.boolean(),
});
export type ContributeOptIns = z.infer<typeof ContributeOptIns>;
export type ContributeTier = keyof ContributeOptIns;

/** One patient-visible "who viewed" row. Appended before content is served (PR-2). */
export const WhoViewedEntry = z.strictObject({
  viewerId: NonEmpty,
  scope: ShareScope,
  atISO: IsoInstant,
});
export type WhoViewedEntry = z.infer<typeof WhoViewedEntry>;

/** Append-only who-viewed log (built by `appendWhoViewedEntry` in `./access`). */
export const WhoViewedLog = z.array(WhoViewedEntry);
export type WhoViewedLog = z.infer<typeof WhoViewedLog>;
