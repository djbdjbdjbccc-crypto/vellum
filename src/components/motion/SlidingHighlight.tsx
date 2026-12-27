import * as m from "motion/react-m";
import { useReducedMotion } from "motion/react";

export const settle = { type: "spring", stiffness: 520, damping: 38, mass: 0.7 } as const;
export function SlidingHighlight({ scope }: { scope: string }) {
  const reduce = useReducedMotion();
  return (
    <m.span
      aria-hidden="true"
      className="sliding-highlight"
      layoutId={reduce ? undefined : "selection-" + scope}
      transition={settle}
    />
  );
}
