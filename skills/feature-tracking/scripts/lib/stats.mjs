/** Small-sample statistics for the measures: Wilson intervals and medians. */

/** The two-sided 90% normal quantile. */
export const Z90 = 1.6448536269514722;

/**
 * The Wilson score interval for `k` successes out of `n`, at 90% by default. Returns
 * `{ low, high }` clamped to 0..1, or null when `n` is 0.
 */
export function wilson(k, n, z = Z90) {
  if (n === 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

/** The median of a list of numbers (the mean of the middle two when even), or null when empty. */
export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
