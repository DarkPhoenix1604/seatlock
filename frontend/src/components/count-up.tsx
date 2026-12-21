"use client";

import { useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";

import { formatCount } from "@/lib/format";

/**
 * A number that counts up once, the first time it scrolls into view. The
 * digits are written straight to the DOM each frame (no React re-renders),
 * and screen readers get the final value from a hidden twin.
 */
export function CountUp({ value, durationMs = 1_100 }: { value: number; durationMs?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduce) {
      el.textContent = formatCount(value);
      return;
    }
    let frame = 0;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const start = performance.now();
      const tick = (time: number) => {
        const progress = Math.min(1, (time - start) / durationMs);
        el.textContent = formatCount(Math.round(value * (1 - (1 - progress) ** 3)));
        if (progress < 1) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [value, durationMs, reduce]);

  return (
    <>
      <span ref={ref} aria-hidden="true">
        0
      </span>
      <span className="sr-only">{formatCount(value)}</span>
    </>
  );
}
