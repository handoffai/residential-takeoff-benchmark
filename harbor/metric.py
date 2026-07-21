#!/usr/bin/env python3
"""Harbor metric aggregator.

Reads a JSONL of per-trial reward payloads (one per line — Harbor concatenates
`/logs/verifier/reward.json` from every trial into the input file) and writes
a single JSON object with overall + per-model + per-trade + per-case
breakdowns. This mirrors the leaderboard shape the existing Next.js benchmark's
`aggregateLeaderboard()` builds.

Usage (Harbor invokes this):
  metric.py -i rewards.jsonl -o metrics.json
"""

from __future__ import annotations

import argparse
import collections
import json
from pathlib import Path


def _mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("-i", "--input-path", required=True)
    parser.add_argument("-o", "--output-path", required=True)
    args = parser.parse_args()

    overall: list[float] = []
    by_trade: dict[str, list[float]] = collections.defaultdict(list)
    by_model: dict[str, list[float]] = collections.defaultdict(list)
    by_case: dict[str, list[float]] = collections.defaultdict(list)
    by_model_trade: dict[tuple[str, str], list[float]] = collections.defaultdict(list)

    for line in Path(args.input_path).read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        d = json.loads(line)
        r = d.get("reward")
        if r is None:
            continue
        overall.append(r)
        if d.get("trade"):
            by_trade[d["trade"]].append(r)
        if d.get("model"):
            by_model[d["model"]].append(r)
        if d.get("caseId"):
            by_case[d["caseId"]].append(r)
        if d.get("model") and d.get("trade"):
            by_model_trade[(d["model"], d["trade"])].append(r)

    out = {
        "mean": _mean(overall),
        "n": len(overall),
        "best": max(overall) if overall else 0.0,
        "by_trade": {k: _mean(v) for k, v in sorted(by_trade.items())},
        "by_model": {k: _mean(v) for k, v in sorted(by_model.items())},
        "by_case": {k: _mean(v) for k, v in sorted(by_case.items())},
        "by_model_trade": {
            f"{m}//{t}": _mean(v) for (m, t), v in sorted(by_model_trade.items())
        },
    }
    Path(args.output_path).write_text(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
