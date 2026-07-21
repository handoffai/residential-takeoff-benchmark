"use client";

// ChartCard — the shell around every animated chart. It:
//   * runs the reveal-on-scroll animation (via useReveal) and hands the chart a
//     `revealed` flag through a render-prop child,
//   * exposes a Replay button that remounts the chart subtree (key={nonce}) so
//     the entry animation + count-ups fire again,
//   * hosts the ExportToolbar,
//   * respects prefers-reduced-motion (renders the final state instantly and
//     hides Replay).
//
// The chart components themselves live in page.tsx and take (revealed, reduced);
// this keeps a single copy of each chart that is both animated and exportable.

import { useState } from "react";
import { useReveal, usePrefersReducedMotion } from "@/lib/vizHooks";
import { ExportToolbar } from "@/components/ExportToolbar";

type ChartCardProps = {
  title: string;
  filename: string;
  getSvg: () => SVGSVGElement | null;
  csv?: () => string;
  caption?: React.ReactNode;
  children: (revealed: boolean, reduced: boolean) => React.ReactNode;
};

export function ChartCard({ title, filename, getSvg, csv, caption, children }: ChartCardProps) {
  const reduced = usePrefersReducedMotion();
  const [nonce, setNonce] = useState(0);

  return (
    <div className="border border-slate-200 rounded p-3">
      <div className="flex items-center justify-between gap-2 pb-2 flex-wrap">
        <div className="text-[10px] uppercase tracking-wide text-slate-500">{title}</div>
        <div className="flex items-center gap-2">
          {!reduced && (
            <button
              type="button"
              onClick={() => setNonce((n) => n + 1)}
              className="text-[10px] px-2 py-0.5 rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:border-slate-400 transition-colors"
              title="Replay the animation"
            >
              ↻ Replay
            </button>
          )}
          <ExportToolbar getSvg={getSvg} filename={filename} csv={csv} />
        </div>
      </div>
      <RevealHost key={nonce} reduced={reduced}>
        {children}
      </RevealHost>
      {caption}
    </div>
  );
}

function RevealHost({
  reduced,
  children,
}: {
  reduced: boolean;
  children: (revealed: boolean, reduced: boolean) => React.ReactNode;
}) {
  const [ref, revealed] = useReveal<HTMLDivElement>();
  return <div ref={ref}>{children(reduced ? true : revealed, reduced)}</div>;
}
