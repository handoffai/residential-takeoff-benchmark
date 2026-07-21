// Single source of truth for the headline benchmark score.
//
// Formula: score = coverage^0.4 * precisionAt25^0.6  (weighted geometric mean)
// Returns 0 if either input is 0 — both axes must contribute.
//
// Weights: precision is weighted slightly higher (0.6) than coverage (0.4).

export const COVERAGE_WEIGHT = 0.4;
export const PRECISION_WEIGHT = 0.6;

export function computeScore(coverage: number, precision: number): number {
  if (coverage <= 0 || precision <= 0) return 0;
  return Math.pow(coverage, COVERAGE_WEIGHT) * Math.pow(precision, PRECISION_WEIGHT);
}
