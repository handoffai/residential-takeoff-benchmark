// H1-vs-the-field color system — the single source of truth for chart colors
// across the app AND the Remotion video project.
//
// ZERO-DEPENDENCY (plain constants + pure functions) so it can be imported by
// the Next app and copied verbatim into the isolated remotion/ project.
//
// Aesthetic: adapted from Anthropic's warm, editorial look (ivory "paper"
// backgrounds, warm near-black ink, a restrained coral accent, muted earth-tone
// secondaries) — but keeping Handoff's brand green as the hero reserved for H1.
// Green = H1 only; competitors sit in a muted, warm, GREEN-FREE earth field so
// H1 is unmistakably the standout.

// --- H1 signature (Handoff brand green) ------------------------------------

export const H1 = {
  base: "#00B25F", // mascot body green — H1 hero accent
  hover: "#009A52",
  deep: "#0A6B3B", // deep brand green — rings / emphasis
  ink: "#063D24", // dark green — H1 label text (reads on ivory)
  tint: "#E4F3E9", // soft green wash — H1 row/column fill
  glow: "rgba(0, 178, 95, 0.30)",
} as const;

// --- Competitor field (muted warm earth tones, green-free) ------------------
// Keyed by the SLASH-form model key exactly as /api/runs returns it.

export const COMPETITOR_COLORS: Record<string, string> = {
  "anthropic/claude-fable-5": "#C17A5B", // clay
  "anthropic/claude-opus-4-8": "#6F8595", // slate blue
  "anthropic/claude-opus-4-7": "#6F8595",
  "anthropic/claude-sonnet-4-6": "#9B8B76", // taupe
  "openai/gpt-5.6": "#A67C93", // muted mauve
  "openai/gpt-5.5": "#A67C93",
  "together/deepseek-ai/DeepSeek-V4-Pro": "#B87066", // dusty rose
  "together/moonshotai/Kimi-K2.6": "#BFA05A", // ochre
  "together/zai-org/GLM-5.2": "#8C8579", // stone
};

export const COMPETITOR_FIELD = [
  "#C17A5B",
  "#6F8595",
  "#9B8B76",
  "#A67C93",
  "#BFA05A",
  "#B87066",
  "#8C8579",
] as const;

// Human estimator = warm neutral reference, not a rival model.
export const REFERENCE_COLOR = "#A8A29E"; // warm stone gray

// --- Semantic tokens (warm) -------------------------------------------------

export const TOKENS = {
  paper: "#F4F1EA", // warm ivory — full-frame video background
  surface: "#FBF9F4", // slightly lighter card surface on paper
  chartBg: "#FFFFFF", // app charts + exported SVG/PNG stay crisp white
  grid: "#E5E0D5", // warm gridlines
  axis: "#9A9384", // warm axis labels
  ink: "#1A1915", // warm near-black
  text: "#252420",
  textSoft: "#5C574C",
  cardBorder: "#E7E2D6",
  leaderRing: "#3D3A34", // warm dark ring when a COMPETITOR leads
  h1Ring: "#0A6B3B", // brand green ring when H1 leads
  callout: "#CC785C", // Anthropic-style coral — annotations / speed emphasis
} as const;

// Coverage vs precision: colorblind-safe blue / coral pair (green stays H1's).
export const SERIES = { coverage: "#4E7CA8", precision: "#CC785C" } as const;

// --- Human-readable model labels -------------------------------------------

export const MODEL_LABELS: Record<string, string> = {
  "handoff/handoff-h1": "H1",
  "human/human-estimator": "Human estimator",
  "anthropic/claude-fable-5": "Claude Fable 5",
  "anthropic/claude-opus-4-8": "Claude Opus 4.8",
  "anthropic/claude-opus-4-7": "Claude Opus 4.7",
  "anthropic/claude-sonnet-4-6": "Claude Sonnet 4.6",
  "openai/gpt-5.6": "GPT-5.6",
  "openai/gpt-5.5": "GPT-5.5",
  "together/deepseek-ai/DeepSeek-V4-Pro": "DeepSeek V4 Pro",
  "together/moonshotai/Kimi-K2.6": "Kimi K2.6",
  "together/zai-org/GLM-5.2": "GLM 5.2",
};

// --- Identity + color helpers ----------------------------------------------

export function isH1(modelKey: string): boolean {
  return /handoff[-/]?h1$/i.test(modelKey.trim());
}
export function isReference(modelKey: string): boolean {
  return /human[-/]/i.test(modelKey.trim());
}
export function colorForModel(modelKey: string, fallbackIndex = 0): string {
  if (isH1(modelKey)) return H1.base;
  if (isReference(modelKey)) return REFERENCE_COLOR;
  return COMPETITOR_COLORS[modelKey] ?? COMPETITOR_FIELD[fallbackIndex % COMPETITOR_FIELD.length];
}
export function labelForModel(modelKey: string): string {
  return MODEL_LABELS[modelKey] ?? modelKey.split("/").slice(-1)[0];
}

// --- Heatmap ramp -----------------------------------------------------------
// Single-hue sequential green ramp, tuned to read on both white and ivory.
// Monotonic lightness (96% -> 30%) => colorblind-safe by luminance.

export function heatColor(v: number): string {
  const c = Math.max(0, Math.min(1, v));
  const sat = 32 + 56 * c;
  const light = 95 - 63 * c;
  return `hsl(152, ${sat}%, ${light}%)`;
}
export function heatTextColor(v: number): string {
  const c = Math.max(0, Math.min(1, v));
  return c > 0.6 ? "#FFFFFF" : "#1A1915";
}
