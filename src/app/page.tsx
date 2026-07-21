"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { computeScore } from "@/lib/scoring";
import { MAJOR_TRADES, emptyTradeCounts, type MajorTrade, type TradeCounts } from "@/lib/trades";
import {
  heatColor,
  heatTextColor,
  colorForModel,
  isH1,
  SERIES,
  H1,
  TOKENS,
} from "@/lib/palette";
import { MOTION, EASE } from "@/lib/vizTokens";
import { BarValue } from "@/lib/vizHooks";
import { ChartCard } from "@/components/AnimatedCharts";
import { buildHeatmapSvg, buildHeatmapCsv, type HeatmapSpec } from "@/lib/chartExport";

type RunSummary = {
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
  models: Array<{
    modelKey: string;
    score: number | null;
    coverage: number | null;
    precision: number | null;
    trades: Array<{ trade: MajorTrade } & TradeCounts>;
  }>;
};

type LeaderboardRow = {
  modelKey: string;
  n: number;
  meanScore: number;
  meanCoverage: number | null;
  meanPrecision: number | null;
  bestScore: number;
};

function aggregateLeaderboard(
  runs: RunSummary[],
  selected: Set<string>,
): LeaderboardRow[] {
  const byModel = new Map<
    string,
    { scores: number[]; coverages: number[]; precisions: number[] }
  >();
  for (const run of runs) {
    if (!selected.has(run.runId)) continue;
    for (const m of run.models) {
      if (m.score == null) continue;
      let entry = byModel.get(m.modelKey);
      if (!entry) {
        entry = { scores: [], coverages: [], precisions: [] };
        byModel.set(m.modelKey, entry);
      }
      entry.scores.push(m.score);
      if (m.coverage != null) entry.coverages.push(m.coverage);
      if (m.precision != null) entry.precisions.push(m.precision);
    }
  }
  const mean = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  return Array.from(byModel.entries())
    .map(([modelKey, { scores, coverages, precisions }]) => ({
      modelKey,
      n: scores.length,
      meanScore: scores.reduce((a, b) => a + b, 0) / scores.length,
      meanCoverage: mean(coverages),
      meanPrecision: mean(precisions),
      bestScore: Math.max(...scores),
    }))
    .sort((a, b) => b.meanScore - a.meanScore);
}

type TradeMetric = "score" | "coverage" | "precision";

type TradeCell = {
  score: number;
  coverage: number;
  precision: number;
  gt: number; // total GT items behind this cell (for the tooltip / weighting)
};

type TradeBreakdownModel = {
  modelKey: string;
  hasData: boolean; // false for models with no per-trade judge data (e.g. H1)
  cells: Partial<Record<MajorTrade, TradeCell>>;
};

// Aggregate per-(model, trade) metrics across the selected runs. Counts are
// summed first (across the sections folding into a trade and across runs), then
// coverage / precision / score are computed once at the end — so a trade with
// many GT items in one run isn't washed out by a thin run.
function aggregateTradeBreakdown(
  runs: RunSummary[],
  selected: Set<string>,
  modelOrder: string[],
): TradeBreakdownModel[] {
  const byModel = new Map<string, Map<MajorTrade, TradeCounts>>();
  const seenModel = new Set<string>();
  for (const run of runs) {
    if (!selected.has(run.runId)) continue;
    for (const m of run.models) {
      // A model is "present" once it appears in any selected scored run.
      if (m.score != null) seenModel.add(m.modelKey);
      if (!m.trades || m.trades.length === 0) continue;
      let perTrade = byModel.get(m.modelKey);
      if (!perTrade) {
        perTrade = new Map();
        byModel.set(m.modelKey, perTrade);
      }
      for (const t of m.trades) {
        const entry = perTrade.get(t.trade) ?? emptyTradeCounts();
        entry.gt += t.gt;
        entry.matchedGt += t.matchedGt;
        entry.comparisons += t.comparisons;
        entry.within25 += t.within25;
        perTrade.set(t.trade, entry);
      }
    }
  }

  // Column order follows the leaderboard; append any present-but-unordered keys.
  const ordered = [...modelOrder, ...Array.from(seenModel).filter((k) => !modelOrder.includes(k))];
  return ordered
    .filter((k) => seenModel.has(k))
    .map((modelKey) => {
      const perTrade = byModel.get(modelKey);
      const cells: Partial<Record<MajorTrade, TradeCell>> = {};
      if (perTrade) {
        for (const [trade, c] of perTrade.entries()) {
          if (c.gt === 0) continue; // trade absent from this model's GT — no coverage axis
          const coverage = c.matchedGt / c.gt;
          const precision = c.comparisons > 0 ? c.within25 / c.comparisons : 0;
          cells[trade] = {
            coverage,
            precision,
            score: computeScore(coverage, precision),
            gt: c.gt,
          };
        }
      }
      return { modelKey, hasData: Object.keys(cells).length > 0, cells };
    });
}

// heatColor / heatTextColor now come from src/lib/palette.ts (single source of
// truth shared with the Remotion video).

// Trades intentionally excluded from the heatmap — too little/no ground truth
// in these benchmark files to be a meaningful head-to-head.
const HIDDEN_TRADES = new Set<MajorTrade>(["Painting"]);

