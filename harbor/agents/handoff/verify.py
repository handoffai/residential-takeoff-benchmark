"""Runs inside the verifier container at /tests/verify.py.

Loads the agent's predictions.json (from /workspace, shared via Harbor's
artifact-passing) and the verifier-local gt.csv, runs the LLM judge, computes
the score, and writes /logs/verifier/reward.json with the full metric bundle.
"""

import json
import os
import sys
from pathlib import Path

# Paths default to the Harbor container layout but are overridable via env vars
# so the script is testable outside Docker.
VERIFIER = Path(os.environ.get("VERIFIER_DIR", "/verifier"))
LOGS = Path(os.environ.get("LOGS_DIR", "/logs/verifier"))
# Predictions may live in /workspace (shared verifier env) or /verifier/workspace
# (separate verifier env with artifact passing). Check all candidates.
PREDICTION_CANDIDATES = [
    Path(p) for p in os.environ.get(
        "PREDICTION_PATHS",
        "/workspace/predictions.json:/verifier/workspace/predictions.json:/logs/artifacts/predictions.json",
    ).split(":") if p
]

sys.path.insert(0, str(VERIFIER))

from shared.csv_utils import load_gt  # noqa: E402
from shared.judge import run_judge  # noqa: E402


def find_predictions() -> Path:
    for p in PREDICTION_CANDIDATES:
        if p.exists():
            return p
    raise FileNotFoundError(
        "predictions.json not found in any of: "
        + ", ".join(str(p) for p in PREDICTION_CANDIDATES)
    )


def main() -> int:
    LOGS.mkdir(parents=True, exist_ok=True)
    try:
        pred_path = find_predictions()
        predictions = json.loads(pred_path.read_text()).get("rows", [])
        gt_rows = load_gt(VERIFIER / "gt.csv")  # already trade-filtered
        trade = os.environ.get("TRADE_NAME", "")
        case_id = os.environ.get("CASE_ID", "")
        file_id = os.environ.get("FILE_ID", "")
        model_key = os.environ.get("MODEL_KEY", "")

        judge_result = run_judge(gt_rows, predictions)
        metrics = judge_result.metrics

        reward_payload = {
            "reward": metrics.score,
            "coverage": metrics.coverage,
            "precision": metrics.precision_at_25,
            "matched": metrics.matched_comparisons,
            "total_gt": metrics.total_gt_items,
            "total_pred": metrics.total_pred_items,
            "trade": trade,
            "caseId": case_id,
            "fileId": file_id,
            "model": model_key,
            "judge_model": judge_result.judge_model,
        }
        (LOGS / "reward.json").write_text(json.dumps(reward_payload, indent=2))
        (LOGS / "judge_result.json").write_text(judge_result.model_dump_json(indent=2))
        print(f"reward={metrics.score:.4f}  cov={metrics.coverage:.3f}  prec={metrics.precision_at_25:.3f}")
        return 0
    except Exception as err:
        # Always write a reward so Harbor's run completes; emit error context.
        (LOGS / "reward.json").write_text(json.dumps({"reward": 0.0, "error": str(err)[:500]}))
        print(f"verifier error: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
