"use client";

import { motion } from "motion/react";
import type { ReactNode } from "react";

/*
 * Scroll-in reveal: 12px rise, 380ms ease-out, staggered by `index`.
 * Under prefers-reduced-motion it becomes a plain opacity fade: MotionProvider
 * sets reducedMotion="user", which makes the rise instant. Branching on the
 * preference here instead would render differently on the server, which
 * cannot know it, and break hydration.
 */
export function FadeUp({
  children,
  index = 0,
  className,
  as = "div",
}: {
  children: ReactNode;
  index?: number;
  className?: string;
  as?: "div" | "section" | "li" | "article";
}) {
  const Comp = motion[as];
  return (
    <Comp
      className={className}
      initial={{ opacity: 0, y: 12 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
      transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1], delay: index * 0.06 }}
    >
      {children}
    </Comp>
  );
}
