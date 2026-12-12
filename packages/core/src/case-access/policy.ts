import { authorizeTenantAction, hasDemoCapability, type TenantAction, type TenantContext, type TenantRole } from "../tenant.js";
import { assertBreakGlass } from "./break-glass.js";
import type { CaseAccessDecision, CaseAccessOptions, CaseAccessReason, CaseAccessRecord } from "./types.js";

const READ_ACTIONS: ReadonlySet<TenantAction> = new Set(["case_read", "audit_access", "support_access"]);

/** Actions that change clinical content. An administrator role alone does not grant them. */
const CLINICAL_WRITE_ACTIONS: ReadonlySet<TenantAction> = new Set([
  "case_write",
  "clinician_approval",
  "reminder_creation",
]);

/** Break glass is an emergency escalation for staff roles, never a patient-side shortcut. */
const BREAK_GLASS_ROLES: ReadonlySet<TenantRole> = new Set(["clinician", "org_admin", "support_readonly"]);

function decision(
  action: TenantAction,
  allowed: boolean,
  reason: CaseAccessReason,
  breakGlass = false,
): CaseAccessDecision {
  return { allowed, action, reason, breakGlass };
}

/**
 * Case-level access decision for one authenticated tenant context, one case and one action.
 *
 * The organization is the outer boundary and is checked first: no role and no break-glass claim
 * crosses it. Inside the organization the rule is binding, not role alone:
 *
 * - a patient or caregiver may act only on the case whose subject is the context subject;
 * - a clinician may act only on the case assigned to them;
 * - support_readonly may read any case but never write;
 * - org_admin may read and administer any case, but clinical write still needs assignment;
 * - a validated break-glass claim grants a temporary `case_read` only (never `audit_access`
 *   or `support_access`), and only when the tenant action itself is allowed.
 *
 * A case with no recorded subject fails closed for every normal grant: a missing subject is
 * never replaced by the caller, and a missing assignee never makes the caller the assignee.
 * The only exception is the audited break-glass `case_read` above.
 *
 * The result is data with a stable reason. Nothing here authenticates the context, reads a
 * database or writes an audit event; those are the caller's responsibilities.
 */
export function canAccessCase(
  context: TenantContext,
  caseRecord: CaseAccessRecord,
  action: TenantAction,
  options: CaseAccessOptions = {},
): CaseAccessDecision {
  if (context.organizationId !== caseRecord.organizationId) {
    return decision(action, false, "cross_tenant");
  }

  const hasSubject = caseRecord.subjectId !== undefined;
  const bound = hasSubject && caseRecord.subjectId === context.subjectId;
  // The local synthetic demo is a closed world: it is always bound to its own case. Fixed
  // server-side demo capabilities may grant an action; otherwise the normal role rules below
  // apply, but never beyond that binding. A demo context can therefore neither reach another
  // case nor approve a prescription without the explicit demo-clinician capability or role.
  if (context.demo) {
    if (!bound) {
      return decision(action, false, "case_not_bound");
    }
    if (hasDemoCapability(context, action)) {
      return decision(action, true, "allowed");
    }
  }

  const roles = new Set<TenantRole>(context.roles);
  const isRead = READ_ACTIONS.has(action);
  const clinicalWrite = CLINICAL_WRITE_ACTIONS.has(action);
  const assigned =
    caseRecord.assignedClinicianId !== undefined && caseRecord.assignedClinicianId === context.subjectId;
  const supportAccess = action === "support_access";
  const tenant = authorizeTenantAction(context, action, caseRecord.organizationId);

  // Normal grants. Each role is checked against its own case binding, so a role that is not
  // bound cannot be rescued by another role that is.
  if (roles.has("org_admin") && hasSubject && tenant.allowed && (!clinicalWrite || assigned)) {
    return decision(action, true, "allowed");
  }
  if (roles.has("support_readonly") && hasSubject && tenant.allowed && isRead) {
    return decision(action, true, "allowed");
  }
  if ((roles.has("patient") || roles.has("caregiver")) && tenant.allowed && bound) {
    return decision(action, true, "allowed");
  }
  if (roles.has("clinician") && hasSubject && tenant.allowed && assigned) {
    return decision(action, true, "allowed");
  }

  // Break glass: strictly boolean true plus a non-empty reason, for a staff role, and only for
  // `case_read` when the tenant action itself is allowed. It never grants `audit_access` or
  // `support_access`, and never a write. It is the sole exception to the missing-subject
  // fail-closed rule, because an emergency read of an orphaned case must still be possible —
  // audited by the caller before the record is returned.
  if (
    action === "case_read" &&
    tenant.allowed &&
    options.breakGlass !== undefined &&
    context.roles.some((role) => BREAK_GLASS_ROLES.has(role))
  ) {
    const result = assertBreakGlass(options.breakGlass, options.breakGlassReason);
    if (!result.ok) {
      return decision(action, false, "break_glass_invalid");
    }
    return decision(action, true, "allowed", true);
  }

  if (!isRead) {
    if (roles.has("support_readonly")) {
      return decision(action, false, "write_denied");
    }
    return decision(action, false, "role_denied");
  }
  if (supportAccess) {
    return decision(action, false, options.breakGlass === undefined ? "role_denied" : "break_glass_invalid");
  }
  if (roles.has("patient") || roles.has("caregiver") || roles.has("clinician")) {
    return decision(action, false, "case_not_bound");
  }
  return decision(action, false, "role_denied");
}
