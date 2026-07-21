import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import {
  canonicalTrade,
  emptyTradeCounts,
  MAJOR_TRADES,
  type MajorTrade,
  type TradeCounts,
} from "@/lib/trades";

export const runtime = "nodejs";

// runs/ holds the end user's own converted Harbor runs (populated by
// scripts/harbor-to-runs.mjs). baseline/ holds frozen baseline manifests —
// it lives outside runs/ so clearing runs/ can't remove it. Both dirs are
// scanned and merged below; neither ships with data in the public repo.
const RUNS_DIR = path.join(process.cwd(), "runs");
const BASELINE_DIR = path.join(process.cwd(), "baseline");

// Shape of a judge section as persisted in manifest.json (the fields we read).
type ManifestJudgeSection = {
  section?: string;
  gtCount?: number;
  unmatchedGtIndices?: number[];
  matched?: Array<{ abs_pct_error?: number | null }>;
};

// Fold a model's judge sections into per-major-trade counts. Several sections
// can map to one trade (e.g. "Windows" + "Doors"), so we accumulate counts.
function tradeCountsFromSections(
  sections: ManifestJudgeSection[],
): Array<{ trade: MajorTrade } & TradeCounts> {
  const acc = new Map<MajorTrade, TradeCounts>();
  for (const s of sections) {
    if (!s || typeof s.section !== "string") continue;
    const trade = canonicalTrade(s.section);
    if (!trade) continue;
    const entry = acc.get(trade) ?? emptyTradeCounts();
    const gtCount = typeof s.gtCount === "number" ? s.gtCount : 0;
    const unmatched = Array.isArray(s.unmatchedGtIndices) ? s.unmatchedGtIndices.length : 0;
    const matched = Array.isArray(s.matched) ? s.matched : [];
    entry.gt += gtCount;
    entry.matchedGt += Math.max(0, gtCount - unmatched);
    entry.comparisons += matched.length;
    entry.within25 += matched.filter(
      (c) => typeof c?.abs_pct_error === "number" && c.abs_pct_error <= 25,
    ).length;
    acc.set(trade, entry);
  }
  return Array.from(acc.entries()).map(([trade, counts]) => ({ trade, ...counts }));
}

const MAJOR_TRADE_SET = new Set<string>(MAJOR_TRADES);

// A manifest may carry precomputed per-trade counts directly on a model entry
// (synthetic runs like Handoff H1, which have no judge.sections to derive from).
// We validate the shape and keep only canonical major trades. `within25` is
// allowed to be fractional — it's a count that may carry a preserved rate
// (rate × comparisons) so precision stays exact when pooled across runs.
function directTradeCounts(
  raw: unknown,
): Array<{ trade: MajorTrade } & TradeCounts> {
  if (!Array.isArray(raw)) return [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const out: Array<{ trade: MajorTrade } & TradeCounts> = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const trade = (t as { trade?: unknown }).trade;
    if (typeof trade !== "string" || !MAJOR_TRADE_SET.has(trade)) continue;
    const r = t as Record<string, unknown>;
    out.push({
      trade: trade as MajorTrade,
      gt: num(r.gt),
      matchedGt: num(r.matchedGt),
      comparisons: num(r.comparisons),
      within25: num(r.within25),
    });
  }
  return out;
}

export type RunSummary = {
  runId: string;
  startedAt: string | null;
  fileId: string | null;
  gtFilename: string | null;
  gtRowCount: number | null;
  chunkCount: number | null;
  pages: number | null;
  modelKeys: string[];
  bestScore: number | null;
  totalDurationMs: number | null;
  tags: string[];
  // Per-model judge metrics for leaderboard aggregation. `null` entries are
  // models that ran without judge data (older runs, errored runs).
  models: Array<{
    modelKey: string;
    score: number | null;
    coverage: number | null;
    precision: number | null;
    // Per-major-trade raw counts (from the judge's per-section breakdown).
    // Empty for runs without per-section judge data (e.g. Handoff H1).
    trades: Array<{ trade: MajorTrade } & TradeCounts>;
  }>;
};

