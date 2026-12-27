import { useLayoutEffect, useRef, useState, type ReactNode, type ComponentProps } from "react";
import { AnimatePresence, useIsPresent, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";

const enter = { duration: 0.18, ease: [0.2, 0.75, 0.25, 1] } as const;
const leave = { duration: 0.12, ease: "easeOut" } as const;

export function SurfacePresence({ children }: { children: ReactNode }) {
  return <AnimatePresence initial={false}>{children}</AnimatePresence>;
}

function useSurface() {
  const live = useIsPresent(),
    reduce = useReducedMotion();
  return {
    initial: reduce ? false : { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0, transition: reduce ? { duration: 0 } : leave },
    transition: reduce ? { duration: 0 } : enter,
    ...(!live ? { inert: "", "aria-hidden": true, "data-exiting": true } : {}),
  };
}

export function Backdrop(props: ComponentProps<typeof m.div>) {
  return <m.div {...props} {...useSurface()} />;
}
export function Shade(props: ComponentProps<typeof m.button>) {
  return <m.button {...props} {...useSurface()} />;
}
export function ModalPanel(props: ComponentProps<typeof m.div>) {
  const reduce = useReducedMotion();
  return (
    <m.div
      {...props}
      initial={reduce ? false : { scale: 0.98 }}
      animate={{ scale: 1 }}
      exit={{ scale: reduce ? 1 : 0.985, transition: reduce ? { duration: 0 } : leave }}
      transition={enter}
    />
  );
}
export function Toast(props: ComponentProps<typeof m.div>) {
  const reduce = useReducedMotion();
  return (
    <m.div
      {...props}
      {...useSurface()}
      layout={reduce ? false : "position"}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: reduce ? 0 : -4, transition: reduce ? { duration: 0 } : leave }}
    />
  );
}

// One plain DOM host for both peek modes. No presence or layout tree around the editor.
// The scrim is a sibling. Only animate the shell, keeping selection and undo history intact.
type Peek = { path: string; mode: "center" | "side" };
export function PeekSurface({
  path,
  mode,
  close,
  children,
}: {
  path: string | null;
  mode: Peek["mode"];
  close: () => void;
  children: (p: Peek) => ReactNode;
}) {
  const [last, remember] = useState<Peek | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const current = path ? { path, mode } : last;
  const center = current?.mode === "center";
  const previous = useRef<DOMRect>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (path) remember({ path, mode });
    else if (reduce) {
      remember(null);
      previous.current = undefined;
      return;
    }
    const bounds = el.getBoundingClientRect();
    const from = previous.current;
    if (path) previous.current = bounds;
    if (reduce) return;
    const rest = { opacity: 1, transform: "none" };
    const edge = { opacity: 0, transform: center ? "scale(.98)" : "translateX(36px)" };
    const start =
      from && path
        ? { opacity: 1, transform: `translate(${from.x - bounds.x}px,${from.y - bounds.y}px)` }
        : edge;
    const animation = el.animate(path ? [start, rest] : [rest, edge], {
      duration: path ? 180 : 120,
      easing: "cubic-bezier(.2,.75,.25,1)",
      fill: "backwards",
    });
    if (!path)
      animation.onfinish = () => {
        remember(null);
        previous.current = undefined;
      };
    return () => animation.cancel();
  }, [path, mode, reduce, center]);
  return (
    <>
      <SurfacePresence>
        {path && center && (
          <Backdrop key="scrim" className="vellum-modal-backdrop peek-scrim" onClick={close} />
        )}
      </SurfacePresence>
      {current && (
        <div
          ref={ref}
          className={center ? "vellum-modal peek-center" : "vellum-side-peek"}
          {...(!path ? { inert: "", "aria-hidden": true, "data-exiting": true } : {})}
        >
          {children(current)}
        </div>
      )}
    </>
  );
}
