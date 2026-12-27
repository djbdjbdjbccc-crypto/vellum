import { memo } from "react";
import * as m from "motion/react-m";
import { AnimatePresence, useReducedMotion } from "motion/react";

export const SlidingNumber = memo(function SlidingNumber({ value }: { value: number }) {
  const reduce = useReducedMotion();
  return (
    <span className="sliding-number">
      <span className="number-value">{value}</span>
      {!reduce && (
        <AnimatePresence initial={false}>
          <m.span
            key={value}
            aria-hidden="true"
            className="number-face"
            data-value={value}
            initial={{ y: "70%", opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: "-70%", opacity: 0, transition: { duration: 0.11 } }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          />
        </AnimatePresence>
      )}
    </span>
  );
});