async function scanDir(dir: string): Promise<RunSummary[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }

  const runs: RunSummary[] = [];
  for (const name of entries) {
    const manifestPath = path.join(dir, name, "manifest.json");
    try {
      const raw = await fs.readFile(manifestPath, "utf8");
      const m = JSON.parse(raw);
      // Best score per run = max F1 across that run's models. Falls back to judge
      // coverage (older runs without `score`), then to deterministic coverage
      // (pre-judge runs) so the column never goes blank on old data.
      const judgeScores: number[] = (m.perModel ?? [])
        .map(
          (p: { judge?: { metrics?: { score?: number; coverage?: number } } }) =>
            p?.judge?.metrics?.score ?? p?.judge?.metrics?.coverage,
        )
        .filter((v: unknown): v is number => typeof v === "number");
      const deterministicCoverages: number[] = (m.perModel ?? [])
        .map((p: { metrics?: { coverage?: number } }) => p?.metrics?.coverage)
        .filter((v: unknown): v is number => typeof v === "number");
      const scores = judgeScores.length > 0 ? judgeScores : deterministicCoverages;
      const durations: number[] = (m.perModel ?? [])
        .map((p: { durationMs?: number }) => p?.durationMs)
        .filter((v: unknown): v is number => typeof v === "number");
      type PerModelManifest = {
        modelKey?: string;
        trades?: unknown; // precomputed per-trade counts (synthetic runs, e.g. H1)
        judge?: {
          metrics?: { score?: number; coverage?: number; precisionAt25?: number };
          sections?: ManifestJudgeSection[];
        };
      };
      const models: RunSummary["models"] = (m.perModel ?? []).map((p: PerModelManifest) => {
        // Prefer precomputed trades; otherwise derive from the judge's sections.
        const direct = directTradeCounts(p?.trades);
        const trades =
          direct.length > 0
            ? direct
            : Array.isArray(p?.judge?.sections)
              ? tradeCountsFromSections(p.judge.sections)
              : [];
        return {
          modelKey: p?.modelKey ?? "",
          score: typeof p?.judge?.metrics?.score === "number" ? p.judge.metrics.score : null,
          coverage:
            typeof p?.judge?.metrics?.coverage === "number" ? p.judge.metrics.coverage : null,
          precision:
            typeof p?.judge?.metrics?.precisionAt25 === "number"
              ? p.judge.metrics.precisionAt25
              : null,
          trades,
        };
      });
      runs.push({
        runId: m.runId ?? name,
        startedAt: m.startedAt ?? null,
        fileId: typeof m.fileId === "string" ? m.fileId : null,
        gtFilename: m.gtFilename ?? null,
        gtRowCount: typeof m.gtRowCount === "number" ? m.gtRowCount : null,
        chunkCount: typeof m.chunkCount === "number" ? m.chunkCount : null,
        pages: typeof m.pages === "number" ? m.pages : null,
        modelKeys: Array.isArray(m.modelKeys) ? m.modelKeys : [],
        bestScore: scores.length > 0 ? Math.max(...scores) : null,
        totalDurationMs: durations.length > 0 ? Math.max(...durations) : null,
        tags: Array.isArray(m.tags) ? m.tags.filter((t: unknown): t is string => typeof t === "string") : [],
        models,
      });
    } catch {
      // Skip directories with no/malformed manifest
    }
  }

  return runs;
}

export async function GET() {
  // Merge the immutable published baseline with the user's own converted runs.
  // Baseline wins on a runId collision so a stray copy in runs/ can't
  // double-count or shadow it. A missing dir is tolerated (scanDir returns []).
  const [baseline, userRuns] = await Promise.all([
    scanDir(BASELINE_DIR),
    scanDir(RUNS_DIR),
  ]);
  const byId = new Map<string, RunSummary>();
  for (const r of userRuns) byId.set(r.runId, r);
  for (const r of baseline) byId.set(r.runId, r);
  const runs = Array.from(byId.values());

  runs.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
  return NextResponse.json({ runs });
}
