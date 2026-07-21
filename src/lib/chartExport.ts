// Dependency-free, highest-quality chart export.
//   exportSvg  — true vector, infinite resolution
//   exportPng  — rasterized from vector space at an integer scale (crisp 2x/4x)
//   buildHeatmapSvg / buildHeatmapCsv — SVG twin + CSV for the HTML-table heatmaps
//
// No html2canvas, no chart library. All native DOM: cloneNode, XMLSerializer,
// canvas 2D, Blob, URL.createObjectURL.

import { heatColor, heatTextColor, TOKENS, H1 } from "@/lib/palette";

const SVG_NS = "http://www.w3.org/2000/svg";
const FONT_STACK =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

export type PngScale = 2 | 3 | 4;

function intrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { width: vb.width, height: vb.height };
  const w = Number(svg.getAttribute("width")) || svg.clientWidth || 800;
  const h = Number(svg.getAttribute("height")) || svg.clientHeight || 600;
  return { width: w, height: h };
}

// Clone the <svg> into a standalone document string. The app's inline charts
// already carry explicit presentation attributes (fill/stroke/font-*), so no
// getComputedStyle inlining is needed — we only make the root self-describing.
export function serialize(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const { width, height } = intrinsicSize(svg);
  clone.setAttribute("xmlns", SVG_NS);
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.removeAttribute("class"); // drop Tailwind layout classes (w-full h-auto)
  clone.removeAttribute("style");
  if (!clone.getAttribute("font-family")) clone.setAttribute("font-family", FONT_STACK);
  // Strip animation-only inline styles + classes from every descendant so the
  // export always snapshots the FINAL chart state (full-width bars, drawn
  // lines, opaque cells) even if the user exports mid-animation. The live
  // charts encode all real visuals as attributes (fill/stroke/…), never as
  // inline style, so this is safe.
  clone.querySelectorAll("*").forEach((node) => {
    node.removeAttribute("style");
    node.removeAttribute("class");
  });
  const xml = new XMLSerializer().serializeToString(clone);
  return '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' + xml;
}

