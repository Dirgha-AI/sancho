import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "../case/primitives.js";

/**
 * What a consent edge permits. `cloud` is the purpose that lets case data reach a provider,
 * `care` covers treatment, `family` covers a proxy, `research` covers secondary use and
 * `compute` covers processing on remote infrastructure.
 */
export const ConsentPurpose = z.enum(["care", "cloud", "family", "research", "compute"]);
export type ConsentPurpose = z.infer<typeof ConsentPurpose>;

/**
 * One versioned consent grant for one subject, case, provider, purpose and scope.
 *
 * This is the v2 edge. `ConsentRecord` in `case/schemas.ts` stays the small per-case flag;
 * this edge carries who granted what to whom, until when, under which notice version, and the
 * digest of the evidence behind it. The edge is a value: it is never mutated, and a withdrawal
 * is a new edge (see `withdraw` in gate.ts).
 *
 * `expires_at: null` means no expiry. `withdrawn_at: null` means the edge is still live.
 */
export const ConsentEdgeV2 = z
  .strictObject({
    consent_id: UuidV4,
    subject_id: NonEmpty,
    case_id: UuidV4,
    granted_by: NonEmpty,
    granted_to_provider: NonEmpty,
    purpose: ConsentPurpose,
    /** The capabilities granted, such as "asr" or "translate". A request must name one exactly. */
    scope: z.array(NonEmpty).min(1),
    granted_at: IsoInstant,
    expires_at: IsoInstant.nullable(),
    withdrawn_at: IsoInstant.nullable(),
    /** Version of the consent notice the subject saw. */
    notice_version: NonEmpty,
    /** Digest of the signed consent evidence. The evidence itself stays outside the edge. */
    evidence_digest: NonEmpty,
  })
  .superRefine((edge, context) => {
    if (edge.expires_at !== null && Date.parse(edge.expires_at) <= Date.parse(edge.granted_at)) {
      context.addIssue({ code: "custom", message: "expires_at must be after granted_at", path: ["expires_at"] });
    }
    if (edge.withdrawn_at !== null && Date.parse(edge.withdrawn_at) < Date.parse(edge.granted_at)) {
      context.addIssue({ code: "custom", message: "withdrawn_at must not be before granted_at", path: ["withdrawn_at"] });
    }
    if (new Set(edge.scope).size !== edge.scope.length) {
      context.addIssue({ code: "custom", message: "scope must not repeat", path: ["scope"] });
    }
  });
export type ConsentEdgeV2 = z.infer<typeof ConsentEdgeV2>;

/**
 * One question asked of an edge: may this provider do this, for this purpose, on this case,
 * with this scope, at this instant? The request is validated too, so a malformed instant or a
 * blank provider fails closed instead of comparing as strings.
 */
export const ConsentRequest = z.strictObject({
  purpose: ConsentPurpose,
  caseId: UuidV4,
  provider: NonEmpty,
  at: IsoInstant,
  scope: NonEmpty,
});
export type ConsentRequest = z.infer<typeof ConsentRequest>;