function TradeBreakdownHeatmap({
  breakdown,
  metric,
  revealed = true,
  reduced = false,
}: {
  breakdown: TradeBreakdownModel[];
  metric: TradeMetric;
  revealed?: boolean;
  reduced?: boolean;
}) {
  if (breakdown.length === 0) return null;
  const valueOf = (cell: TradeCell) =>
    metric === "score" ? cell.score : metric === "coverage" ? cell.coverage : cell.precision;
  // Only show trades that actually have ground-truth coverage in the current
  // selection. A trade is hidden when no displayed model matched any GT item in
  // it — i.e. trades absent from the GT (no cell) or present only as a stray
  // unmatched item (coverage 0). Stays dynamic: a trade reappears once a
  // displayed model has real coverage for it.
  const visibleTrades = MAJOR_TRADES.filter(
    (trade) =>
      !HIDDEN_TRADES.has(trade) &&
      breakdown.some((m) => {
        const cell = m.cells[trade];
        return cell != null && cell.coverage > 0;
      }),
  );
  if (visibleTrades.length === 0) return null;
  // Best model per trade (among models that have a cell for it) → highlighted.
  const bestByTrade = new Map<MajorTrade, string>();
  for (const trade of visibleTrades) {
    let best: { key: string; v: number } | null = null;
    for (const m of breakdown) {
      const cell = m.cells[trade];
      if (!cell) continue;
      const v = valueOf(cell);
      if (!best || v > best.v) best = { key: m.modelKey, v };
    }
    if (best) bestByTrade.set(trade, best.key);
  }
  const SQUARE = 42; // px — fixed cell size so heatmap cells render as squares
  return (
    <div className="overflow-x-auto viz-animate">
      <table className="text-xs border-separate" style={{ borderSpacing: 2 }}>
        <thead>
          <tr>
            <th className="text-left pr-2 sticky left-0 bg-white z-10 align-bottom">
              <span className="text-[10px] uppercase tracking-wide text-slate-500">Trade</span>
            </th>
            {breakdown.map((m) => {
              const h1 = isH1(m.modelKey);
              return (
                <th key={m.modelKey} className="p-0 align-bottom" title={m.modelKey} style={{ width: SQUARE }}>
                  {/* 45°-rotated label, pivoted at its bottom-left so it rises out
                      of the left edge of its square column. */}
                  <div className="flex items-end justify-start" style={{ height: 88, width: SQUARE }}>
                    <span
                      className={`origin-bottom-left -rotate-45 whitespace-nowrap text-[10px] font-mono translate-x-[10px] ${
                        h1 ? "font-bold" : "text-slate-600"
                      }`}
                      style={h1 ? { color: H1.ink, borderBottom: `2px solid ${H1.base}` } : undefined}
                    >
                      {shortModelLabel(m.modelKey)}
                    </span>
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visibleTrades.map((trade, rowIdx) => (
            <tr key={trade}>
              <td className="pr-2 font-medium text-slate-700 whitespace-nowrap sticky left-0 bg-white z-10">
                {trade}
              </td>
              {breakdown.map((m, colIdx) => {
                const cell = m.cells[trade];
                const isBest = bestByTrade.get(trade) === m.modelKey && breakdown.length > 1;
                const delay = (rowIdx + colIdx) * MOTION.cellStepMs;
                const fade = {
                  opacity: reduced ? 1 : revealed ? 1 : 0,
                  transition: reduced ? undefined : `opacity ${MOTION.cellFadeMs}ms ${EASE} ${delay}ms`,
                };
                if (!cell) {
                  return (
                    <td
                      key={m.modelKey}
                      className="text-center text-[10px] text-slate-300 bg-slate-50 rounded p-0"
                      style={{ width: SQUARE, height: SQUARE, ...fade }}
                      title={m.hasData ? "trade not in this model's ground truth" : "no per-trade data yet"}
                    >
                      —
                    </td>
                  );
                }
                const v = valueOf(cell);
                return (
                  <td
                    key={m.modelKey}
                    className={`text-center tabular-nums rounded p-0 ${isBest ? "font-semibold" : ""}`}
                    style={{
                      backgroundColor: heatColor(v),
                      color: heatTextColor(v),
                      width: SQUARE,
                      height: SQUARE,
                      boxShadow: isBest
                        ? `inset 0 0 0 2px ${isH1(m.modelKey) ? TOKENS.h1Ring : TOKENS.leaderRing}`
                        : undefined,
                      ...fade,
                    }}
                    title={`${shortModelLabel(m.modelKey)} · ${trade}\nscore ${pct(cell.score)} · coverage ${pct(cell.coverage)} · precision ${pct(cell.precision)}\n${cell.gt} GT item${cell.gt === 1 ? "" : "s"}`}
                  >
                    {(v * 100).toFixed(0)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function shortModelLabel(modelKey: string): string {
  return modelKey.split("/").slice(-1)[0];
}

// A short, human case label from a run. gtFilename is like "v4-BM16 (harbor)";
// strip the trailing " (harbor)" so the column stays narrow. Falls back to the
// fileId prefix, then the runId.
function caseLabel(run: RunSummary): string {
  const raw = run.gtFilename?.replace(/\s*\(harbor\)\s*$/i, "").trim();
  if (raw) return raw;
  if (run.fileId) return run.fileId.slice(0, 8);
  return run.runId;
}

// Per-case × model matrix of the composite score only. Rows are the selected
// runs (one per case), columns follow the leaderboard's model order. Each cell
// is that model's case-level composite; the per-case leader is highlighted.
function PerCaseCompositeTable({
  runs,
  selected,
  modelOrder,
  revealed = true,
  reduced = false,
}: {
  runs: RunSummary[];
  selected: Set<string>;
  modelOrder: string[];
  revealed?: boolean;
  reduced?: boolean;
}) {
  // Group the selected runs by case label so multiple runs of the same case
  // collapse into one row. Each model's cell is the mean of that model's
  // composite across every run of the case that scored it.
  const grouped = new Map<string, { label: string; sums: Map<string, number>; counts: Map<string, number> }>();
  for (const r of runs) {
    if (!selected.has(r.runId) || !r.models.some((m) => m.score != null)) continue;
    const label = caseLabel(r);
    let entry = grouped.get(label);
    if (!entry) {
      entry = { label, sums: new Map(), counts: new Map() };
      grouped.set(label, entry);
    }
    for (const m of r.models) {
      if (m.score == null) continue;
      entry.sums.set(m.modelKey, (entry.sums.get(m.modelKey) ?? 0) + m.score);
      entry.counts.set(m.modelKey, (entry.counts.get(m.modelKey) ?? 0) + 1);
    }
  }
  const rows = Array.from(grouped.values())
    .map((entry) => ({
      key: entry.label,
      label: entry.label,
      scores: new Map(
        Array.from(entry.sums.entries()).map(([k, sum]) => [k, sum / (entry.counts.get(k) ?? 1)]),
      ),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  if (rows.length === 0 || modelOrder.length === 0) return null;

  // Per-model mean across the cases shown (footer row).
  const meanFor = (modelKey: string) => {
    const vals = rows
      .map((row) => row.scores.get(modelKey))
      .filter((v): v is number => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };

  return (
    <div className="overflow-x-auto viz-animate">
      <table className="text-xs border-separate" style={{ borderSpacing: 2 }}>
        <thead>
          <tr>
            <th className="text-left pr-3 sticky left-0 bg-white z-10 align-bottom">
              <span className="text-[10px] uppercase tracking-wide text-slate-500">Case</span>
            </th>
            {modelOrder.map((k) => {
              const h1 = isH1(k);
              return (
                <th
                  key={k}
                  className={`px-2 pb-1 text-right align-bottom font-mono text-[10px] ${
                    h1 ? "font-bold" : "text-slate-600"
                  }`}
                  title={k}
                  style={h1 ? { color: H1.ink, borderBottom: `2px solid ${H1.base}` } : undefined}
                >
                  {shortModelLabel(k)}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => {
            // Highlight the best model in this case (when >1 model has a score).
            let best: { key: string; v: number } | null = null;
            for (const k of modelOrder) {
              const v = row.scores.get(k);
              if (v == null) continue;
              if (!best || v > best.v) best = { key: k, v };
            }
            return (
              <tr key={row.key}>
                <td className="pr-3 font-medium text-slate-700 whitespace-nowrap sticky left-0 bg-white z-10">
                  {row.label}
                </td>
                {modelOrder.map((k, colIdx) => {
                  const v = row.scores.get(k);
                  const delay = (rowIdx + colIdx) * MOTION.cellStepMs;
                  const fade = {
                    opacity: reduced ? 1 : revealed ? 1 : 0,
                    transition: reduced ? undefined : `opacity ${MOTION.cellFadeMs}ms ${EASE} ${delay}ms`,
                  };
                  if (v == null) {
                    return (
                      <td
                        key={k}
                        className="text-center text-[10px] text-slate-300 bg-slate-50 rounded px-2"
                        style={fade}
                        title="model not scored for this case"
                      >
                        —
                      </td>
                    );
                  }
                  const isBest = best?.key === k && modelOrder.length > 1;
                  return (
                    <td
                      key={k}
                      className={`text-right tabular-nums rounded px-2 py-1 ${isBest ? "font-semibold" : ""}`}
                      style={{
                        backgroundColor: heatColor(v),
                        color: heatTextColor(v),
                        boxShadow: isBest
                          ? `inset 0 0 0 2px ${isH1(k) ? TOKENS.h1Ring : TOKENS.leaderRing}`
                          : undefined,
                        ...fade,
                      }}
                      title={`${row.label} · ${shortModelLabel(k)} — composite ${pct(v)}`}
                    >
                      {(v * 100).toFixed(1)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td className="pr-3 text-[10px] uppercase tracking-wide text-slate-500 sticky left-0 bg-white z-10">
              Mean
            </td>
            {modelOrder.map((k) => {
              const m = meanFor(k);
              return (
                <td key={k} className="text-right tabular-nums px-2 pt-1 font-semibold text-slate-700">
                  {m != null ? (m * 100).toFixed(1) : "—"}
                </td>
              );
            })}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function CompositeBarChart({
  rows,
  svgRef,
  revealed = true,
  reduced = false,
}: {
  rows: LeaderboardRow[];
  svgRef?: React.Ref<SVGSVGElement>;
  revealed?: boolean;
  reduced?: boolean;
}) {
  if (rows.length === 0) return null;
  const labelWidth = 180;
  const valueWidth = 56;
  const barAreaWidth = 360;
  const rowHeight = 28;
  const topPad = 12;
  const bottomPad = 24;
  const width = labelWidth + barAreaWidth + valueWidth + 20;
  const height = topPad + rows.length * rowHeight + bottomPad;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const font = "ui-sans-serif, system-ui, sans-serif";
  const play = revealed && !reduced;
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
      className="w-full h-auto viz-animate"
    >
      <rect x={0} y={0} width={width} height={height} fill="white" />
      {ticks.map((t) => {
        const x = labelWidth + t * barAreaWidth;
        return (
          <g key={t}>
            <line
              x1={x}
              x2={x}
              y1={topPad}
              y2={topPad + rows.length * rowHeight}
              stroke={TOKENS.grid}
              strokeDasharray="2 3"
            />
            <text x={x} y={height - 8} textAnchor="middle" fontSize={10} fill={TOKENS.axis} fontFamily={font}>
              {(t * 100).toFixed(0)}%
            </text>
          </g>
        );
      })}
      {rows.map((r, i) => {
        const y = topPad + i * rowHeight;
        const barW = Math.max(1, r.meanScore * barAreaWidth);
        const h1 = isH1(r.modelKey);
        const color = colorForModel(r.modelKey, i);
        const delay = i * MOTION.barStaggerMs;
        return (
          <g key={r.modelKey}>
            <text
              x={labelWidth - 8}
              y={y + rowHeight / 2 + 4}
              textAnchor="end"
              fontSize={12}
              fill={h1 ? H1.ink : "#1e293b"}
              fontWeight={h1 ? 700 : 400}
              fontFamily={font}
            >
              {shortModelLabel(r.modelKey)}
            </text>
            <rect
              x={labelWidth}
              y={y + 5}
              width={barW}
              height={rowHeight - 10}
              fill={color}
              rx={3}
              className={h1 && play ? "h1-bar-glow" : undefined}
              style={{
                transformBox: "fill-box",
                transformOrigin: "left",
                transform: reduced ? undefined : `scaleX(${revealed ? 1 : 0})`,
                transition: reduced ? undefined : `transform ${MOTION.barGrowMs}ms ${EASE} ${delay}ms`,
              }}
            />
            <BarValue
              value={r.meanScore}
              x={labelWidth + barW + 6}
              y={y + rowHeight / 2 + 4}
              play={play}
              reduced={reduced}
              delayMs={delay + 150}
              fontSize={11}
              fill="#0f172a"
              fontFamily={font}
              fontWeight={600}
            />
          </g>
        );
      })}
    </svg>
  );
}

function CoveragePrecisionLineChart({
  rows,
  svgRef,
  revealed = true,
  reduced = false,
}: {
  rows: LeaderboardRow[];
  svgRef?: React.Ref<SVGSVGElement>;
  revealed?: boolean;
  reduced?: boolean;
}) {
  const pts = rows
    .filter((r) => r.meanCoverage != null && r.meanPrecision != null)
    .slice()
    .sort((a, b) => shortModelLabel(a.modelKey).localeCompare(shortModelLabel(b.modelKey)));
  if (pts.length === 0) return null;
  const leftPad = 44;
  const rightPad = 16;
  const topPad = 16;
  const bottomPad = 80;
  const xInset = 32; // breathing room so the first/last markers don't kiss the plot edges
  const plotW = Math.max(360, pts.length * 72);
  const plotH = 200;
  const width = leftPad + plotW + rightPad;
  const height = topPad + plotH + bottomPad;
  const xFor = (i: number) =>
    leftPad +
    xInset +
    (pts.length === 1 ? (plotW - 2 * xInset) / 2 : ((plotW - 2 * xInset) * i) / (pts.length - 1));
  const yFor = (v: number) => topPad + plotH - v * plotH;
  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const coveragePath = pts
    .map((r, i) => `${i === 0 ? "M" : "L"}${xFor(i)},${yFor(r.meanCoverage as number)}`)
    .join(" ");
  const precisionPath = pts
    .map((r, i) => `${i === 0 ? "M" : "L"}${xFor(i)},${yFor(r.meanPrecision as number)}`)
    .join(" ");
  const COV = SERIES.coverage;
  const PREC = SERIES.precision;
  const font = "ui-sans-serif, system-ui, sans-serif";
  const drawStyle = (delayMs: number) =>
    reduced
      ? undefined
      : {
          strokeDasharray: 1,
          strokeDashoffset: revealed ? 0 : 1,
          transition: `stroke-dashoffset ${MOTION.lineDrawMs}ms ${EASE} ${delayMs}ms`,
        };
  const markerStyle = (delayMs: number) =>
    reduced
      ? undefined
      : ({
          opacity: revealed ? 1 : 0,
          transformBox: "fill-box",
          transformOrigin: "center",
          transform: revealed ? "scale(1)" : "scale(0.3)",
          transition: `opacity ${MOTION.markerPopMs}ms ${EASE} ${delayMs}ms, transform ${MOTION.markerPopMs}ms ${EASE} ${delayMs}ms`,
        } as const);
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
      className="w-full h-auto viz-animate"
    >
      <rect x={0} y={0} width={width} height={height} fill="white" />
      {/* Faint brand guide behind H1's column so the eye lands on it. */}
      {pts.map((r, i) =>
        isH1(r.modelKey) ? (
          <rect
            key={`guide-${r.modelKey}`}
            x={xFor(i) - 16}
            y={topPad}
            width={32}
            height={plotH}
            fill={H1.tint}
            rx={4}
          />
        ) : null,
      )}
      {yTicks.map((t) => (
        <g key={t}>
          <line x1={leftPad} x2={leftPad + plotW} y1={yFor(t)} y2={yFor(t)} stroke={TOKENS.grid} strokeDasharray="2 3" />
          <text x={leftPad - 6} y={yFor(t) + 3} textAnchor="end" fontSize={10} fill={TOKENS.axis} fontFamily={font}>
            {(t * 100).toFixed(0)}%
          </text>
        </g>
      ))}
      <path d={coveragePath} fill="none" stroke={COV} strokeWidth={2} pathLength={1} style={drawStyle(0)} />
      <path
        d={precisionPath}
        fill="none"
        stroke={PREC}
        strokeWidth={2}
        pathLength={1}
        style={drawStyle(MOTION.lineDrawMs * 0.25)}
      />
      {pts.map((r, i) => {
        const h1 = isH1(r.modelKey);
        const delay = MOTION.lineDrawMs * 0.4 + i * MOTION.markerStaggerMs;
        const cy1 = yFor(r.meanCoverage as number);
        const cy2 = yFor(r.meanPrecision as number);
        return (
          <g key={r.modelKey}>
            {h1 && revealed && !reduced && (
              <>
                <circle cx={xFor(i)} cy={cy1} r={5} fill="none" stroke={H1.base} strokeWidth={1.5} className="h1-marker-ring" />
                <circle cx={xFor(i)} cy={cy2} r={5} fill="none" stroke={H1.base} strokeWidth={1.5} className="h1-marker-ring" />
              </>
            )}
            <circle cx={xFor(i)} cy={cy1} r={h1 ? 4.5 : 3.5} fill={COV} stroke={h1 ? H1.base : "none"} strokeWidth={h1 ? 1.5 : 0} style={markerStyle(delay)} />
            <circle cx={xFor(i)} cy={cy2} r={h1 ? 4.5 : 3.5} fill={PREC} stroke={h1 ? H1.base : "none"} strokeWidth={h1 ? 1.5 : 0} style={markerStyle(delay)} />
            <text
              x={xFor(i)}
              y={topPad + plotH + 14}
              textAnchor="end"
              transform={`rotate(-35 ${xFor(i)} ${topPad + plotH + 14})`}
              fontSize={11}
              fill={h1 ? H1.ink : "#1e293b"}
              fontWeight={h1 ? 700 : 400}
              fontFamily={font}
            >
              {shortModelLabel(r.modelKey)}
            </text>
          </g>
        );
      })}
      <g transform={`translate(${leftPad}, ${height - 16})`}>
        <rect x={0} y={-7} width={10} height={10} fill={COV} rx={2} />
        <text x={16} y={2} fontSize={11} fill="#1e293b" fontFamily={font}>
          mean coverage
        </text>
        <rect x={120} y={-7} width={10} height={10} fill={PREC} rx={2} />
        <text x={136} y={2} fontSize={11} fill="#1e293b" fontFamily={font}>
          mean precision
        </text>
      </g>
    </svg>
  );
}

// --- export specs for the HTML-table heatmaps ------------------------------
// Mirror each heatmap's on-screen selection logic and hand it to buildHeatmapSvg
// / buildHeatmapCsv so the export twin matches the display exactly.

function buildTradeHeatmapSpec(breakdown: TradeBreakdownModel[], metric: TradeMetric): HeatmapSpec {
  const valueOf = (cell: TradeCell) =>
    metric === "score" ? cell.score : metric === "coverage" ? cell.coverage : cell.precision;
  const visibleTrades = MAJOR_TRADES.filter(
    (trade) =>
      !HIDDEN_TRADES.has(trade) &&
      breakdown.some((m) => {
        const cell = m.cells[trade];
        return cell != null && cell.coverage > 0;
      }),
  );
  const bestByTrade = new Map<MajorTrade, string>();
  for (const trade of visibleTrades) {
    let best: { key: string; v: number } | null = null;
    for (const m of breakdown) {
      const cell = m.cells[trade];
      if (!cell) continue;
      const v = valueOf(cell);
      if (!best || v > best.v) best = { key: m.modelKey, v };
    }
    if (best) bestByTrade.set(trade, best.key);
  }
  return {
    title: `Model × trade — ${metric}`,
    corner: "Trade",
    columns: breakdown.map((m) => ({ label: shortModelLabel(m.modelKey), isH1: isH1(m.modelKey) })),
    rows: visibleTrades.map((trade) => ({
      label: trade,
      cells: breakdown.map((m) => {
        const cell = m.cells[trade];
        if (!cell) return { value: null, display: "—" };
        const v = valueOf(cell);
        return {
          value: v,
          display: (v * 100).toFixed(0),
          leader: bestByTrade.get(trade) === m.modelKey && breakdown.length > 1,
          isH1Col: isH1(m.modelKey),
        };
      }),
    })),
  };
}

function buildPerCaseHeatmapSpec(
  runs: RunSummary[],
  selected: Set<string>,
  modelOrder: string[],
): HeatmapSpec {
  const grouped = new Map<string, { label: string; sums: Map<string, number>; counts: Map<string, number> }>();
  for (const r of runs) {
    if (!selected.has(r.runId) || !r.models.some((m) => m.score != null)) continue;
    const label = caseLabel(r);
    let entry = grouped.get(label);
    if (!entry) {
      entry = { label, sums: new Map(), counts: new Map() };
      grouped.set(label, entry);
    }
    for (const m of r.models) {
      if (m.score == null) continue;
      entry.sums.set(m.modelKey, (entry.sums.get(m.modelKey) ?? 0) + m.score);
      entry.counts.set(m.modelKey, (entry.counts.get(m.modelKey) ?? 0) + 1);
    }
  }
  const rows = Array.from(grouped.values())
    .map((entry) => ({
      label: entry.label,
      scores: new Map(
        Array.from(entry.sums.entries()).map(([k, sum]) => [k, sum / (entry.counts.get(k) ?? 1)]),
      ),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const meanFor = (k: string) => {
    const vals = rows.map((row) => row.scores.get(k)).filter((v): v is number => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  return {
    title: "Per-case composite score",
    corner: "Case",
    columns: modelOrder.map((k) => ({ label: shortModelLabel(k), isH1: isH1(k) })),
    rows: rows.map((row) => {
      let best: { key: string; v: number } | null = null;
      for (const k of modelOrder) {
        const v = row.scores.get(k);
        if (v == null) continue;
        if (!best || v > best.v) best = { key: k, v };
      }
      return {
        label: row.label,
        cells: modelOrder.map((k) => {
          const v = row.scores.get(k);
          if (v == null) return { value: null, display: "—" };
          return {
            value: v,
            display: (v * 100).toFixed(1),
            leader: best?.key === k && modelOrder.length > 1,
            isH1Col: isH1(k),
          };
        }),
      };
    }),
    footer: {
      label: "Mean",
      cells: modelOrder.map((k) => {
        const m = meanFor(k);
        return { value: m, display: m != null ? (m * 100).toFixed(1) : "—" };
      }),
    },
  };
}

export default function Page() {
  const [pastRuns, setPastRuns] = useState<RunSummary[] | null>(null);
  const [pastRunsOpen, setPastRunsOpen] = useState(false);
  const [leaderboardOpen, setLeaderboardOpen] = useState(true);
  const [leaderboardSelected, setLeaderboardSelected] = useState<Set<string>>(new Set());
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [chartsOpen, setChartsOpen] = useState(false);
  const [tradesOpen, setTradesOpen] = useState(false);
  const [perCaseOpen, setPerCaseOpen] = useState(false);
  const [tradeMetric, setTradeMetric] = useState<TradeMetric>("score");
  // Refs to the live inline-SVG charts, for high-quality export.
  const barRef = useRef<SVGSVGElement>(null);
  const lineRef = useRef<SVGSVGElement>(null);

  // First time we see a run with judge scores, default-select it for the
  // leaderboard. New runs (loaded via refresh) get auto-selected too; user
  // toggles are sticky because we only add unseen runIds, never overwrite.
  const seenRunIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!pastRuns) return;
    const toAdd: string[] = [];
    for (const r of pastRuns) {
      if (seenRunIds.current.has(r.runId)) continue;
      seenRunIds.current.add(r.runId);
      const hasScore = r.models.some((m) => m.score != null);
      if (hasScore) toAdd.push(r.runId);
    }
    if (toAdd.length > 0) {
      setLeaderboardSelected((prev) => {
        const next = new Set(prev);
        for (const id of toAdd) next.add(id);
        return next;
      });
    }
  }, [pastRuns]);

  const leaderboard = useMemo(
    () => (pastRuns ? aggregateLeaderboard(pastRuns, leaderboardSelected) : []),
    [pastRuns, leaderboardSelected],
  );

  const tradeBreakdown = useMemo(
    () =>
      pastRuns
        ? aggregateTradeBreakdown(
            pastRuns,
            leaderboardSelected,
            leaderboard.map((r) => r.modelKey),
          )
        : [],
    [pastRuns, leaderboardSelected, leaderboard],
  );

  const allTags = useMemo(() => {
    if (!pastRuns) return [] as string[];
    const s = new Set<string>();
    for (const r of pastRuns) for (const t of r.tags ?? []) s.add(t);
    return Array.from(s).sort();
  }, [pastRuns]);

  // When a tag is active, force the leaderboard selection to the tagged,
  // judge-scored runs. Clearing the tag leaves the selection where it was.
  useEffect(() => {
    if (!pastRuns || !activeTag) return;
    const ids = new Set(
      pastRuns
        .filter((r) => (r.tags ?? []).includes(activeTag))
        .filter((r) => r.models.some((m) => m.score != null))
        .map((r) => r.runId),
    );
    setLeaderboardSelected(ids);
  }, [activeTag, pastRuns]);

  const refreshPastRuns = () => {
    fetch("/api/runs")
      .then((r) => r.json())
      .then((d) => setPastRuns(d.runs ?? []))
      .catch(() => setPastRuns([]));
  };

  useEffect(() => {
    refreshPastRuns();
  }, []);

  return (
    <main className="mx-auto max-w-6xl px-6 py-8 space-y-6">
      <header className="space-y-1">
        <div className="flex items-baseline justify-between">
          <h1 className="text-2xl font-semibold">Handoff Takeoff Benchmark</h1>
          <a href="/explore" className="text-sm text-sky-600 hover:underline">Takeoff Explorer →</a>
        </div>
        <p className="text-sm text-slate-500">
          Read-only leaderboard. Frontier LLMs scored on turning a raw blueprint into a
          construction takeoff, judged against ground truth. Run the benchmark yourself with
          Harbor (see the README); your results appear here under the <code className="font-mono">local-run</code> tag.
        </p>
      </header>

      <section className="bg-white rounded-lg border border-slate-200">
        <button
          type="button"
          onClick={() => setLeaderboardOpen((v) => !v)}
          className="w-full flex items-center justify-between px-5 py-3 text-left hover:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              Leaderboard
            </h2>
            <span className="text-xs text-slate-400">
              {leaderboardSelected.size} run{leaderboardSelected.size === 1 ? "" : "s"} · {leaderboard.length} model{leaderboard.length === 1 ? "" : "s"}
            </span>
          </div>
          <span className="text-slate-400 text-xs">{leaderboardOpen ? "▾" : "▸"}</span>
        </button>
        {leaderboardOpen && (
          <div className="border-t border-slate-200 px-5 py-3 space-y-2">
            {allTags.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap text-[10px]">
                <span className="text-slate-500 uppercase tracking-wide">Filter by tag:</span>
                <button
                  type="button"
                  onClick={() => setActiveTag(null)}
                  className={`px-2 py-0.5 rounded border ${
                    activeTag === null
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-white text-slate-600 border-slate-300 hover:bg-slate-50"
                  }`}
                >
                  all
                </button>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setActiveTag(tag)}
                    className={`px-2 py-0.5 rounded border font-mono ${
                      activeTag === tag
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-white text-slate-600 border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}
            {leaderboard.length === 0 ? (
              <div className="text-xs text-slate-500 italic">
                Select runs below to populate the leaderboard.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-[10px] uppercase tracking-wide text-slate-500 border-b">
                    <tr>
                      <th className="text-left py-1.5 pr-3 w-8">#</th>
                      <th className="text-left py-1.5 px-3">Model</th>
                      <th className="text-right py-1.5 px-3">n</th>
                      <th className="text-right py-1.5 px-3">Mean score</th>
                      <th className="text-right py-1.5 px-3">Mean coverage</th>
                      <th className="text-right py-1.5 px-3">Mean precision</th>
                      <th className="text-right py-1.5 pl-3">Best</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.map((row, i) => (
                      <tr
                        key={row.modelKey}
                        className="border-b border-slate-100 hover:bg-slate-50"
                      >
                        <td className="py-1.5 pr-3 tabular-nums text-slate-500">{i + 1}</td>
                        <td
                          className="py-1.5 px-3 font-mono text-[11px]"
                          title={row.modelKey}
                        >
                          {row.modelKey.split("/").slice(-1)[0]}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums text-slate-500">
                          {row.n}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums font-semibold">
                          {(row.meanScore * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums text-slate-600">
                          {row.meanCoverage != null
                            ? `${(row.meanCoverage * 100).toFixed(1)}%`
                            : "—"}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums text-slate-600">
                          {row.meanPrecision != null
                            ? `${(row.meanPrecision * 100).toFixed(1)}%`
                            : "—"}
                        </td>
                        <td className="py-1.5 pl-3 text-right tabular-nums text-slate-500">
                          {(row.bestScore * 100).toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="text-[10px] text-slate-400 pt-2">
                  Score = cov<sup>0.4</sup> · prec<sup>0.6</sup>. Averages are simple means across selected runs; n is the count of judge-scored models per row.
                </div>
                <div className="pt-3 flex items-center gap-3 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setChartsOpen((v) => !v)}
                    className="text-xs px-3 py-1.5 rounded border border-slate-300 hover:bg-slate-50 text-slate-700"
                  >
                    {chartsOpen ? "Hide charts" : "Generate charts"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTradesOpen((v) => !v)}
                    className="text-xs px-3 py-1.5 rounded border border-slate-300 hover:bg-slate-50 text-slate-700"
                  >
                    {tradesOpen ? "Hide trade breakdown" : "Trade breakdown"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPerCaseOpen((v) => !v)}
                    className="text-xs px-3 py-1.5 rounded border border-slate-300 hover:bg-slate-50 text-slate-700"
                  >
                    {perCaseOpen ? "Hide per-case" : "Per-case composite"}
                  </button>
                  {chartsOpen && (
                    <span className="text-[10px] text-slate-400">
                      {leaderboard.length} model{leaderboard.length === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
                {chartsOpen && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-3">
                    <ChartCard
                      title="Composite score"
                      filename="composite-score"
                      getSvg={() => barRef.current}
                    >
                      {(revealed, reduced) => (
                        <CompositeBarChart rows={leaderboard} svgRef={barRef} revealed={revealed} reduced={reduced} />
                      )}
                    </ChartCard>
                    <ChartCard
                      title="Coverage vs precision"
                      filename="coverage-vs-precision"
                      getSvg={() => lineRef.current}
                    >
                      {(revealed, reduced) => (
                        <CoveragePrecisionLineChart
                          rows={leaderboard}
                          svgRef={lineRef}
                          revealed={revealed}
                          reduced={reduced}
                        />
                      )}
                    </ChartCard>
                  </div>
                )}
                {perCaseOpen && (
                  <div className="mt-3">
                    <ChartCard
                      title="Per-case composite score"
                      filename="per-case-composite"
                      getSvg={() =>
                        buildHeatmapSvg(
                          buildPerCaseHeatmapSpec(
                            pastRuns ?? [],
                            leaderboardSelected,
                            leaderboard.map((r) => r.modelKey),
                          ),
                        )
                      }
                      csv={() =>
                        buildHeatmapCsv(
                          buildPerCaseHeatmapSpec(
                            pastRuns ?? [],
                            leaderboardSelected,
                            leaderboard.map((r) => r.modelKey),
                          ),
                        )
                      }
                    >
                      {(revealed, reduced) => (
                        <PerCaseCompositeTable
                          runs={pastRuns ?? []}
                          selected={leaderboardSelected}
                          modelOrder={leaderboard.map((r) => r.modelKey)}
                          revealed={revealed}
                          reduced={reduced}
                        />
                      )}
                    </ChartCard>
                    <div className="text-[10px] text-slate-400 pt-2">
                      Composite = cov<sup>0.4</sup> · prec<sup>0.6</sup> per case (× 100). Darker green = better;
                      the per-case leader is ringed. Columns follow the leaderboard&apos;s model order; the
                      Mean row is the simple average across the cases shown.
                    </div>
                  </div>
                )}
                {tradesOpen && (
                  <div className="mt-3">
                    <ChartCard
                      title="Model × trade breakdown"
                      filename={`trade-breakdown-${tradeMetric}`}
                      getSvg={() => buildHeatmapSvg(buildTradeHeatmapSpec(tradeBreakdown, tradeMetric))}
                      csv={() => buildHeatmapCsv(buildTradeHeatmapSpec(tradeBreakdown, tradeMetric))}
                      caption={
                        tradeBreakdown.some((m) => m.hasData) ? (
                          <div className="space-y-1 pt-1">
                            <div className="flex items-center gap-3 flex-wrap text-[10px] text-slate-400">
                              <span>
                                Cells show {tradeMetric} × 100 per major trade. Darker green = better;
                                the per-trade leader is ringed. Counts are pooled across selected runs.
                              </span>
                              <span className="flex items-center gap-1">
                                <span className="inline-block h-3 w-4 rounded" style={{ backgroundColor: heatColor(0) }} /> 0%
                                <span className="inline-block h-3 w-4 rounded ml-1" style={{ backgroundColor: heatColor(0.5) }} /> 50%
                                <span className="inline-block h-3 w-4 rounded ml-1" style={{ backgroundColor: heatColor(1) }} /> 100%
                              </span>
                            </div>
                            {tradeBreakdown.some((m) => !m.hasData) && (
                              <div className="text-[10px] text-slate-400">
                                {tradeBreakdown
                                  .filter((m) => !m.hasData)
                                  .map((m) => shortModelLabel(m.modelKey))
                                  .join(", ")}{" "}
                                shown blank — no per-trade breakdown yet.
                              </div>
                            )}
                          </div>
                        ) : null
                      }
                    >
                      {(revealed, reduced) => (
                        <div className="space-y-2">
                          <div className="flex items-center gap-1 justify-end">
                            {(["score", "coverage", "precision"] as const).map((mt) => (
                              <button
                                key={mt}
                                type="button"
                                onClick={() => setTradeMetric(mt)}
                                className={`text-[10px] px-2 py-0.5 rounded border ${
                                  tradeMetric === mt
                                    ? "bg-slate-800 text-white border-slate-800"
                                    : "bg-white text-slate-600 border-slate-300 hover:bg-slate-50"
                                }`}
                              >
                                {mt}
                              </button>
                            ))}
                          </div>
                          {tradeBreakdown.some((m) => m.hasData) ? (
                            <TradeBreakdownHeatmap
                              breakdown={tradeBreakdown}
                              metric={tradeMetric}
                              revealed={revealed}
                              reduced={reduced}
                            />
                          ) : (
                            <div className="text-xs text-slate-500 italic">
                              No per-trade data in the selected runs yet.
                            </div>
                          )}
                        </div>
                      )}
                    </ChartCard>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="bg-white rounded-lg border border-slate-200">
        <button
          type="button"
          onClick={() => setPastRunsOpen((v) => !v)}
          className="w-full flex items-center justify-between px-5 py-3 text-left hover:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Past runs</h2>
            {pastRuns && <span className="text-xs text-slate-400">{pastRuns.length} saved</span>}
          </div>
          <span className="text-slate-400 text-xs">{pastRunsOpen ? "▾" : "▸"}</span>
        </button>
        {pastRunsOpen && (
          <div className="border-t border-slate-200 px-5 py-3 space-y-2">
            {pastRuns === null && <div className="text-xs text-slate-500">Loading...</div>}
            {pastRuns && pastRuns.length === 0 && (
              <div className="text-xs text-slate-500 italic">
                No runs available yet. Run the benchmark with Harbor and convert the results (see the
                README) — they&apos;ll show up here.
              </div>
            )}
            {pastRuns && pastRuns.length > 0 && (
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <div className="flex items-center gap-2 pb-2 text-[10px] text-slate-500">
                  <span>Leaderboard inclusion:</span>
                  <button
                    type="button"
                    className="text-indigo-600 hover:underline"
                    onClick={() =>
                      setLeaderboardSelected(
                        new Set(
                          (pastRuns ?? [])
                            .filter((r) => r.models.some((m) => m.score != null))
                            .map((r) => r.runId),
                        ),
                      )
                    }
                  >
                    select all (scored)
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    className="text-indigo-600 hover:underline"
                    onClick={() => setLeaderboardSelected(new Set())}
                  >
                    clear
                  </button>
                </div>
                <table className="w-full text-xs">
                  <thead className="text-[10px] uppercase tracking-wide text-slate-500 border-b sticky top-0 bg-white">
                    <tr>
                      <th className="text-center py-1.5 pr-3 w-8">In</th>
                      <th className="text-left py-1.5 pr-3">When</th>
                      <th className="text-left py-1.5 px-3">Case</th>
                      <th className="text-right py-1.5 px-3">GT</th>
                      <th className="text-left py-1.5 px-3">Models</th>
                      <th className="text-right py-1.5 px-3">Best score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pastRuns.map((r) => {
                      const when = r.startedAt
                        ? new Date(r.startedAt).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "—";
                      const hasScore = r.models.some((m) => m.score != null);
                      const isSelected = leaderboardSelected.has(r.runId);
                      return (
                        <tr
                          key={r.runId}
                          className="border-b border-slate-100 hover:bg-slate-50"
                        >
                          <td className="py-1.5 pr-3 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={!hasScore}
                              title={hasScore ? "include in leaderboard" : "no judge scores"}
                              onChange={() =>
                                setLeaderboardSelected((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(r.runId)) next.delete(r.runId);
                                  else next.add(r.runId);
                                  return next;
                                })
                              }
                              className="cursor-pointer disabled:cursor-not-allowed"
                            />
                          </td>
                          <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{when}</td>
                          <td
                            className="py-1.5 px-3 truncate max-w-[220px]"
                            title={r.fileId ?? ""}
                          >
                            {r.gtFilename ?? "—"}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">{r.gtRowCount ?? "—"}</td>
                          <td className="py-1.5 px-3">
                            <div className="flex flex-wrap gap-1">
                              {r.modelKeys.slice(0, 4).map((k) => (
                                <span
                                  key={k}
                                  className="text-[10px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded"
                                >
                                  {k.split("/").slice(-1)[0]}
                                </span>
                              ))}
                              {r.modelKeys.length > 4 && (
                                <span className="text-[10px] text-slate-500">+{r.modelKeys.length - 4}</span>
                              )}
                              {(r.tags ?? []).map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  onClick={() => setActiveTag(tag)}
                                  className="text-[10px] font-mono bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded hover:bg-indigo-100"
                                  title="filter leaderboard by this tag"
                                >
                                  {tag}
                                </button>
                              ))}
                            </div>
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {r.bestScore != null ? `${(r.bestScore * 100).toFixed(1)}%` : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </main>
  );
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}
