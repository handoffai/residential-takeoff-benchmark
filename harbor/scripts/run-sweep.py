#!/usr/bin/env python3
"""Run a benchmark sweep: many tasks x many models x N repeats, resumable.

For each (repeat, task, model) it mirrors what run-offline.sh does for a single
task — sets up a minimal agent workspace (symlinks, no copying), runs
run_inference.py then verify.py — but persists each trial's reward.json to a
stable, unique path so the whole sweep can be aggregated by harbor-to-runs.mjs
and resumed after an interruption.

Output layout (one reward.json per trial):
  <out>/rep<r>/<task-slug>__<model-slug>/reward.json          (+ judge_result.json)

Resume: a trial whose reward.json already exists and has no "error" is skipped.
Trials that errored (or never finished) are retried on the next invocation.

Env: reads API keys from ../.env and ../.env.local (OPENAI_API_KEY powers the
judge and OpenAI/Together model calls; ANTHROPIC/GOOGLE/TOGETHER as needed).

Usage:
  python scripts/run-sweep.py --tasks-file tasks.txt --models all --reps 3 --out ../runs-sweep
  python scripts/run-sweep.py --tasks v4-bm22-framing --models anthropic/claude-opus-4-7 --reps 1 --concurrency 1   # smoke
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

HARBOR_ROOT = Path(__file__).resolve().parents[1]
SHARED = HARBOR_ROOT / "shared"
AGENT = HARBOR_ROOT / "agents" / "handoff" / "run_inference.py"
VERIFY = HARBOR_ROOT / "agents" / "handoff" / "verify.py"
TASKS_DIR = HARBOR_ROOT / "tasks"

# Latest roster (2026-07): frontier vision models + newest Together open-source
# models. Together models are non-vision and routed through the Gemini describer.
ALL_MODELS = [
    "anthropic/claude-opus-4-8",
    "anthropic/claude-sonnet-4-6",
    "anthropic/claude-fable-5",
    "openai/gpt-5.6",
    "together/zai-org/GLM-5.2",
    "together/deepseek-ai/DeepSeek-V4-Pro",
    "together/moonshotai/Kimi-K2.6",
]

_print_lock = threading.Lock()


def log(msg: str) -> None:
    with _print_lock:
        print(msg, flush=True)


def load_env() -> dict[str, str]:
    env = dict(os.environ)
    for name in (".env", ".env.local"):
        p = HARBOR_ROOT.parent / name
        if not p.exists():
            continue
        for line in p.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            v = v.strip().strip('"').strip("'")
            # don't let a blank value clobber a real one already set
            if v:
                env[k] = v
    return env


def read_task_field(task_dir: Path, field: str) -> str:
    toml = (task_dir / "task.toml").read_text()
    for line in toml.splitlines():
        if line.strip().startswith(f"{field} ="):
            return line.split('"')[1] if '"' in line else ""
    return ""


def slug(model_key: str) -> str:
    return model_key.replace("/", "-")


def run_trial(task: str, model: str, out_dir: Path, env: dict[str, str]) -> tuple[str, str, float]:
    """Run one (task, model) trial. Returns (status, label, reward)."""
    label = f"{task}__{slug(model)}"
    reward_path = out_dir / label / "reward.json"

    task_dir = TASKS_DIR / task
    if not task_dir.is_dir():
        return ("no-task", label, 0.0)

    trade = read_task_field(task_dir, "trade")
    case_id = read_task_field(task_dir, "case_id")
    file_id = read_task_field(task_dir, "file_id")

    logs_dir = reward_path.parent
    logs_dir.mkdir(parents=True, exist_ok=True)

    ws = Path(tempfile.mkdtemp(prefix="sweep-", dir="/tmp"))
    try:
        # Minimal agent workspace via symlinks — no page copying.
        (ws / "pages").symlink_to(task_dir / "environment" / "pages")
        (ws / "metadata.json").symlink_to(task_dir / "environment" / "metadata.json")
        (ws / "shared").symlink_to(SHARED)

        agent_env = {**env, "WORKSPACE_DIR": str(ws), "MODEL_KEY": model, "TRADE_NAME": trade}
        a = subprocess.run(
            [sys.executable, str(AGENT)],
            env=agent_env, capture_output=True, text=True, timeout=1200,
        )
        pred = ws / "predictions.json"
        if a.returncode != 0 or not pred.exists():
            err = (a.stderr or a.stdout or "agent produced no predictions")[-400:]
            reward_path.write_text(json.dumps({"reward": 0.0, "error": f"agent: {err}", "model": model, "trade": trade, "caseId": case_id}))
            return ("agent-fail", label, 0.0)

        # Persist the model's raw output next to the evaluation so it can be
        # inspected later (the workspace is wiped in `finally`).
        shutil.copy(pred, logs_dir / "predictions.json")

        verify_env = {
            **env,
            "VERIFIER_DIR": str(task_dir / "tests"),
            "LOGS_DIR": str(logs_dir),
            "PREDICTION_PATHS": str(pred),
            "TRADE_NAME": trade, "CASE_ID": case_id, "FILE_ID": file_id, "MODEL_KEY": model,
        }
        v = subprocess.run(
            [sys.executable, str(VERIFY)],
            env=verify_env, capture_output=True, text=True, timeout=900,
        )
        if reward_path.exists():
            data = json.loads(reward_path.read_text())
            if "error" in data:
                return ("judge-err", label, 0.0)
            return ("ok", label, float(data.get("reward", 0.0)))
        err = (v.stderr or v.stdout or "no reward written")[-400:]
        reward_path.write_text(json.dumps({"reward": 0.0, "error": f"verify: {err}", "model": model, "trade": trade, "caseId": case_id}))
        return ("verify-fail", label, 0.0)
    except Exception as e:  # noqa: BLE001
        reward_path.write_text(json.dumps({"reward": 0.0, "error": f"{type(e).__name__}: {str(e)[:300]}", "model": model, "trade": trade, "caseId": case_id}))
        return ("exc", label, 0.0)
    finally:
        shutil.rmtree(ws, ignore_errors=True)


def already_done(out_dir: Path, task: str, model: str) -> bool:
    trial = out_dir / f"{task}__{slug(model)}"
    reward, pred = trial / "reward.json", trial / "predictions.json"
    # Require the saved model output too, so trials scored before we started
    # persisting predictions get re-run to backfill them.
    if not reward.exists() or not pred.exists():
        return False
    try:
        return "error" not in json.loads(reward.read_text())
    except Exception:  # noqa: BLE001
        return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tasks-file", help="file with one task slug per line")
    ap.add_argument("--tasks", help="comma-separated task slugs (overrides --tasks-file)")
    ap.add_argument("--models", default="all", help="'all' or comma-separated model keys")
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--out", default=str(HARBOR_ROOT.parent / "runs-sweep"))
    ap.add_argument("--concurrency", type=int, default=6)
    args = ap.parse_args()

    if args.tasks:
        tasks = [t.strip() for t in args.tasks.split(",") if t.strip()]
    elif args.tasks_file:
        tasks = [l.strip() for l in Path(args.tasks_file).read_text().splitlines() if l.strip()]
    else:
        sys.exit("need --tasks or --tasks-file")

    models = ALL_MODELS if args.models == "all" else [m.strip() for m in args.models.split(",") if m.strip()]
    env = load_env()

    out_root = Path(args.out)
    # Build the full job list, honoring resume.
    jobs = []  # (rep, task, model)
    for rep in range(1, args.reps + 1):
        for task in tasks:
            for model in models:
                if not already_done(out_root / f"rep{rep}", task, model):
                    jobs.append((rep, task, model))

    total_planned = args.reps * len(tasks) * len(models)
    log(f"sweep: {len(tasks)} tasks × {len(models)} models × {args.reps} reps = {total_planned} trials")
    log(f"       {total_planned - len(jobs)} already done, {len(jobs)} to run, concurrency={args.concurrency}")
    log(f"       out={out_root}")
    if not jobs:
        log("nothing to do — all trials complete.")
        return 0

    counts: dict[str, int] = {}
    done = 0
    start = time.time()
    with ThreadPoolExecutor(max_workers=args.concurrency) as ex:
        futs = {ex.submit(run_trial, t, m, out_root / f"rep{r}", env): (r, t, m) for (r, t, m) in jobs}
        for fut in as_completed(futs):
            r, t, m = futs[fut]
            status, label, reward = fut.result()
            counts[status] = counts.get(status, 0) + 1
            done += 1
            if done % 10 == 0 or status != "ok":
                elapsed = time.time() - start
                rate = done / elapsed if elapsed else 0
                eta = (len(jobs) - done) / rate / 60 if rate else 0
                log(f"[{done}/{len(jobs)}] rep{r} {status:11} reward={reward:.3f} {label}  "
                    f"(~{eta:.0f}m left; {dict(sorted(counts.items()))})")

    log(f"\nDONE in {(time.time()-start)/60:.1f}m — {dict(sorted(counts.items()))}")
    ok = counts.get("ok", 0)
    log(f"{ok}/{len(jobs)} trials succeeded this pass. Re-run to retry any failures (resumable).")
    log(f"Aggregate each rep into leaderboard runs, e.g.:\n"
        f"  node scripts/harbor-to-runs.mjs {out_root}/rep1 --tag v4-sweep-r1")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
