#!/usr/bin/env python3
"""Generate the tasks/ tree from inputs/.

For each inputs/i*/, render the PDF to PNGs (cached) and emit one Harbor task
per (input, trade) pair found in the GT CSV's `Group` column.

Output structure per task:
  tasks/<caseSlug>-<tradeSlug>/
    task.toml
    instruction.md
    environment/
      Dockerfile          # builds the agent container, COPYs pages + metadata
      pages/              # symlinked or copied page renders for the agent
      metadata.json
    tests/
      Dockerfile          # builds the verifier container (separate env)
      test.sh             # entry point — runs verify.py
      verify.py           # loads predictions.json, runs judge, writes reward.json
      gt.csv              # filtered to one trade — hidden from agent

Idempotent: re-running regenerates the tasks/ tree from the current inputs.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import shutil
import sys
from pathlib import Path

# Make `shared` importable even when run as a script.
HARBOR_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARBOR_ROOT))

from shared.csv_utils import distinct_trades, load_gt  # noqa: E402
from shared.pdf_to_images import render_pdf  # noqa: E402


TASK_TOML_TEMPLATE = """schema_version = "1.2"

[task]
name = "handoff/{task_slug}"
description = "Extract construction line items for the {trade} trade from {case_id} blueprints."
authors = ["Handoff"]
keywords = ["pdf", "construction", "vision", "{trade_slug}"]

[metadata]
case_id = "{case_id}"
trade = "{trade}"
file_id = "{file_id}"
difficulty = "medium"
category = "construction-estimating"
tags = ["pdf", "vision", "{trade_slug}"]

[verifier]
timeout_sec = 600.0
environment_mode = "separate"

[verifier.environment]
build_timeout_sec = 600.0
cpus = 1
memory_mb = 2048
storage_mb = 4096
gpus = 0
allow_internet = true
mcp_servers = []

[agent]
timeout_sec = 1800.0

[environment]
build_timeout_sec = 600.0
cpus = 2
memory_mb = 4096
storage_mb = 4096
gpus = 0
allow_internet = true
mcp_servers = []

[verifier.env]
OPENAI_API_KEY = "${{OPENAI_API_KEY}}"
JUDGE_MODEL = "${{JUDGE_MODEL}}"
TIER_MODEL = "${{TIER_MODEL}}"
TRADE_NAME = "{trade}"
CASE_ID = "{case_id}"
FILE_ID = "{file_id}"

[environment.env]
ANTHROPIC_API_KEY = "${{ANTHROPIC_API_KEY}}"
OPENAI_API_KEY = "${{OPENAI_API_KEY}}"
GOOGLE_API_KEY = "${{GOOGLE_API_KEY}}"
TOGETHER_API_KEY = "${{TOGETHER_API_KEY}}"
MODEL_KEY = "${{MODEL_KEY}}"
DESCRIBER_MODEL = "${{DESCRIBER_MODEL}}"

[solution.env]
"""

INSTRUCTION_TEMPLATE = """# Construction takeoff: {trade} trade ({case_id})

You are given a construction plan set as PNG images in `/workspace/pages/`
(one image per PDF page, numbered `page_001.png`, `page_002.png`, ...). Your job
is to extract every line item belonging to the **{trade}** trade and write them
to `/workspace/predictions.json` as a JSON object with a single `rows` key.

Rules:
- Only emit rows where `sectionName` equals `{trade}`.
- If the plans contain no work for `{trade}`, write `{{"rows": []}}`.
- Use the schema described in the system prompt your runner uses.
- Output strictly valid JSON to `/workspace/predictions.json`.

The number of pages provided is {page_count}.
"""

AGENT_DOCKERFILE = """FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1

RUN pip install --no-cache-dir \\
    "anthropic>=0.75.0" \\
    "openai>=1.50.0" \\
    "google-genai>=0.7.0" \\
    "pydantic>=2.8.0" \\
    "pillow>=10.3.0"

WORKDIR /workspace

# The agent's input files. `shared/` is the Python lib used by run_inference.py.
COPY pages/ /workspace/pages/
COPY metadata.json /workspace/metadata.json
COPY shared/ /workspace/shared/
COPY run_inference.py /workspace/run_inference.py
"""

VERIFIER_DOCKERFILE = """FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1

RUN pip install --no-cache-dir \\
    "openai>=1.50.0" \\
    "pydantic>=2.8.0"