export function ensureExt(name: string, ext: string): string {
  return name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`;
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke on the next tick so the download has time to start.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSvg(svg: SVGSVGElement, filename: string): void {
  const blob = new Blob([serialize(svg)], { type: "image/svg+xml;charset=utf-8" });
  triggerDownload(blob, ensureExt(filename, "svg"));
}

// Rasterize from the vector viewBox coordinate space at an integer scale — NOT
// by upscaling the CSS-rendered bitmap — so 2x/3x/4x stay crisp. A white ground
// is painted first because PNG is transparent by default.
export async function exportPng(
  svg: SVGSVGElement,
  filename: string,
  scale: PngScale = 2,
): Promise<void> {
  const { width, height } = intrinsicSize(svg);
  const xml = serialize(svg);
  // Same-origin URL-encoded data URI: no tainted canvas, no btoa unicode pitfalls.
  const uri = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  const img = new Image();
  img.decoding = "sync";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to load SVG for rasterization"));
    img.src = uri;
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("canvas.toBlob returned null");
  triggerDownload(blob, ensureExt(filename, "png"));
}

// --- clipboard / CSV --------------------------------------------------------

export async function copyText(text: string, csvFilename = "data.csv"): Promise<"copied" | "downloaded"> {
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return "copied";
    }
  } catch {
    /* fall through to download */
  }
  downloadCsv(text, csvFilename);
  return "downloaded";
}

export function downloadCsv(text: string, filename: string): void {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  triggerDownload(blob, ensureExt(filename, "csv"));
}

// --- heatmap SVG twin (for the HTML-table heatmaps) -------------------------

export type HeatmapCell = { value: number | null; display: string; leader?: boolean; isH1Col?: boolean };
export type HeatmapRow = { label: string; cells: HeatmapCell[] };
export type HeatmapSpec = {
  title?: string;
  corner: string; // top-left header, e.g. "Trade" or "Case"
  columns: Array<{ label: string; isH1?: boolean }>;
  rows: HeatmapRow[];
  footer?: { label: string; cells: HeatmapCell[] };
  cellSize?: number;
};

function el(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}
function textEl(x: number, y: number, s: string, attrs: Record<string, string | number> = {}): SVGElement {
  const t = el("text", { x, y, "font-family": FONT_STACK, ...attrs });
  t.textContent = s;
  return t;
}

// Build a pure <rect>+<text> SVG that mirrors an on-screen heatmap table.
// Deliberately NOT a <foreignObject> of the HTML table — foreignObject
// rasterizes blank in Safari and can taint the canvas.
export function buildHeatmapSvg(spec: HeatmapSpec): SVGSVGElement {
  const cell = spec.cellSize ?? 42;
  const gap = 3;
  const labelColW = 132;
  const headerH = 96; // room for 45deg-rotated column labels
  const titleH = spec.title ? 30 : 0;
  const footerH = spec.footer ? cell + gap : 0;
  const pad = 12;
  const cols = spec.columns.length;
  const width = pad + labelColW + cols * (cell + gap) + pad;
  const bodyTop = pad + titleH + headerH;
  const height = bodyTop + spec.rows.length * (cell + gap) + footerH + pad;

  const svg = el("svg", {
    xmlns: SVG_NS,
    viewBox: `0 0 ${width} ${height}`,
    width,
    height,
    "font-family": FONT_STACK,
  }) as SVGSVGElement;

  svg.appendChild(el("rect", { x: 0, y: 0, width, height, fill: TOKENS.chartBg }));

  if (spec.title) {
    svg.appendChild(
      textEl(pad, pad + 18, spec.title, { "font-size": 14, "font-weight": 600, fill: TOKENS.text }),
    );
  }

  // Rotated column headers, pivoted at the bottom-left of each column.
  spec.columns.forEach((col, c) => {
    const cx = pad + labelColW + c * (cell + gap) + 12;
    const cy = pad + titleH + headerH - 6;
    svg.appendChild(
      textEl(cx, cy, col.label, {
        "font-size": 11,
        fill: col.isH1 ? H1.ink : TOKENS.textSoft,
        "font-weight": col.isH1 ? 700 : 400,
        transform: `rotate(-45 ${cx} ${cy})`,
        "text-anchor": "start",
      }),
    );
  });

  const drawCellRow = (cells: HeatmapCell[], y: number) => {
    cells.forEach((cellData, c) => {
      const x = pad + labelColW + c * (cell + gap);
      const v = cellData.value;
      const empty = v == null;
      svg.appendChild(
        el("rect", {
          x,
          y,
          width: cell,
          height: cell,
          rx: 4,
          fill: empty ? "#F8FAFC" : heatColor(v),
          stroke: cellData.leader ? (cellData.isH1Col ? TOKENS.h1Ring : TOKENS.leaderRing) : "none",
          "stroke-width": cellData.leader ? 2 : 0,
        }),
      );
      svg.appendChild(
        textEl(x + cell / 2, y + cell / 2 + 4, cellData.display, {
          "font-size": 11,
          "text-anchor": "middle",
          fill: empty ? "#CBD5E1" : heatTextColor(v),
          "font-weight": cellData.leader ? 700 : 400,
        }),
      );
    });
  };

  spec.rows.forEach((row, r) => {
    const y = bodyTop + r * (cell + gap);
    svg.appendChild(
      textEl(pad + labelColW - 8, y + cell / 2 + 4, row.label, {
        "font-size": 12,
        "text-anchor": "end",
        fill: TOKENS.textSoft,
        "font-weight": 500,
      }),
    );
    drawCellRow(row.cells, y);
  });

  if (spec.footer) {
    const y = bodyTop + spec.rows.length * (cell + gap);
    svg.appendChild(
      textEl(pad + labelColW - 8, y + cell / 2 + 4, spec.footer.label, {
        "font-size": 11,
        "text-anchor": "end",
        fill: TOKENS.axis,
        "font-weight": 600,
      }),
    );
    spec.footer.cells.forEach((cellData, c) => {
      const x = pad + labelColW + c * (cell + gap);
      svg.appendChild(
        textEl(x + cell / 2, y + cell / 2 + 4, cellData.display, {
          "font-size": 11,
          "text-anchor": "middle",
          fill: TOKENS.text,
          "font-weight": 600,
        }),
      );
    });
  }

  return svg;
}

export function buildHeatmapCsv(spec: HeatmapSpec): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const num = (v: number | null) => (v == null ? "" : v.toFixed(4));
  const lines: string[] = [];
  lines.push([spec.corner, ...spec.columns.map((c) => c.label)].map(esc).join(","));
  for (const row of spec.rows) {
    lines.push([esc(row.label), ...row.cells.map((c) => num(c.value))].join(","));
  }
  if (spec.footer) {
    lines.push([esc(spec.footer.label), ...spec.footer.cells.map((c) => num(c.value))].join(","));
  }
  return lines.join("\n");
}
