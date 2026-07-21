import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";

const SWEEP = path.join(process.cwd(), "runs-sweep-latest");
const TASKS = path.join(process.cwd(), "harbor", "tasks");

// The 7 competitor models, slug (dir form) -> display label.
const MODEL_LABELS: Record<string, string> = {
  "anthropic-claude-fable-5": "Claude Fable 5",
  "anthropic-claude-opus-4-8": "Claude Opus 4.8",
  "anthropic-claude-sonnet-4-6": "Claude Sonnet 4.6",
  "openai-gpt-5.6": "GPT 5.6",
  "together-deepseek-ai-DeepSeek-V4-Pro": "DeepSeek V4 Pro",
  "together-moonshotai-Kimi-K2.6": "Kimi K2.6",
  "together-zai-org-GLM-5.2": "GLM 5.2",
  "handoff-handoff-h1": "Handoff H1",
};

// Minimal RFC-4180-ish CSV parser (handles quoted fields with commas/quotes).
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let field = "", row: string[] = [], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      if (field !== "" || row.length) { row.push(field); rows.push(row); row = []; field = ""; }
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

type Matched = {
  material_category?: string;
  gt_total_qty?: number | null; gt_uom?: string | null;
  pred_total_qty?: number | null; pred_uom?: string | null;
  abs_pct_error?: number | null; reasoning?: string;
};

async function readJson(p: string): Promise<any | null> {
  try { return JSON.parse(await fs.readFile(p, "utf8")); } catch { return null; }
}

// GET /api/takeoff                       -> selector options (cases, trades, models, reps)
// GET /api/takeoff?case=&trade=&model=&rep=  -> one trial's detail
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const caseId = q.get("case"), trade = q.get("trade"), model = q.get("model");
  const rep = q.get("rep") || "1";

  // --- index mode: enumerate available trials from rep1 ---
  if (!caseId || !trade || !model) {
    let entries: string[] = [];
    try { entries = await fs.readdir(path.join(SWEEP, "rep1")); } catch { /* empty */ }
    const cases = new Set<string>(), trades = new Set<string>(), models = new Set<string>();
    for (const name of entries) {
      const m = name.match(/^v4-(bm\d+)-([a-z]+)__(.+)$/);
      if (!m) continue;
      cases.add(m[1]); trades.add(m[2]); models.add(m[3]);
    }
    let reps: string[] = [];
    try { reps = (await fs.readdir(SWEEP)).filter((d) => /^rep\d+$/.test(d)).sort(); } catch { /* */ }
    return NextResponse.json({
      cases: [...cases].sort(),
      trades: [...trades].sort(),
      models: [...models].sort().map((s) => ({ slug: s, label: MODEL_LABELS[s] ?? s })),
      reps,
    });
  }

  // --- detail mode ---
  const dir = path.join(SWEEP, `rep${rep.replace(/\D/g, "")}`, `v4-${caseId}-${trade}__${model}`);
  const judge = await readJson(path.join(dir, "judge_result.json"));
  const preds = await readJson(path.join(dir, "predictions.json"));
  const reward = await readJson(path.join(dir, "reward.json"));

  // GT rows for this task (for showing missed GT items with real labels)
  let gtRows: Record<string, string>[] = [];
  try {
    gtRows = parseCsv(await fs.readFile(path.join(TASKS, `v4-${caseId}-${trade}`, "tests", "gt.csv"), "utf8"));
  } catch { /* GT optional */ }

  const section = judge?.sections?.[0] ?? null;
  const matched: Matched[] = section?.matched ?? [];
  const predRows: any[] = preds?.rows ?? [];

  const matchedOut = matched.map((m) => ({
    material: m.material_category ?? "",
    gtQty: m.gt_total_qty ?? null, gtUom: m.gt_uom ?? null,
    predQty: m.pred_total_qty ?? null, predUom: m.pred_uom ?? null,
    absPctError: m.abs_pct_error ?? null,
    within25: typeof m.abs_pct_error === "number" && m.abs_pct_error <= 25,
    uomMismatch: m.abs_pct_error == null,
    reasoning: m.reasoning ?? "",
  }));

  // Prefer pre-resolved item lists (eval-derived trials carry labels directly);
  // otherwise fall back to indices into gt.csv / predictions (sweep trials).
  const missedGt = Array.isArray(section?.unmatched_gt_items)
    ? section.unmatched_gt_items.map((g: any) => ({ label: g.label ?? "", qty: g.qty ?? "", uom: g.uom ?? "" }))
    : (section?.unmatched_gt_indices ?? []).map((i: number) => {
        const g = gtRows[i];
        return g
          ? { label: g["Item Title"] || g["description"] || `GT #${i}`, qty: g["Quantity"], uom: g["UoM"] }
          : { label: `GT item #${i}`, qty: "", uom: "" };
      });

  const falsePos = Array.isArray(section?.unmatched_pred_items)
    ? section.unmatched_pred_items.map((p: any) => ({ label: p.label ?? "", qty: p.qty ?? null, uom: p.uom ?? null }))
    : (section?.unmatched_pred_indices ?? []).map((i: number) => {
        const p = predRows[i];
        return p ? { label: p.label ?? `pred #${i}`, qty: p.qty, uom: p.uom } : { label: `pred #${i}`, qty: "", uom: "" };
      });

  return NextResponse.json({
    caseId, trade, model, label: MODEL_LABELS[model] ?? model, rep,
    metrics: {
      coverage: reward?.coverage ?? judge?.metrics?.coverage ?? null,
      precision: reward?.precision ?? judge?.metrics?.precision_at_25 ?? null,
      reward: reward?.reward ?? judge?.metrics?.score ?? null,
      gtCount: section?.gt_count ?? null,
      predCount: section?.pred_count ?? null,
      matchedCount: matched.length,
      within25Count: matchedOut.filter((m) => m.within25).length,
      uomMismatchCount: matchedOut.filter((m) => m.uomMismatch).length,
    },
    summary: section?.section_summary ?? "",
    matched: matchedOut,
    missedGt,
    falsePos,
    predRows: predRows.map((p) => ({
      label: p.label ?? "", qty: p.qty ?? null, uom: p.uom ?? null,
      rateUsd: p.rateUsd ?? null, description: p.description ?? "",
    })),
  });
}
