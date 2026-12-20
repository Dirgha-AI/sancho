/**
 * SMART App Launch 2.x scope parsing and enforcement (granular v2 scopes
 * `patient/*.rs`, `fhirUser`, launch scopes, offline refresh) with legacy
 * `.read`/`.write` compatibility. No scope string is trusted verbatim:
 * everything is parsed, checked against the registered client and re-checked
 * per FHIR interaction.
 */
export interface ParsedSmartScope {
  readonly raw: string;
  readonly kind: "special" | "patient" | "user";
  readonly name: string;
  readonly resource?: string;
  readonly permissions?: string;
}

export class SmartScopeError extends Error {}

const SPECIAL_SCOPES = new Set([
  "openid",
  "profile",
  "email",
  "fhirUser",
  "offline_access",
  "online_access",
  "launch",
  "launch/patient",
  "launch/encounter",
]);

const PERMISSION_ORDER = "cruds";

function normalizePermissions(raw: string): string {
  if (raw === "read") return "rs";
  if (raw === "write") return "cud";
  if (!/^[cruds]+$/u.test(raw)) throw new SmartScopeError("invalid SMART permissions");
  const unique = new Set(raw.split(""));
  if (unique.size !== raw.length) throw new SmartScopeError("duplicate SMART permissions");
  return [...raw].sort((a, b) => PERMISSION_ORDER.indexOf(a) - PERMISSION_ORDER.indexOf(b)).join("");
}

export function parseSmartScope(raw: string): ParsedSmartScope {
  const value = raw.trim();
  if (value.length === 0) throw new SmartScopeError("blank scope");
  if (SPECIAL_SCOPES.has(value)) return { raw: value, kind: "special", name: value };
  const match = /^(patient|user)\/([A-Z][A-Za-z]+|\*)\.(read|write|[cruds]+)$/u.exec(value);
  if (match === null) throw new SmartScopeError("unsupported scope");
  const kind = match[1] as "patient" | "user";
  const resource = match[2]!;
  const permissions = normalizePermissions(match[3]!);
  return { raw: value, kind, name: value, resource, permissions };
}

export function parseSmartScopes(raw: string | undefined): readonly ParsedSmartScope[] {
  if (raw === undefined) throw new SmartScopeError("scope is required");
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) throw new SmartScopeError("invalid scope length");
  const tokens = trimmed.split(/\s+/u);
  const parsed = tokens.map(parseSmartScope);
  return parsed;
}

/** True when `allowed` is equal to or broader than `requested` (never widens). */
export function scopeCovers(allowed: ParsedSmartScope, requested: ParsedSmartScope): boolean {
  if (allowed.kind === "special" || requested.kind === "special") {
    return allowed.kind === "special" && requested.kind === "special" && allowed.name === requested.name;
  }
  if (allowed.kind !== requested.kind) return false;
  if (allowed.resource !== "*" && allowed.resource !== requested.resource) return false;
  const allowedPerms = allowed.permissions ?? "";
  const requestedPerms = requested.permissions ?? "";
  return [...requestedPerms].every((perm) => allowedPerms.includes(perm));
}

export function scopesCoveredBy(
  requested: readonly ParsedSmartScope[],
  allowed: readonly ParsedSmartScope[],
): boolean {
  return requested.every((candidate) => allowed.some((grant) => scopeCovers(grant, candidate)));
}

export function hasScope(scopes: readonly ParsedSmartScope[], name: string): boolean {
  return scopes.some((scope) => scope.kind === "special" && scope.name === name);
}

/** Patient-context permission check: `patient/<Resource>.<perms>` or `patient/*.<perms>`. */
export function hasPatientPermission(
  scopes: readonly ParsedSmartScope[],
  resource: string,
  permission: "c" | "r" | "u" | "d" | "s",
): boolean {
  return scopes.some(
    (scope) =>
      scope.kind === "patient" &&
      (scope.resource === resource || scope.resource === "*") &&
      (scope.permissions ?? "").includes(permission),
  );
}
