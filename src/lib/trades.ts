// Canonical "major trade" taxonomy for the trade-breakdown view.
//
// The LLM judge groups items by the GT's free-text "Group" column, so section
// labels vary across files and models ("Concrete" vs "Foundation", "Windows"
// vs "Doors", "Tile" vs "Flooring", ...). We fold those into a fixed set of
// major trades so the breakdown is comparable across runs. Anything that
// doesn't map to a major trade (Cabinets, Countertops, Appliances, Specialties,
// Excavation, Landscaping, ...) is intentionally dropped — the goal is a
// readable head-to-head on the trades that dominate a residential estimate.

export const MAJOR_TRADES = [
  "Concrete",
  "Framing",
  "Roofing",
  "Siding",
  "Insulation",
  "Drywall",
  "Windows & Doors",
  "Painting",
  "Flooring",
  "Plumbing",
  "Electrical",
  "HVAC",
] as const;

export type MajorTrade = (typeof MAJOR_TRADES)[number];

// Keyword → canonical trade. Ordered: first hit wins. Matching is done on a
// lowercased section label, so "Concrete & Foundation", "Windows/Doors",
// "Rough Plumbing", etc. all resolve.
const TRADE_KEYWORDS: Array<[MajorTrade, string[]]> = [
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

export function canonicalTrade(section: string): MajorTrade | null {
  const s = section.toLowerCase();
  for (const [trade, keywords] of TRADE_KEYWORDS) {
    if (keywords.some((k) => s.includes(k))) return trade;
  }
  return null;
}

// Raw, additively-aggregatable counts for one trade. We carry counts (not
// ratios) so they can be summed across the several judge sections that fold
// into one trade, and across multiple runs, before computing coverage /
// precision / score at the end.
export type TradeCounts = {
  gt: number; // total GT items in this trade
  matchedGt: number; // GT items the model matched (gtCount - unmatchedGtIndices)
  comparisons: number; // matched comparisons (the precision denominator)
  within25: number; // matched comparisons with abs_pct_error <= 25%
};

export function emptyTradeCounts(): TradeCounts {
  return { gt: 0, matchedGt: 0, comparisons: 0, within25: 0 };
}
