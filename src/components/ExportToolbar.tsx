"use client";

// A small toolbar of export buttons for a single chart. Unified around
// getSvg: () => SVGSVGElement | null so it works for BOTH live inline SVG charts
// (getSvg returns a ref) and the on-demand-built heatmap twins (getSvg builds a
// detached SVG). Optional csv() enables a "Copy CSV" button for the heatmaps.

import { useState } from "react";
import { exportSvg, exportPng, copyText, type PngScale } from "@/lib/chartExport";

type Props = {
  getSvg: () => SVGSVGElement | null;
  filename: string;
  csv?: () => string;
};

export function ExportToolbar({ getSvg, filename, csv }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const run = async (label: string, fn: () => void | Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      console.error("Export failed:", err);
      // eslint-disable-next-line no-alert
      alert(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const btn =
    "text-[10px] px-2 py-0.5 rounded border border-slate-300 bg-white text-slate-600 " +
    "hover:bg-slate-50 hover:border-slate-400 disabled:opacity-50 disabled:cursor-wait transition-colors";

  const doPng = (scale: PngScale) =>
    run(`png${scale}`, () => {
      const svg = getSvg();
      if (!svg) throw new Error("Chart not ready");
      return exportPng(svg, filename, scale);
    });

  return (
    <div className="flex items-center gap-1">
      <span className="text-[9px] uppercase tracking-wide text-slate-400 pr-0.5">Export</span>
      <button
        type="button"
        className={btn}
        disabled={busy != null}
        title="Download scalable vector (highest quality)"
        onClick={() =>
          run("svg", () => {
            const svg = getSvg();
            if (!svg) throw new Error("Chart not ready");
            exportSvg(svg, filename);
          })
        }
      >
        SVG
      </button>
      <button type="button" className={btn} disabled={busy != null} title="PNG at 2x resolution" onClick={() => doPng(2)}>
        PNG 2×
      </button>
      <button type="button" className={btn} disabled={busy != null} title="PNG at 4x resolution" onClick={() => doPng(4)}>
        PNG 4×
      </button>
      {csv && (
        <button
          type="button"
          className={btn}
          disabled={busy != null}
          title="Copy the underlying data as CSV"
          onClick={() =>
            run("csv", async () => {
              const result = await copyText(csv(), `${filename}.csv`);
              if (result === "copied") {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }
            })
          }
        >
          {copied ? "Copied ✓" : "Copy CSV"}
        </button>
      )}
    </div>
  );
}
