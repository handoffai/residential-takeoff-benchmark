#!/usr/bin/env node
// Convert a Harbor run's rewards into UI run manifests under runs/.
//
// Harbor's verifier writes one reward.json per (case, trade, model) trial:
//   { reward, coverage, precision, matched, total_gt, total_pred,
//     trade, caseId, fileId, model, judge_model }
// (matched is the judge's matched-COMPARISON count, not matched-GT; coverage is
// matched_gt/total_gt, so matched_gt = round(coverage * total_gt).)
//
// The leaderboard UI reads runs/<id>/manifest.json with camelCase
// judge.metrics.{score,coverage,precisionAt25} + a per-major-trade trades[].
// This script does that remap: it groups trials by case, then by model, pools
// the metrics, folds trades through canonicalTrade, and writes one compact
// manifest per case — the same shape scripts/freeze-baseline.mjs produces for
// the baseline, so user runs pool identically alongside it.
//
// User runs are tagged "local-run" (NOT "composite-leaderboard-v1") so they stay
// distinct from the published baseline in the tag filter.
//
// Usage:
//   node scripts/harbor-to-runs.mjs <rewards.jsonl | dir-of-reward.json> [--tag <tag>]
//
//   # JSONL  — Harbor concatenates each trial's /logs/verifier/reward.json:
//   node scripts/harbor-to-runs.mjs rewards.jsonl
//   # Directory — e.g. offline runs that each drop a reward.json:
//   node scripts/harbor-to-runs.mjs ./out --tag my-experiment

import fs from "node:fs/promises";
import path from "node:path";
import url from "node:url";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const RUNS_DIR = path.join(ROOT_DIR, "runs");

// Keep in lockstep with src/lib/scoring.ts.
const COVERAGE_WEIGHT = 0.4;
const PRECISION_WEIGHT = 0.6;
function computeScore(coverage, precision) {
  if (coverage <= 0 || precision <= 0) return 0;
  return Math.pow(coverage, COVERAGE_WEIGHT) * Math.pow(precision, PRECISION_WEIGHT);
}

// Keep in lockstep with src/lib/trades.ts (MAJOR_TRADES + canonicalTrade).
const MAJOR_TRADES = [
  "Concrete", "Framing", "Roofing", "Siding", "Insulation", "Drywall",
  "Windows & Doors", "Painting", "Flooring", "Plumbing", "Electrical", "HVAC",
];
const MAJOR_TRADE_SET = new Set(MAJOR_TRADES);
const TRADE_KEYWORDS = [
  ["Concrete", ["concrete", "foundation", "footing", "masonry", "cmu"]],
  ["Framing", ["framing", "frame", "sheathing", "rough carpentry"]],
  ["Roofing", ["roof"]],
  ["Siding", ["siding", "exterior finish"]],
  ["Insulation", ["insulation"]],
  ["Drywall", ["drywall", "gypsum", "sheetrock"]],
  ["Windows & Doors", ["window", "door"]],
  ["Painting", ["paint"]],
  ["Flooring", ["floor", "tile", "carpet"]],
  ["Plumbing", ["plumb"]],
  ["Electrical", ["electric"]],
  ["HVAC", ["hvac", "mechanical", "heating", "cooling", "air conditioning"]],
];
function canonicalTrade(section) {
  const s = String(section).toLowerCase();
  for (const [trade, keywords] of TRADE_KEYWORDS) {
    if (keywords.some((k) => s.includes(k))) return trade;
  }
  return null;
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

// ---- input loading -------------------------------------------------------

async function collectRewardFiles(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await collectRewardFiles(p)));
    else if (e.name === "reward.json") out.push(p);
  }
  return out;
}

async function loadRewards(inputPath) {
  const abs = path.resolve(inputPath);
  const stat = await fs.stat(abs);
  const rows = [];
  if (stat.isDirectory()) {
    for (const f of await collectRewardFiles(abs)) {
      try {
        rows.push(JSON.parse(await fs.readFile(f, "utf8")));
      } catch {
        console.warn(`  ! skipped unreadable ${path.relative(abs, f)}`);
      }
    }
  } else {
    const text = await fs.readFile(abs, "utf8");
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        rows.push(JSON.parse(t));
      } catch {
        console.warn(`  ! skipped malformed JSONL line`);
      }
    }
  }
  // Drop rows that didn't score (no reward, or the verifier recorded an error).
  return rows.filter((d) => d && typeof d.reward === "number" && !d.error);
}

