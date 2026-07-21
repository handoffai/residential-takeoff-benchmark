<p align="center">
  <img src="docs/images/cover.png" alt="AI Takeoffs Benchmark — how close can a frontier LLM get to a real construction estimate?" width="100%">
</p>

<br>

<p align="center">
  <a href="https://www.handoff.ai/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/badge-built-by-dark.svg"><img src="docs/images/badge-built-by.svg" alt="Built by Handoff" height="22"></picture></a>
  <a href="https://www.handoff.ai/tech/h1-model-release"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/badge-report-dark.svg"><img src="docs/images/badge-report.svg" alt="Technical report" height="22"></picture></a>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/badge-runner-dark.svg"><img src="docs/images/badge-runner.svg" alt="Runner: Harbor" height="22"></picture>
</p>

<p align="center">
  <b><a href="https://www.handoff.ai/">Website</a> &nbsp;·&nbsp; <a href="https://www.handoff.ai/tech/h1-model-release">Technical report</a> &nbsp;·&nbsp; <a href="https://app.handoff.ai/sign-up/">Try Handoff</a></b>
</p>

<br><br>

## Can a frontier LLM read a blueprint like an estimator?

Give a model a **raw blueprint PDF** and ask it to do what a residential estimator does: pull out every material and labor line and turn it into a priced **takeoff**. This is the benchmark Handoff uses to measure exactly how close today's frontier models get — and how far our production agent is ahead.

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/leaderboard-dark.svg">
    <img src="docs/images/leaderboard.svg" alt="Takeoff accuracy leaderboard — handoff-h1 leads at 81.6%; every other model shown in gray" width="100%">
  </picture>
</p>

<p align="center">
  <sub><b>Mean takeoff score across the 10-case suite.</b> Full per-trade numbers live in the <a href="https://www.handoff.ai/tech/h1-model-release">technical report</a>.</sub>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/trade-breakdown-dark.svg">
    <img src="docs/images/trade-breakdown.svg" alt="Model by trade score heatmap. Handoff-H1 is highlighted in green and the human estimator in a strong neutral tone; every other model fades to a soft monochrome heat scale where higher scores read brighter" width="100%">
  </picture>
</p>

<p align="center">
  <sub><b>Score by trade.</b> Per trade, the better of <b>Handoff-H1</b> and the human estimator is ringed; where Handoff cedes, its cell fades so the human's win stands out. Other models sit on a soft heat scale.</sub>
</p>

<br>

Each task is one **(blueprint, trade)** pair. A model sees the plan-set page images and extracts every line item for one trade (Concrete, Framing, Roofing, …). Scoring counts the trade's **primary materials** only — an LLM classifier drops secondary items (fasteners, accessories, consumables) from both sides, then an LLM judge matches what's left against the ground-truth line list:

```
score = coverage^0.4 · precision_at_25^0.6
```

- **coverage** — the share of primary ground-truth items the model found.
- **precision@25** — of the items it matched, the share whose quantity lands within 25% of ground truth.

The suite runs on **10 real residential blueprint cases** — PII-stripped, shared **on request** at **[research@handoff.ai](mailto:research@handoff.ai)**. No blueprints, no ground truth, and no run data are committed to this repo: what ships is the **benchmark runner** and a **read-only viewer**, so you can run any model and see exactly where it lands. Handoff's published numbers live in the [technical report](https://www.handoff.ai/tech/h1-model-release).

> [!NOTE]
> The 10-case suite spans roughly **100 pages of blueprint PDF** and more than **1,300 ground-truth takeoff tasks** to identify and quantify.

<br>

| | |
|---|---|
| **Harbor benchmark** — the runner. Renders PDFs → page images, calls the model, judges the output. This is how you generate results. → [`harbor/`](harbor/) | **Leaderboard viewer** — a read-only web app: leaderboard, charts, per-trade heatmap, past runs. This is how you *see* results. → [`src/`](src/) |

<br>

> The viewer is **read-only** — it never runs the benchmark. You run it with Harbor, convert the output, and the viewer picks it up. Everything below is wrapped in a `Makefile`: run **`make`** for the menu.

<br><br>

## 1 · Start the viewer

No API keys — the viewer is a local, read-only window onto your own runs.

