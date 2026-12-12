// Wilson score confidence intervals for proportions (E6 T1).
//
// A zero denominator never yields a number: value/lower/upper are null with
// status "not_available" and reason "zero_denominator", so a cell with no
// eligible cases cannot masquerade as a perfect (1.0) score.

const DEFAULT_CONFIDENCE_LEVEL = 0.95;

// Acklam's rational approximation to the inverse normal CDF.
const A = [-3.969683028665376e01, 2.209460984245205e02, -2.759285984469534e02, 1.383577518672690e02, -3.066479806614716e01, 2.506628277459239e00];
const B = [-5.447609879822406e01, 1.615858368580409e02, -1.556989798598866e02, 6.680131188771972e01, -1.328068155288572e01];
const C = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e00, -2.549732539343734e00, 4.374664141464968e00, 2.938163982698783e00];
const D = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e00, 3.754408661907416e00];

function normalQuantile(probability) {
  if (probability <= 0 || probability >= 1) {
    throw new RangeError(`wilsonInterval: probability must be in (0, 1), got ${probability}`);
  }
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let q;
  let r;
  if (probability < pLow) {
    q = Math.sqrt(-2 * Math.log(probability));
    return (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
      / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1);
  }
  if (probability <= pHigh) {
    q = probability - 0.5;
    r = q * q;
    return (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
      / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1);
  }
  q = Math.sqrt(-2 * Math.log(1 - probability));
  return -(
    (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
      / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1)
  );
}

/**
 * Wilson score interval for a binomial proportion.
 *
 * @param {number} numerator successes k (integer, 0 <= k <= denominator)
 * @param {number} denominator trials n (integer, >= 0)
 * @param {number} [confidenceLevel] in (0, 1); default 0.95
 * @returns {{method: string, confidenceLevel: number, numerator: number,
 *   denominator: number, value: number|null, lower: number|null,
 *   upper: number|null, halfWidth: number|null, status: string, reason?: string}}
 */
export function wilsonInterval(numerator, denominator, confidenceLevel = DEFAULT_CONFIDENCE_LEVEL) {
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator)) {
    throw new RangeError(`wilsonInterval: numerator and denominator must be integers, got ${numerator}/${denominator}`);
  }
  if (denominator < 0 || numerator < 0 || numerator > denominator) {
    throw new RangeError(`wilsonInterval: require 0 <= numerator <= denominator, got ${numerator}/${denominator}`);
  }
  if (!Number.isFinite(confidenceLevel) || confidenceLevel <= 0 || confidenceLevel >= 1) {
    throw new RangeError(`wilsonInterval: confidenceLevel must be in (0, 1), got ${confidenceLevel}`);
  }
  const method = "wilson_score";
  if (denominator === 0) {
    return {
      method,
      confidenceLevel,
      numerator,
      denominator,
      value: null,
      lower: null,
      upper: null,
      halfWidth: null,
      status: "not_available",
      reason: "zero_denominator",
    };
  }
  const z = normalQuantile((1 + confidenceLevel) / 2);
  const p = numerator / denominator;
  const zSquared = z * z;
  const denom = 1 + zSquared / denominator;
  const centre = (p + zSquared / (2 * denominator)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / denominator + zSquared / (4 * denominator * denominator));
  const lower = numerator === 0 ? 0 : Math.max(0, centre - half);
  const upper = numerator === denominator ? 1 : Math.min(1, centre + half);
  return {
    method,
    confidenceLevel,
    numerator,
    denominator,
    value: p,
    lower,
    upper,
    halfWidth: (upper - lower) / 2,
    status: "available",
  };
}