// ---- aggregation ---------------------------------------------------------

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// Build one perModel entry from this model's trials within a single case.
// judge.metrics is pooled over ALL trials (matching the baseline's full-judge
// overall metrics); trades[] folds only the canonical major trades (matching
// tradeCountsFromSections, which drops Trim/Cabinets/etc.).
function buildPerModel(modelKey, trials, judgeModel) {
  let gtAll = 0, matchedGtAll = 0, compAll = 0, within25All = 0;
  const byTrade = new Map();
  for (const t of trials) {
    const totalGt = num(t.total_gt);
    const cov = num(t.coverage);
    const prec = num(t.precision);
    const comparisons = num(t.matched); // judge matched-comparison count
    const matchedGt = Math.round(cov * totalGt); // coverage = matched_gt / total_gt
    const within25 = comparisons * prec; // precision = within25 / comparisons
    gtAll += totalGt;
    matchedGtAll += matchedGt;
    compAll += comparisons;
    within25All += within25;

    const trade = canonicalTrade(t.trade);
    if (!trade || !MAJOR_TRADE_SET.has(trade)) continue;
    const e = byTrade.get(trade) ?? { gt: 0, matchedGt: 0, comparisons: 0, within25: 0 };
    e.gt += totalGt;
    e.matchedGt += matchedGt;
    e.comparisons += comparisons;
    e.within25 += within25;
    byTrade.set(trade, e);
  }
  const coverage = gtAll > 0 ? matchedGtAll / gtAll : 0;
  const precisionAt25 = compAll > 0 ? within25All / compAll : 0;
  const trades = Array.from(byTrade.entries())
    .filter(([, c]) => c.gt > 0)
    .map(([trade, c]) => ({ trade, ...c }));
  const out = {
    modelKey,
    judge: {
      judgeModel: judgeModel ?? "external",
      metrics: {
        score: computeScore(coverage, precisionAt25),
        coverage,
        precisionAt25,
      },
    },
  };
  if (trades.length > 0) out.trades = trades;
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const tagIdx = argv.indexOf("--tag");
  const tag = tagIdx >= 0 ? argv[tagIdx + 1] : "local-run";
  const inputPath = argv.find((a, i) => !a.startsWith("--") && i !== tagIdx + 1);
  if (!inputPath) {
    console.error("Usage: node scripts/harbor-to-runs.mjs <rewards.jsonl | dir> [--tag <tag>]");
    process.exit(1);
  }

  const rewards = await loadRewards(inputPath);
  if (rewards.length === 0) {
    console.error(`No scored reward rows found in ${inputPath}.`);
    process.exit(1);
  }

  // Group: caseId -> model -> trials[]
  const byCase = new Map();
  for (const r of rewards) {
    const caseId = r.caseId ?? "unknown";
    const model = r.model ?? "unknown/model";
    if (!byCase.has(caseId)) byCase.set(caseId, new Map());
    const byModel = byCase.get(caseId);
    if (!byModel.has(model)) byModel.set(model, []);
    byModel.get(model).push(r);
  }

  // A single wall-clock stamp for this invocation (filesystem-safe).
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let written = 0;

  for (const [caseId, byModel] of byCase) {
    const fileId = [...byModel.values()].flat().find((r) => r.fileId)?.fileId ?? null;
    // Per-case total GT = sum of each distinct trade's total_gt (consistent
    // across models, so take any one value per trade).
    const gtByTrade = new Map();
    for (const trials of byModel.values()) {
      for (const t of trials) if (!gtByTrade.has(t.trade)) gtByTrade.set(t.trade, num(t.total_gt));
    }
    const gtRowCount = [...gtByTrade.values()].reduce((a, b) => a + b, 0) || null;

    const perModel = [...byModel.entries()].map(([model, trials]) =>
      buildPerModel(model, trials, trials.find((t) => t.judge_model)?.judge_model),
    );

    const runId = `local-${slug(caseId)}-${stamp}`;
    const manifest = {
      runId,
      startedAt: new Date().toISOString(),
      fileId,
      gtFilename: `${caseId} (harbor)`,
      gtRowCount,
      chunkCount: null,
      pages: null,
      tags: [tag],
      modelKeys: [...byModel.keys()],
      perModel,
    };

    const outDir = path.join(RUNS_DIR, runId);
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

    const best = Math.max(...perModel.map((p) => p.judge.metrics.score ?? 0));
    console.log(
      `  ${runId}  models=${perModel.length}  best=${(best * 100).toFixed(1)}%  tag=${tag}`,
    );
    written++;
  }

  console.log(`\nWrote ${written} run(s) under runs/. Open the UI (npm run dev) and filter by the "${tag}" tag.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
