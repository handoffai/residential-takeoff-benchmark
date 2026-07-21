#!/usr/bin/env node
// Backfill the headline `score` on every runs/<id>/manifest.json and per-model
// JSON file using the current formula in src/lib/scoring.ts:
//
//   score = coverage^0.4 * precisionAt25^0.6   (weighted geometric mean)
//
// Precision weighted 60%, coverage 40% — the GT is not fully validated, so
// misses are partially forgiven. Returns 0 if either input is 0.
//
// Idempotent. Prints before/after for every model.
//
// Usage:  node scripts/backfill-scores.mjs

import fs from "node:fs/promises";
import path from "node:path";
import url from "node:url";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const RUNS_DIR = path.resolve(__dirname, "..", "runs");

// Keep these in lockstep with src/lib/scoring.ts. (Importing the .ts module
// from a plain .mjs script would need a TS loader; the duplication is trivial
// and the file has a comment pointing back here.)
const COVERAGE_WEIGHT = 0.4;
const PRECISION_WEIGHT = 0.6;

function computeScore(coverage, precision) {
  if (typeof coverage !== "number" || typeof precision !== "number") return null;
  if (coverage <= 0 || precision <= 0) return 0;
  return Math.pow(coverage, COVERAGE_WEIGHT) * Math.pow(precision, PRECISION_WEIGHT);
}

function injectScore(metrics) {
  if (!metrics || typeof metrics !== "object") return { changed: false };
  const cov = metrics.coverage;
  const prec = metrics.precisionAt25;
  if (typeof cov !== "number" || typeof prec !== "number") return { changed: false };
  const newScore = computeScore(cov, prec);
  if (newScore === null) return { changed: false };
  const existing = typeof metrics.score === "number" ? metrics.score : null;
  if (existing !== null && Math.abs(existing - newScore) < 1e-9) {
    return { changed: false, before: existing, after: newScore };
  }
  metrics.score = newScore;
  return { changed: true, before: existing, after: newScore };
}

function safeFilename(s) {
  return s.replace(/[^a-zA-Z0-9.-]+/g, "_");
}

async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function writeJson(filePath, value) {
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

function fmtPct(v) {
  return typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "—";
}

async function main() {
  let entries;
  try {
    entries = await fs.readdir(RUNS_DIR);
  } catch {
    console.error(`runs/ not found at ${RUNS_DIR}`);
    process.exit(1);
  }

  let runsScanned = 0;
  let runsUpdated = 0;
  let modelsUpdated = 0;
  let modelsSkippedNoJudge = 0;
  let modelsAlreadyCorrect = 0;
  const scoresByRun = [];

  for (const name of entries) {
    const runDir = path.join(RUNS_DIR, name);
    const manifestPath = path.join(runDir, "manifest.json");
    let manifest;
    try {
      manifest = await readJson(manifestPath);
    } catch {
      continue;
    }
    runsScanned++;
    let manifestDirty = false;
    const runScores = [];

    for (const perModel of manifest.perModel ?? []) {
      const j = perModel?.judge;
      if (!j || !j.metrics) {
        modelsSkippedNoJudge++;
        continue;
      }
      const result = injectScore(j.metrics);
      if (result.changed) {
        manifestDirty = true;
        modelsUpdated++;
      } else if (typeof j.metrics.score === "number") {
        modelsAlreadyCorrect++;
      }
      runScores.push({
        model: perModel.modelKey,
        before: result.before ?? j.metrics.score,
        after: j.metrics.score,
        coverage: j.metrics.coverage,
        precision: j.metrics.precisionAt25,
      });

      if (perModel.modelKey) {
        const perModelPath = path.join(runDir, safeFilename(perModel.modelKey) + ".json");
        try {
          const perModelData = await readJson(perModelPath);
          if (perModelData?.judge?.metrics) {
            const fileResult = injectScore(perModelData.judge.metrics);
            if (fileResult.changed) {
              await writeJson(perModelPath, perModelData);
            }
          }
        } catch {
          // missing per-model file is fine
        }
      }
    }

    if (manifestDirty) {
      runsUpdated++;
      await writeJson(manifestPath, manifest);
    }
    if (runScores.length > 0) {
      scoresByRun.push({
        runId: manifest.runId ?? name,
        startedAt: manifest.startedAt ?? null,
        fileId: manifest.fileId ?? null,
        scores: runScores,
      });
    }
  }

  console.log("");
  console.log(`runs scanned:                 ${runsScanned}`);
  console.log(`runs updated (manifest):      ${runsUpdated}`);
  console.log(`models rewritten:             ${modelsUpdated}`);
  console.log(`models already correct:       ${modelsAlreadyCorrect}`);
  console.log(`models skipped (no judge):    ${modelsSkippedNoJudge}`);

  console.log("\nscore by run (newest first):  [old score → cov^0.4·prec^0.6]");
  scoresByRun
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))
    .forEach((r) => {
      const tag = r.fileId ? r.fileId.slice(0, 8) : "—";
      console.log(`\n  run ${r.runId.slice(-14)}  file=${tag}`);
      r.scores
        .sort((a, b) => (b.after ?? 0) - (a.after ?? 0))
        .forEach((s) => {
          const modelShort = s.model.split("/").slice(-1)[0];
          const beforeStr = fmtPct(s.before);
          const afterStr = fmtPct(s.after);
          const delta =
            typeof s.before === "number" && typeof s.after === "number"
              ? `Δ${((s.after - s.before) * 100).toFixed(1)}pp`
              : "";
          console.log(
            `    ${modelShort.padEnd(36)}  cov=${fmtPct(s.coverage).padStart(6)}  prec=${fmtPct(s.precision).padStart(6)}  ${beforeStr.padStart(6)} → ${afterStr.padStart(6)}  ${delta}`,
          );
        });
    });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
