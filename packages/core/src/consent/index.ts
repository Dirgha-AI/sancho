/**
 * Consent v2: the versioned consent edge and the pure gate that evaluates it. The module has no
 * storage, clock or network dependency; callers supply the edge and the request instant.
 * The consent ledger is not part of this subset and is deferred.
 */
export * from "./schema.js";
export * from "./gate.js";
