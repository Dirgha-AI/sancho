/**
 * Case-level access binding: the pure policy that ties one tenant context to one specific case,
 * plus the strict break-glass validator. It reuses the tenant context and action vocabulary from
 * `tenant.ts` and adds no storage or authentication of its own.
 */
export * from "./types.js";
export * from "./break-glass.js";
export * from "./policy.js";
