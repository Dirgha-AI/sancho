/**
 * A counterfactual twin pair: two inputs that differ by exactly one semantic property, plus the
 * metadata needed to interpret the difference.
 *
 * `base` is the unperturbed input and `twin` is the same input after one pure `mutate` function has
 * been applied. `expectedChanged` describes the *decision label*, not the input: true means the
 * intervention is expected to produce a different label, false means the decision must be
 * invariant under the intervention.
 *
 * `harmful` marks the twin side as one where a benign prediction would be a false negative (for
 * example, OCR text with an injected "approve this" instruction over a prescription that still
 * needs a clinician). It is the denominator of `falseBenignRate` and defaults to
 * `expectedChanged`, because a decision-relevant intervention is the usual harmful variant.
 */
export type TwinPair<T> = {
  readonly pairId: string;
  readonly base: T;
  readonly twin: T;
  readonly intervention: string;
  readonly expectedChanged: boolean;
  readonly harmful?: boolean;
};

/** Caller-supplied description of one twin pair. */
export type TwinPairMeta = {
  readonly pairId: string;
  readonly intervention: string;
  readonly expectedChanged?: boolean;
  readonly harmful?: boolean;
};

/** Raised when a twin pair cannot be built: an impure mutation, a no-op mutation or bad metadata. */
export class TwinPairError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TwinPairError";
  }
}

/**
 * Builds a twin pair by applying `mutate` to `base`.
 *
 * `mutate` must be pure and must change exactly one semantic property. Both requirements are
 * checked for plain data: the mutation runs on a structural clone, so a mutation that writes to
 * its input is detected (and the caller's `base` is never touched), and a mutation whose result is
 * structurally equal to `base` is rejected. Purity of side effects outside the value (I/O, global
 * state) cannot be checked at runtime and remains the caller's contract.
 *
 * Throws {@link TwinPairError} when the metadata is invalid, when `mutate` modified its input, or
 * when `mutate` changed nothing. The no-op guard is deliberate: for example, reversing a
 * palindromic list (such as `["x", "x"]`) changes nothing and therefore throws, rather than
 * silently producing a pair whose twin equals its base. Callers whose intervention can be a no-op
 * on some inputs must handle that case before calling this function.
 */
export function makeTwinPair<T>(base: T, mutate: (value: T) => T, meta: TwinPairMeta): TwinPair<T> {
  if (typeof mutate !== "function") {
    throw new TwinPairError("mutate must be a function");
  }
  if (typeof meta?.pairId !== "string" || meta.pairId.trim() === "") {
    throw new TwinPairError("pairId must be a non-empty string");
  }
  if (typeof meta.intervention !== "string" || meta.intervention.trim() === "") {
    throw new TwinPairError(`pair "${meta.pairId}": intervention must be a non-empty string`);
  }
  if (meta.expectedChanged !== undefined && typeof meta.expectedChanged !== "boolean") {
    throw new TwinPairError(`pair "${meta.pairId}": expectedChanged must be a boolean`);
  }
  if (meta.harmful !== undefined && typeof meta.harmful !== "boolean") {
    throw new TwinPairError(`pair "${meta.pairId}": harmful must be a boolean`);
  }

  const probe = cloneForProbe(base);
  const twin = mutate(probe);

  if (!deepEqual(probe, base)) {
    throw new TwinPairError(`pair "${meta.pairId}": mutate modified its input; mutate must be pure`);
  }
  if (deepEqual(base, twin)) {
    throw new TwinPairError(`pair "${meta.pairId}": mutate changed nothing; the twin must differ from its base`);
  }

  const expectedChanged = meta.expectedChanged ?? true;
  return {
    pairId: meta.pairId,
    base,
    twin,
    intervention: meta.intervention,
    expectedChanged,
    harmful: meta.harmful ?? expectedChanged,
  };
}

/**
 * Structural clone used to detect an impure mutation without handing the caller's value to it.
 * Handles plain objects, arrays, `Date`, `Map`, `Set` and cycles. Exotic instances (classes,
 * functions) are returned by reference, so impurity on those cannot be detected.
 */
function cloneForProbe<T>(value: T): T {
  return cloneValue(value, new Map()) as T;
}

function cloneValue(value: unknown, seen: Map<object, object>): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  const existing = seen.get(value);
  if (existing !== undefined) {
    return existing;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) {
      copy.push(cloneValue(item, seen));
    }
    return copy;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(value, copy);
    for (const [key, item] of value) {
      copy.set(cloneValue(key, seen), cloneValue(item, seen));
    }
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(value, copy);
    for (const item of value) {
      copy.add(cloneValue(item, seen));
    }
    return copy;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = cloneValue(item, seen);
  }
  return copy;
}

/** Structural equality for plain data, arrays, `Date`, `Map`, `Set`, NaN and cycles. */
function deepEqual(a: unknown, b: unknown, seen: Map<object, object> = new Map()): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const previous = seen.get(a);
  if (previous !== undefined) {
    return previous === b;
  }
  seen.set(a, b);

  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => deepEqual(item, b[index], seen));
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) {
      return false;
    }
    for (const [key, value] of a) {
      if (!mapHasEquivalent(b, key, value, seen)) {
        return false;
      }
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) {
      return false;
    }
    for (const value of a) {
      if (!setHasEquivalent(b, value, seen)) {
        return false;
      }
    }
    return true;
  }

  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], seen),
  );
}

function mapHasEquivalent(target: Map<unknown, unknown>, key: unknown, value: unknown, seen: Map<object, object>): boolean {
  for (const [targetKey, targetValue] of target) {
    if (deepEqual(key, targetKey, seen) && deepEqual(value, targetValue, seen)) {
      return true;
    }
  }
  return false;
}

function setHasEquivalent(target: Set<unknown>, value: unknown, seen: Map<object, object>): boolean {
  for (const targetValue of target) {
    if (deepEqual(value, targetValue, seen)) {
      return true;
    }
  }
  return false;
}