# Verifier-only files. gt.csv is hidden from the agent — agent's container
# never sees it; only this verifier container does.
COPY gt.csv /verifier/gt.csv
COPY shared/ /verifier/shared/
COPY verify.py /tests/verify.py
COPY test.sh /tests/test.sh
RUN chmod +x /tests/test.sh
"""

TEST_SH = """#!/bin/bash
set -e
cd /verifier
python /tests/verify.py
"""


def slugify(s: str) -> str:
    """Lowercase, alphanumerics + dashes."""
    s = s.lower().strip()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-") or "x"


def write_filtered_gt(src_csv: Path, dst_csv: Path, trade: str) -> int:
    """Copy GT rows where Group == trade into dst_csv. Returns row count."""
    with src_csv.open(newline="", encoding="utf-8") as f_in:
        reader = csv.DictReader(f_in)
        fieldnames = reader.fieldnames or []
        rows = [r for r in reader if (r.get("Group", "") or "").strip() == trade]
    with dst_csv.open("w", newline="", encoding="utf-8") as f_out:
        w = csv.DictWriter(f_out, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)
    return len(rows)


def copy_tree(src: Path, dst: Path) -> None:
    """Wipe dst and copy src into it. Used to vendor `shared/` into each task."""
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(
        src,
        dst,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".venv", ".pytest_cache"),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--trade",
        help="Generate only tasks for this trade (e.g. 'Drywall'). Default: all trades.",
    )
    parser.add_argument(
        "--input",
        help="Generate only this input slug (e.g. 'i0'). Default: all inputs.",
    )
    args = parser.parse_args()

    inputs_dir = HARBOR_ROOT / "inputs"
    tasks_dir = HARBOR_ROOT / "tasks"
    shared_dir = HARBOR_ROOT / "shared"
    agent_runner = HARBOR_ROOT / "agents" / "handoff" / "run_inference.py"
    verifier_script = HARBOR_ROOT / "agents" / "handoff" / "verify.py"

    if not agent_runner.exists():
        print(f"missing {agent_runner}; create the agent first", file=sys.stderr)
        return 1
    if not verifier_script.exists():
        print(f"missing {verifier_script}; create the verifier first", file=sys.stderr)
        return 1

    generated = 0
    for input_dir in sorted(inputs_dir.glob("i*")):
        if not input_dir.is_dir():
            continue
        if args.input and input_dir.name != args.input:
            continue
        metadata_path = input_dir / "metadata.json"
        pdf_path = input_dir / "pdf.pdf"
        gt_path = input_dir / "gt.csv"
        if not (metadata_path.exists() and pdf_path.exists() and gt_path.exists()):
            print(f"skipping {input_dir.name}: missing metadata/pdf/gt", file=sys.stderr)
            continue

        meta = json.loads(metadata_path.read_text())
        case_id = meta["caseId"]
        file_id = meta.get("fileId", "")
        case_slug = slugify(case_id)

        print(f"\n=== {input_dir.name} :: {case_id} ===")
        pages_dir = input_dir / "pages"
        page_paths = render_pdf(pdf_path, pages_dir)
        print(f"  rendered {len(page_paths)} pages to {pages_dir.relative_to(HARBOR_ROOT)}")

        trades = distinct_trades(gt_path)
        if args.trade:
            trades = [t for t in trades if t == args.trade]
            if not trades:
                print(f"  no trade {args.trade!r} in this GT; skipping")
                continue

        for trade in trades:
            trade_slug = slugify(trade)
            task_slug = f"{case_slug}-{trade_slug}"
            task_dir = tasks_dir / task_slug
            if task_dir.exists():
                shutil.rmtree(task_dir)
            (task_dir / "environment").mkdir(parents=True)
            (task_dir / "tests").mkdir(parents=True)

            # task.toml
            (task_dir / "task.toml").write_text(
                TASK_TOML_TEMPLATE.format(
                    task_slug=task_slug,
                    case_id=case_id,
                    trade=trade,
                    trade_slug=trade_slug,
                    file_id=file_id,
                )
            )
            # instruction.md
            (task_dir / "instruction.md").write_text(
                INSTRUCTION_TEMPLATE.format(
                    trade=trade, case_id=case_id, page_count=len(page_paths)
                )
            )

            # Agent environment
            env = task_dir / "environment"
            (env / "Dockerfile").write_text(AGENT_DOCKERFILE)
            agent_pages = env / "pages"
            agent_pages.mkdir(exist_ok=True)
            for p in page_paths:
                shutil.copy(p, agent_pages / p.name)
            shutil.copy(metadata_path, env / "metadata.json")
            shutil.copy(agent_runner, env / "run_inference.py")
            copy_tree(shared_dir, env / "shared")

            # Verifier environment
            tests = task_dir / "tests"
            (tests / "Dockerfile").write_text(VERIFIER_DOCKERFILE)
            (tests / "test.sh").write_text(TEST_SH)
            shutil.copy(verifier_script, tests / "verify.py")
            copy_tree(shared_dir, tests / "shared")
            row_count = write_filtered_gt(gt_path, tests / "gt.csv", trade)

            print(f"  + tasks/{task_slug}/  ({row_count} GT rows for {trade})")
            generated += 1

    print(f"\nGenerated {generated} task(s) under tasks/.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
