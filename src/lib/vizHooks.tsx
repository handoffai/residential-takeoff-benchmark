"use client";

// Dependency-free animation primitives for the in-app charts.
//   useReveal              — flip false -> true when the element scrolls into view
//   usePrefersReducedMotion — honor the OS "reduce motion" setting
//   useCountUp             — animate a number from 0 to a target
//   BarValue / AnimatedNumber — components that each call useCountUp exactly once
//                               (so we never call a hook inside a .map loop)

import { useEffect, useRef, useState } from "react";
import { MOTION } from "@/lib/vizTokens";

// --- useReveal --------------------------------------------------------------
// Returns [ref, revealed]. `revealed` starts false and flips true the first
// time the node intersects the viewport. A double requestAnimationFrame after
// mount guarantees the from-state paints before the flip, so CSS transitions
// actually run even when the element is already in view on load.
export function useReveal<T extends Element = HTMLDivElement>(options?: {
  threshold?: number;
  once?: boolean;
}): [React.RefObject<T | null>, boolean] {
  const { threshold = 0.25, once = true } = options ?? {};
  const ref = useRef<T | null>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setRevealed(true);
      return;
    }
    let raf1 = 0;
    let raf2 = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            // Wait two frames so the initial (from) state has painted.
            raf1 = requestAnimationFrame(() => {
              raf2 = requestAnimationFrame(() => setRevealed(true));
            });
            if (once) observer.disconnect();
          } else if (!once) {
            setRevealed(false);
          }
        }
      },
      { threshold },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [threshold, once]);

  return [ref, revealed];
}

// --- usePrefersReducedMotion -----------------------------------------------
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}

// --- useCountUp -------------------------------------------------------------
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

export function useCountUp(
  target: number,
  opts?: { play?: boolean; reduced?: boolean; durationMs?: number; delayMs?: number },
): number {
  const { play = true, reduced = false, durationMs = MOTION.countUpMs, delayMs = 0 } = opts ?? {};
  const [value, setValue] = useState(reduced || !play ? target : 0);
  const startedRef = useRef(false);

  useEffect(() => {
    if (reduced || !play) {
      setValue(target);
      return;
    }
    startedRef.current = false;
    setValue(0);
    let raf = 0;
    let start = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = (now: number) => {
      if (!start) start = now;
      const t = Math.min(1, (now - start) / durationMs);
      setValue(target * easeOutCubic(t));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    timer = setTimeout(() => {
      raf = requestAnimationFrame(tick);
    }, delayMs);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [target, play, reduced, durationMs, delayMs]);

  return value;
}

// --- number-rendering components --------------------------------------------
// SVG <text> value for the bar chart (counts up a 0..1 ratio, shown as a %).
export function BarValue({
  value,
  x,
  y,
  play,
  reduced,
  delayMs,
  ...textProps
}: {
  value: number;
  x: number;
  y: number;
  play: boolean;
  reduced: boolean;
  delayMs?: number;
} & React.SVGProps<SVGTextElement>) {
  const v = useCountUp(value, { play, reduced, delayMs });
  return (
    <text x={x} y={y} {...textProps}>
      {(v * 100).toFixed(1)}%
    </text>
  );
}

// HTML span that counts up (used for table footers / stat chips if needed).
export function AnimatedNumber({
  value,
  play,
  reduced,
  delayMs,
  format = (v) => `${(v * 100).toFixed(1)}%`,
}: {
  value: number;
  play: boolean;
  reduced: boolean;
  delayMs?: number;
  format?: (v: number) => string;
}) {
  const v = useCountUp(value, { play, reduced, delayMs });
  return <span className="tabular-nums">{format(v)}</span>;
}
