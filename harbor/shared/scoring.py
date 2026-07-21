"""Single source of truth for the headline benchmark score.

Mirrors the leaderboard viewer's src/lib/scoring.ts. Weighted geometric mean:
score = coverage^0.4 * precisionAt25^0.6. Returns 0 if either input is 0.

Why these weights: the GT is not fully validated, so a "miss" is partially
GT noise and not a clean negative signal. Wrong values on a matched item,
by contrast, are an unambiguous failure. Coverage is downweighted to 0.4.
"""

COVERAGE_WEIGHT = 0.4
PRECISION_WEIGHT = 0.6


def compute_score(coverage: float, precision: float) -> float:
    if coverage <= 0 or precision <= 0:
        return 0.0
    return (coverage**COVERAGE_WEIGHT) * (precision**PRECISION_WEIGHT)
