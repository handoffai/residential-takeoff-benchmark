"""Runs inside the agent container at /workspace/run_inference.py.

Reads the page images + metadata + instruction, calls the model selected via
MODEL_KEY env, and writes predictions.json. Reads `shared/` which the
build-tasks.py vendors next to this file at task-build time.
"""

import json
import os
import sys
from pathlib import Path

# Default to the Harbor container layout, but allow override for offline runs.
WORKSPACE = Path(os.environ.get("WORKSPACE_DIR", "/workspace"))
# Make WORKSPACE/shared importable
sys.path.insert(0, str(WORKSPACE))

from shared.estimator import call_model  # noqa: E402


def main() -> int:
    model_key = os.environ.get("MODEL_KEY")
    if not model_key:
        print("MODEL_KEY env var is required (e.g. anthropic/claude-opus-4-7)", file=sys.stderr)
        return 2

    metadata_path = WORKSPACE / "metadata.json"
    metadata = json.loads(metadata_path.read_text()) if metadata_path.exists() else {}

    # Trade is encoded in the instruction. We pull it from a sidecar env var
    # the verifier+agent share (TRADE_NAME), or fall back to a regex on the
    # instruction text. Cleaner to thread it explicitly.
    trade = os.environ.get("TRADE_NAME")
    if not trade:
        instr = (WORKSPACE / "instruction.md").read_text() if (WORKSPACE / "instruction.md").exists() else ""
        # instruction header: "# Construction takeoff: {trade} trade ({case_id})"
        import re

        m = re.search(r"takeoff:\s*(.+?)\s+trade", instr)
        trade = m.group(1).strip() if m else None

    pages_dir = WORKSPACE / "pages"
    pages = sorted(pages_dir.glob("page_*.png"))
    if not pages:
        print(f"no page images in {pages_dir}", file=sys.stderr)
        return 3

    print(f"Calling {model_key} with {len(pages)} page(s), trade={trade!r}, caseId={metadata.get('caseId')}")
    rows = call_model(model_key, pages, trade)
    out = {"rows": [r.model_dump() for r in rows]}
    (WORKSPACE / "predictions.json").write_text(json.dumps(out, indent=2))
    print(f"Wrote {len(rows)} rows to /workspace/predictions.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
