# Handoff PDF Benchmark — Harbor port

Vision-based, per-trade benchmark for construction takeoffs. Each task is one
`(blueprint PDF, trade)` pair. The agent receives page images and produces a
JSON estimate; an LLM judge grades it against ground-truth line items; the
final reward is a weighted geometric mean of coverage and precision.

This is a port of the existing
[Next.js benchmark](../README.md) to the
[Harbor framework](https://www.harborframework.com), with two changes from the
original:

1. **Vision input**, not Milvus text chunks. PDFs are rendered to PNGs locally
   and sent to vision-capable models.
2. **Per-trade tasks**, not per-PDF tasks. The GT CSV's `Group` column is
   enumerated; one Harbor task per trade gives finer-grained scores.

## Prerequisites

| Required | Why |
|---|---|
| **Python 3.11+** | Runtime for shared lib, agent, verifier |
| **`uv` or `pip`** | Install dependencies |
| **`ANTHROPIC_API_KEY`** | Anthropic vision model calls (agent) |
| **`OPENAI_API_KEY`** | LLM judge (verifier), plus OpenAI + Together model calls (agent). `JUDGE_OPENAI_API_KEY` works too for the judge |
| **`GOOGLE_API_KEY`** | Gemini vision model calls, and the describer that feeds non-vision (Together) models |
| **`TOGETHER_API_KEY`** | Together model calls (GLM / DeepSeek / Kimi) |
| **Docker** | Only if running the actual Harbor CLI (not needed for offline mode) |
| **`harbor` CLI** | Only for the full Harbor flow. `uv tool install harbor` |

Only the API key for the provider you actually invoke (via `MODEL_KEY`) is
required; `OPENAI_API_KEY` is always needed for the judge. Running a non-vision
Together model additionally requires `GOOGLE_API_KEY` for the describer.

Optional env vars:

| Var | Default | Effect |
|---|---|---|
| `MODEL_KEY` | required when invoking the agent | `provider/model`, e.g. `anthropic/claude-opus-4-7` |
| `JUDGE_MODEL` | `gpt-5.5` | OpenAI judge model |
| `TIER_MODEL` | `gpt-5.4-2026-03-05` | OpenAI model for the primary/secondary tier classifier |
| `TRADE_NAME` | parsed from instruction.md | Restricts agent + verifier to one trade |
| `DESCRIBER_MODEL` | `google/gemini-3.1-pro-preview` | Gemini model used to transcribe pages for non-vision (Together) models |

## Setup

```bash
cd standalone-pdf-benchmark/harbor

# Option A: uv (recommended)
uv sync

# Option B: pip + venv
python3 -m venv .venv
source .venv/bin/activate
pip install -r <(uv pip compile pyproject.toml 2>/dev/null || true)
# Or just install the deps directly:
pip install "anthropic>=0.75.0" "openai>=1.50.0" "pydantic>=2.8.0" "pymupdf>=1.24.0" "pillow>=10.3.0" "tomli-w>=1.0.0"

export ANTHROPIC_API_KEY=...
export OPENAI_API_KEY=...
```

## Quick start (offline, no Harbor / no Docker)

Validates the agent + verifier scripts against a case you've placed in
`inputs/i0/` (blueprints aren't committed to this repo — see *Adding a
blueprint* below). Use this before bringing Harbor into the loop.

```bash
# 1. Render PDF pages + generate every trade task for your cases.
#    (Use --trade Drywall and/or --input i0 to scope down.)
python scripts/build-tasks.py

# 2. Run one task end-to-end (agent + verifier). Task slugs are <case>-<trade>,
#    as printed by build-tasks.py. Picks the model from $MODEL_KEY or arg 2.
scripts/run-offline.sh <case>-drywall anthropic/claude-opus-4-7
```

The script prints the path to a temp directory holding the agent's
`predictions.json` and the verifier's `reward.json` / `judge_result.json`,
plus the reward inline at the end:

```
=== reward.json ===
{
  "reward": 0.6798051660099893,
  "coverage": 0.7,
  "precision": 0.6666666666666666,
  ...
}
```

The script mirrors what Harbor does in containers — agent writes
`predictions.json` to its workspace, verifier reads it plus the trade-filtered
`gt.csv`, runs the LLM judge, and writes `reward.json` to `/logs/verifier`.

## Full Harbor flow

```bash
# Generate every (input, trade) task
python scripts/build-tasks.py

# Single trade:
harbor run -p tasks/<case>-drywall -a handoff -m anthropic/claude-opus-4-7

# Whole suite:
harbor run -p tasks/ -a handoff -m anthropic/claude-opus-4-7

# Aggregate the run's rewards into a leaderboard view
python metric.py -i <path-to-rewards.jsonl> -o leaderboard.json
cat leaderboard.json
```

Harbor concatenates each trial's `/logs/verifier/reward.json` into the JSONL
that `metric.py` consumes. The output JSON groups by trade, by model, by case,
and by `(model, trade)`.

## Viewing results in the leaderboard UI

`metric.py` is a quick text summary. To see your run in the read-only web
leaderboard, convert its rewards into a run manifest and start the viewer:

```bash
# From the repo root (not harbor/). Point at the run's rewards JSONL, or a
# directory of reward.json files (e.g. an offline run's output dir).
node scripts/harbor-to-runs.mjs <path-to-rewards.jsonl | dir>

# Start the viewer; filter the leaderboard by the "local-run" tag to find it.
npm install && npm run dev   # http://localhost:3000
```

See the [top-level README](../README.md) for the full run-it-yourself
walkthrough.

## Getting the cases

The benchmark's **10 PII-stripped blueprint cases** are shared on request —
email **[research@handoff.ai](mailto:research@handoff.ai)**. Each case arrives
as exactly the three files `build-tasks.py` consumes (`pdf.pdf` + `gt.csv` +
`metadata.json`); drop each one into its own `inputs/iN/` directory, then:

```bash
python scripts/build-tasks.py    # render pages + generate the task tree
```

Neither the blueprint PDFs nor the ground-truth CSVs are ever committed to
this repo — `inputs/` is gitignored.

## Adding a new blueprint

Each input lives in its own `inputs/iN/` directory. Three files are required:

```
inputs/i1/
  pdf.pdf            # the blueprint
  gt.csv             # ground truth — columns: Group, Item Title, Quantity, UoM, ...
  metadata.json      # {"caseId":"c1", "fileId":"<optional-record-id>", "pdfFile":"pdf.pdf", "gtFile":"gt.csv"}
```

`fileId` is record-keeping only (links back to the Handoff system's Trowel
file ID); it has no effect on the pipeline. The pipeline always renders pages
locally from `pdf.pdf`.

After adding the directory, re-run:

```bash
python scripts/build-tasks.py
```

That re-renders pages (idempotently, mtime-cached in `inputs/iN/pages/`) and
regenerates every task in `tasks/`.

## How scoring works

Scoring counts **primary-tier materials only** — the same policy used to produce Handoff's published numbers:

1. **Material filter** — GT rows with `Category` = labor / other are dropped
   (empty counts as material); predictions keep material rows only.
2. **Tier classification** — one LLM call per section (`TIER_MODEL`, default
   `gpt-5.4-2026-03-05`, temperature 0 — the exact prompt and settings behind
   the published numbers) splits items into PRIMARY (the trade's main materials) and
   SECONDARY (fasteners, accessories, consumables). Only PRIMARY items are
   judged and scored.
3. **Judge + aggregate**:

```
score = coverage^0.4 * precision_at_25^0.6
```

- **`coverage`** = (matched primary GT items) / (total primary GT items in trade)
- **`precision_at_25`** = share of scoreable matched comparisons within 25%
  quantity error
- A matched comparison whose UoMs the judge cannot reconcile
  (`abs_pct_error = null`) counts as a **coverage** error — its GT items are
  unmatched unless a scoreable comparison also covers them — and is excluded
  from the precision denominator.

Weighted toward precision because some GT line items aren't fully validated —
misses are partially forgivable (might be GT noise), wrong values on a matched
item are not. Source: [shared/scoring.py](shared/scoring.py),
[shared/judge.py](shared/judge.py), [shared/tiers.py](shared/tiers.py).

## Layout

```
harbor/
  pyproject.toml
  metric.py                    # JSONL in, JSON out — Harbor aggregator hook
  shared/                      # Pure-Python lib, vendored into every task
    prompts.py                 # SYSTEM_PROMPT + judge prompt
    schemas.py                 # pydantic ports of TS Zod schemas
    scoring.py                 # the score formula
    csv_utils.py               # GT CSV loader (with trade filter)
    pdf_to_images.py           # PyMuPDF -> PNGs at 150 DPI
    judge.py                   # LLM-as-judge (OpenAI), primary tier only
    tiers.py                   # primary/secondary tier classifier (OpenAI)
    models.py                  # model registry (key/provider/model_id/supports_vision)
    estimator.py               # model_key dispatch -> provider (vision) or describer (non-vision)
    describer.py               # Gemini page->text transcriber for non-vision models
    providers/
      _common.py               # extract_json / normalize_to_rows_envelope / parse_rows / base64
      anthropic_provider.py    # Claude vision via json_schema output
      openai_provider.py       # GPT vision via json_schema strict output
      google_provider.py       # Gemini vision via response_schema
      together_provider.py     # Together (OpenAI-compatible) via json_object
  agents/handoff/
    agent.py                   # Harbor BaseAgent class
    Dockerfile                 # optional shared base image
    run_inference.py           # script invoked inside the agent container
    verify.py                  # script invoked inside the verifier container
  inputs/
    i0/                        # one case per iN/ (cases on request — never committed)
      pdf.pdf
      gt.csv
      metadata.json
      pages/                   # cache, gitignored
  scripts/
    build-tasks.py             # render PDFs + generate tasks/
  tasks/                       # generated, gitignored
    bp2-concrete/
    bp2-doors/
    ...
    bp2-windows/
```

## What each script does

| Script | When it runs | What it reads | What it writes |
|---|---|---|---|
| `scripts/build-tasks.py` | Manually, once per `inputs/` change | `inputs/*/pdf.pdf`, `inputs/*/gt.csv`, `inputs/*/metadata.json` | `inputs/*/pages/*.png` (cache), `tasks/<id>/**/*` (full task tree) |
| `agents/handoff/run_inference.py` | Inside agent container | `/workspace/pages/*.png`, `/workspace/metadata.json` | `/workspace/predictions.json` |
| `agents/handoff/verify.py` | Inside verifier container | `/workspace/predictions.json`, `/verifier/gt.csv` | `/logs/verifier/reward.json`, `/logs/verifier/judge_result.json` |
| `metric.py` | Invoked by Harbor at end of job | A JSONL of all trial rewards | A single aggregated JSON |

## Provider coverage

| Provider | Vision support | Status in this port |
|---|---|---|
| Anthropic | yes | [providers/anthropic_provider.py](shared/providers/anthropic_provider.py) |
| OpenAI | yes | [providers/openai_provider.py](shared/providers/openai_provider.py) |
| Google (Gemini) | yes | [providers/google_provider.py](shared/providers/google_provider.py) |
| Together | no (current models) | [providers/together_provider.py](shared/providers/together_provider.py) — runs via the Gemini describer |

The registry ([shared/models.py](shared/models.py)) marks the three Together
models (GLM 5.1, DeepSeek V4 Pro, Kimi K2.6) as non-vision. For those,
[`shared/estimator.py`](shared/estimator.py) first runs the **Gemini describer**
([shared/describer.py](shared/describer.py)) once to transcribe the pages to
dense text, then sends that text — not images — to the Together model. The
describer needs `GOOGLE_API_KEY` and is overridable via `DESCRIBER_MODEL`.
Vision-capable models (all Anthropic, `openai/gpt-5.5`,
`google/gemini-3.1-pro-preview`) receive the page images directly.

Adding a provider is two steps: write `shared/providers/<name>_provider.py`
exposing `call(model, pages, trade) -> list[EstimateRow]`, then route to it
from [`shared/estimator.py`](shared/estimator.py).

## Troubleshooting

**`MODEL_KEY env var is required`** — pass `-m provider/model` on the Harbor
CLI, or export `MODEL_KEY` directly for offline runs.

**`OPENAI_API_KEY (or JUDGE_OPENAI_API_KEY) not set`** — the judge always uses
OpenAI; export the key in the same shell where you invoke `verify.py` or in
the task's `[verifier.env]` block.

**`anthropic.BadRequestError: image is too large`** — bump down DPI or the
long-edge cap in [`shared/pdf_to_images.py`](shared/pdf_to_images.py) and
re-run `build-tasks.py`.

**Empty `predictions.json` / agent returned no rows** — could mean the trade
has no items in this blueprint (verify against `inputs/iN/gt.csv` — does
`Group == "X"` have rows?) or the model hit token limits. Check the agent's
container log.

**`predictions.json not found` in verifier** — set `PREDICTION_PATHS` to a
colon-separated list of candidate locations. Useful for offline runs where
the path layout differs from the Docker layout.

## Sources

- [Harbor task tutorial](https://www.harborframework.com/docs/tasks/task-tutorial)
- [`examples/tasks/describe-image`](https://github.com/harbor-framework/harbor/tree/main/examples/tasks/describe-image) — vision input pattern
- [`examples/tasks/llm-judge-example`](https://github.com/harbor-framework/harbor/tree/main/examples/tasks/llm-judge-example) — LLM-as-judge in `tests/`
- [`examples/tasks/separate-verifier-environment`](https://github.com/harbor-framework/harbor/tree/main/examples/tasks/separate-verifier-environment) — hiding GT from agent
