import type { ReactNode } from "react";
import { AnimatePresence, useIsPresent, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";

function Region({ children, instant }: { children: ReactNode; instant: boolean }) {
  const active = useIsPresent();
  return (
    <m.div
      className="vellum-disclosure"
      initial={instant ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      exit={{ height: 0, opacity: 0, transition: { duration: 0.12 } }}
      {...(!active ? { inert: "", "aria-hidden": true, "data-exiting": true } : {})}
    >
      {children}
    </m.div>
  );
}

export function Disclosure({
  open,
  children,
  instant = false,
}: {
  open: boolean;
  children: ReactNode;
  instant?: boolean;
}) {
  const reduce = useReducedMotion();
  if (reduce) return open ? <div className="vellum-disclosure">{children}</div> : null;
  return (
    <AnimatePresence initial={false}>
      {open && (
        <Region key="content" instant={instant}>
          {children}
        </Region>
      )}
    </AnimatePresence>
  );
}
