// Shared motion tokens for the in-app chart animations. Pure constants, no
// imports — safe to use from any client component. Color/identity lives in
// palette.ts (import { isH1 } from "@/lib/palette"); this file owns TIMING only.

export const H1_SLUG = "handoff/handoff-h1";

// All durations in milliseconds.
export const MOTION = {
  barGrowMs: 700, // a bar growing from 0 to full width
  barStaggerMs: 80, // delay between consecutive bars
  lineDrawMs: 1100, // a polyline drawing itself on
  markerPopMs: 300, // a scatter/line marker popping in
  markerStaggerMs: 60,
  cellStepMs: 45, // per-cell delay in a heatmap diagonal cascade
  cellFadeMs: 300, // a single heatmap cell fading in
  countUpMs: 900, // numeric count-up
} as const;

// easeOutQuint-ish — quick out, gentle settle. Used for CSS transitions.
export const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
