#!/usr/bin/env bash
# Run one Harbor task end-to-end without Harbor / Docker. Sets up a temp
# workspace that mirrors the in-container layout, invokes run_inference.py
# (agent) and verify.py (verifier), then prints the reward.
#
# Usage:
#   scripts/run-offline.sh <task-slug> [model-key]
#
# Examples:
#   scripts/run-offline.sh bp2-drywall anthropic/claude-opus-4-7
#   scripts/run-offline.sh bp2-concrete
#
# Requires: ANTHROPIC_API_KEY (agent), OPENAI_API_KEY (judge).
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <task-slug> [model-key]" >&2
  exit 64
fi

TASK_SLUG="$1"
MODEL_KEY="${2:-${MODEL_KEY:-anthropic/claude-opus-4-7}}"

HARBOR_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TASK_DIR="$HARBOR_ROOT/tasks/$TASK_SLUG"

if [[ ! -d "$TASK_DIR" ]]; then
  echo "task not found: $TASK_DIR" >&2
  echo "did you run scripts/build-tasks.py?" >&2
  exit 66
fi

TMP="$(mktemp -d -t handoff-offline-XXXXXX)"
trap 'echo; echo "logs preserved at: $TMP"' EXIT

# Agent workspace mirror
WORKSPACE="$TMP/workspace"
mkdir -p "$WORKSPACE" "$TMP/verifier" "$TMP/logs/verifier"
cp -r "$TASK_DIR/environment/pages"       "$WORKSPACE/"
cp    "$TASK_DIR/environment/metadata.json" "$WORKSPACE/"
cp -r "$HARBOR_ROOT/shared"                "$WORKSPACE/shared"
cp    "$HARBOR_ROOT/agents/handoff/run_inference.py" "$WORKSPACE/"

# Verifier mirror
cp "$TASK_DIR/tests/gt.csv"   "$TMP/verifier/gt.csv"
cp -r "$HARBOR_ROOT/shared"   "$TMP/verifier/shared"

# Pull trade name from the task's task.toml
TRADE_NAME="$(awk -F'"' '/^trade =/ {print $2; exit}' "$TASK_DIR/task.toml")"
CASE_ID="$(awk -F'"' '/^case_id =/ {print $2; exit}' "$TASK_DIR/task.toml")"
FILE_ID="$(awk -F'"' '/^file_id =/ {print $2; exit}' "$TASK_DIR/task.toml")"

echo ">> task=$TASK_SLUG  trade=$TRADE_NAME  case=$CASE_ID  model=$MODEL_KEY"

echo ">> running agent (run_inference.py)..."
WORKSPACE_DIR="$WORKSPACE" \
MODEL_KEY="$MODEL_KEY" \
TRADE_NAME="$TRADE_NAME" \
  python "$WORKSPACE/run_inference.py"

PRED="$WORKSPACE/predictions.json"
if [[ ! -f "$PRED" ]]; then
  echo "agent did not produce $PRED" >&2
  exit 2
fi
echo ">> $(python -c "import json; d=json.load(open('$PRED')); print(len(d.get('rows', [])))" || echo '?') prediction rows"

echo ">> running verifier (verify.py)..."
VERIFIER_DIR="$TMP/verifier" \
LOGS_DIR="$TMP/logs/verifier" \
PREDICTION_PATHS="$PRED" \
TRADE_NAME="$TRADE_NAME" \
CASE_ID="$CASE_ID" \
FILE_ID="$FILE_ID" \
MODEL_KEY="$MODEL_KEY" \
  python "$HARBOR_ROOT/agents/handoff/verify.py"

echo
echo "=== reward.json ==="
cat "$TMP/logs/verifier/reward.json"
echo