```bash
npm install
npm run dev          # http://localhost:3000  (Node ≥ 20.19)
```

The leaderboard starts empty on purpose: **no run data ships with this repo.** Run the benchmark (next section), convert the rewards, and every run appears under **Past runs** — check the boxes to choose what feeds the leaderboard, and toggle **Generate charts** and **Trade breakdown**.

The bar to beat is **`handoff/handoff-h1`** — Handoff's production estimating agent. Its published numbers, alongside the frontier single-shot models (Claude, GPT, Gemini, and open models), live in the [technical report](https://www.handoff.ai/tech/h1-model-release).

<br><br>

## 2 · Run the benchmark yourself

The benchmark runs in the [Harbor](https://www.harborframework.com) harness. Full details are in **[`harbor/README.md`](harbor/README.md)**; the short version:

<br>

**Get the cases.** The benchmark evaluates **10 PII-stripped blueprint cases**, shared on request — email **[research@handoff.ai](mailto:research@handoff.ai)**. Neither the blueprint PDFs nor the ground-truth CSVs are committed to this repo. Drop each case you receive into its own `harbor/inputs/iN/` as `pdf.pdf` + `gt.csv` + `metadata.json` — see [`harbor/README.md`](harbor/README.md) → *Adding a blueprint*.

**Set up + keys.** Python 3.11+ and [`uv`](https://docs.astral.sh/uv/). Only the provider you run is required; `OPENAI_API_KEY` always powers the judge and the tier classifier.

```bash
cd harbor
uv sync
export OPENAI_API_KEY=...        # judge + tier classifier (always)
export ANTHROPIC_API_KEY=...     # + the provider(s) you'll run

python scripts/build-tasks.py                                   # render pages → one task per trade
harbor run -p tasks/ -a handoff -m anthropic/claude-opus-4-7    # sweep every trade (swap -m for any model)
```

Any model in the registry works — `openai/gpt-5.5`, `google/gemini-3.1-pro-preview`, `anthropic/claude-haiku-4-5`, or a Together model like `together/zai-org/GLM-5.1` (text-only models are auto-fed a Gemini page description, so those need `GOOGLE_API_KEY`). No Docker? Use `harbor/scripts/run-offline.sh <task> <model>` for a single task.

**See your run on the leaderboard.**

```bash
node scripts/harbor-to-runs.mjs <path-to-rewards.jsonl | dir>   # → runs/, tagged "local-run"
npm run dev                                                      # filter the leaderboard by "local-run"
```

Your run lands in [`runs/`](runs/) tagged `local-run` — yours to clear anytime, and never committed.

<br><br>

## Technical report

📄 **Read the technical report:** [handoff.ai/tech/h1-model-release](https://www.handoff.ai/tech/h1-model-release) — the full methodology, the judging protocol, and Handoff's published numbers.

<br><br>

## Repo layout

```
residential-takeoff-benchmark/
  harbor/                 # the benchmark runner (Harbor port) — see harbor/README.md
    shared/               # providers, prompts, schemas, scoring, judge
    agents/handoff/       # agent (inference) + verifier (judge)
    scripts/build-tasks.py
    inputs/               # your case set goes here (on request — never committed)
  src/                    # read-only leaderboard viewer (Next.js)
    app/api/runs/         # serves runs/ + baseline/ to the UI
  runs/                   # your converted Harbor runs land here (never committed)
  scripts/harbor-to-runs.mjs   # Harbor rewards → a UI run (the bridge)
  docs/images/            # cover, badges, charts, logos
```

Run `make` for all the shortcuts (`make viewer`, `make tasks`, `make run MODEL=…`, `make convert REWARDS=…`).

<br><br>

<p align="center">
  <b>Built by <a href="https://www.handoff.ai/">Handoff</a></b>, the AI teammate built for residential construction.<br>
  <sub>
    <a href="https://www.handoff.ai/">Website</a> ·
    <a href="https://app.handoff.ai/sign-up/">Try Handoff</a> ·
    <a href="https://www.handoff.ai/blog">Blog</a>
  </sub>
</p>

<br>

<p align="center">
  <a href="https://www.handoff.ai/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" alt="Handoff" width="176">
  </picture></a>
</p>
