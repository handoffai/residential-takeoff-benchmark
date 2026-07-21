"use client";

import { useEffect, useState } from "react";

type Opt = { slug: string; label: string };
type Index = { cases: string[]; trades: string[]; models: Opt[]; reps: string[] };
type Matched = {
  material: string; gtQty: number | null; gtUom: string | null;
  predQty: number | null; predUom: string | null; absPctError: number | null;
  within25: boolean; uomMismatch: boolean; reasoning: string;
};
type Detail = {
  caseId: string; trade: string; label: string; rep: string;
  metrics: {
    coverage: number | null; precision: number | null; reward: number | null;
    gtCount: number | null; predCount: number | null; matchedCount: number;
    within25Count: number; uomMismatchCount: number;
  };
  summary: string;
  matched: Matched[];
  missedGt: { label: string; qty: string; uom: string }[];
  falsePos: { label: string; qty: number | null; uom: string | null }[];
  predRows: { label: string; qty: number | null; uom: string | null; rateUsd: number | null; description: string }[];
};

const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(0)}%`);
const num = (v: number | null) => (v == null ? "—" : `${v}`);

const TONES: Record<string, string> = {
  slate: "border-slate-200 bg-slate-50",
  sky: "border-sky-200 bg-sky-50",
  amber: "border-amber-200 bg-amber-50",
};
function Chip({ k, v, tone = "slate" }: { k: string; v: string; tone?: string }) {
  return (
    <div className={`rounded-md border px-3 py-1.5 ${TONES[tone] ?? TONES.slate}`}>
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{k}</div>
      <div className="text-sm font-semibold text-slate-900">{v}</div>
    </div>
  );
}

export default function Explore() {
  const [idx, setIdx] = useState<Index | null>(null);
  const [caseId, setCaseId] = useState(""); const [trade, setTrade] = useState("");
  const [model, setModel] = useState(""); const [rep, setRep] = useState("rep1");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPreds, setShowPreds] = useState(false);

  useEffect(() => {
    fetch("/api/takeoff").then((r) => r.json()).then((d: Index) => {
      setIdx(d);
      setCaseId(d.cases[0] ?? ""); setTrade(d.trades[0] ?? "");
      setModel(d.models[0]?.slug ?? ""); setRep(d.reps[0] ?? "rep1");
    });
  }, []);

  useEffect(() => {
    if (!caseId || !trade || !model) return;
    setLoading(true);
    const r = rep.replace(/\D/g, "");
    fetch(`/api/takeoff?case=${caseId}&trade=${trade}&model=${encodeURIComponent(model)}&rep=${r}`)
      .then((res) => res.json()).then((d) => { setDetail(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [caseId, trade, model, rep]);

  const sel = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-sky-500 focus:outline-none";
  const m = detail?.metrics;

  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <div className="mb-5 flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">Takeoff Explorer</h1>
        <a href="/" className="text-sm text-sky-600 hover:underline">← Leaderboard</a>
      </div>
      <p className="mb-5 text-sm text-slate-500">
        Inspect a model&apos;s raw takeoff for any case &amp; trade — its predicted rows, how the judge
        matched them to ground truth, quantity errors, UOM mismatches, missed items, and false positives.
      </p>

      <div className="mb-6 flex flex-wrap gap-3">
        <select className={sel} value={caseId} onChange={(e) => setCaseId(e.target.value)}>
          {idx?.cases.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}
        </select>
        <select className={sel} value={trade} onChange={(e) => setTrade(e.target.value)}>
          {idx?.trades.map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}
        </select>
        <select className={sel} value={model} onChange={(e) => setModel(e.target.value)}>
          {idx?.models.map((o) => <option key={o.slug} value={o.slug}>{o.label}</option>)}
        </select>
        <select className={sel} value={rep} onChange={(e) => setRep(e.target.value)}>
          {idx?.reps.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>

      {loading && <div className="text-slate-400">Loading…</div>}

      {!loading && detail && m && (
        <>
          <div className="mb-5 flex flex-wrap gap-2">
            <Chip k="Reward" v={m.reward == null ? "—" : m.reward.toFixed(3)} tone="sky" />
            <Chip k="Coverage" v={pct(m.coverage)} />
            <Chip k="Precision@25" v={pct(m.precision)} />
            <Chip k="GT items" v={num(m.gtCount)} />
            <Chip k="Pred items" v={num(m.predCount)} />
            <Chip k="Matched" v={`${m.matchedCount}`} />
            <Chip k="Within 25%" v={`${m.within25Count}`} />
            <Chip k="UOM mismatch" v={`${m.uomMismatchCount}`} tone={m.uomMismatchCount ? "amber" : "slate"} />
          </div>

          {detail.summary && (
            <div className="mb-6 rounded-lg border border-slate-200 bg-white p-4 text-sm leading-relaxed text-slate-600">
              <span className="font-semibold text-slate-900">Judge summary: </span>{detail.summary}
            </div>
          )}

          <h2 className="mb-2 text-lg font-semibold text-slate-900">Matched items ({detail.matched.length})</h2>
          <div className="mb-6 overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="p-2">Material</th><th className="p-2">GT</th><th className="p-2">Pred</th>
                  <th className="p-2">% err</th><th className="p-2">Judge reasoning</th>
                </tr>
              </thead>
              <tbody>
                {detail.matched.map((r, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="p-2 font-medium text-slate-800">{r.material}</td>
                    <td className="whitespace-nowrap p-2 text-slate-500">{num(r.gtQty)} {r.gtUom}</td>
                    <td className="whitespace-nowrap p-2 text-slate-500">{num(r.predQty)} {r.predUom}</td>
                    <td className="whitespace-nowrap p-2">
                      {r.uomMismatch
                        ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-700">UOM</span>
                        : <span className={r.within25 ? "text-emerald-600" : "text-rose-600"}>{r.absPctError?.toFixed(0)}%</span>}
                    </td>
                    <td className="p-2 text-slate-500">{r.reasoning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mb-6 grid gap-4 md:grid-cols-2">
            <div>
              <h2 className="mb-2 text-lg font-semibold text-rose-700">Missed GT items ({detail.missedGt.length})</h2>
              <div className="rounded-lg border border-slate-200 bg-white">
                {detail.missedGt.length === 0 && <div className="p-3 text-sm text-slate-400">None</div>}
                {detail.missedGt.map((g, i) => (
                  <div key={i} className="border-t border-slate-100 p-2 text-sm first:border-t-0">
                    <span className="text-slate-800">{g.label}</span>
                    <span className="text-slate-400"> — {g.qty} {g.uom}</span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h2 className="mb-2 text-lg font-semibold text-amber-700">False positives ({detail.falsePos.length})</h2>
              <div className="rounded-lg border border-slate-200 bg-white">
                {detail.falsePos.length === 0 && <div className="p-3 text-sm text-slate-400">None</div>}
                {detail.falsePos.map((p, i) => (
                  <div key={i} className="border-t border-slate-100 p-2 text-sm first:border-t-0">
                    <span className="text-slate-800">{p.label}</span>
                    <span className="text-slate-400"> — {num(p.qty)} {p.uom}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <button onClick={() => setShowPreds((s) => !s)} className="mb-2 text-sm text-sky-600 hover:underline">
            {showPreds ? "▾" : "▸"} Raw predicted rows ({detail.predRows.length})
          </button>
          {showPreds && (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr><th className="p-2">Label</th><th className="p-2">Qty</th><th className="p-2">UOM</th><th className="p-2">Rate</th><th className="p-2">Description</th></tr>
                </thead>
                <tbody>
                  {detail.predRows.map((p, i) => (
                    <tr key={i} className="border-t border-slate-100 align-top">
                      <td className="p-2 font-medium text-slate-800">{p.label}</td>
                      <td className="whitespace-nowrap p-2 text-slate-500">{num(p.qty)}</td>
                      <td className="p-2 text-slate-500">{p.uom}</td>
                      <td className="whitespace-nowrap p-2 text-slate-500">{p.rateUsd == null ? "" : `$${p.rateUsd}`}</td>
                      <td className="p-2 text-slate-400">{p.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </main>
  );
}
