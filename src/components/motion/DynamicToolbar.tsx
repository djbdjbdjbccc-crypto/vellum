import { useLayoutEffect, useRef, type ReactNode } from "react";

// Measure the intrinsic child, never the animated box. Keep the same form and focus.
export function DynamicToolbar({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const inner = ref.current!,
      outer = inner.parentElement!;
    const observer = new ResizeObserver(() => {
      const w = inner.offsetWidth,
        h = inner.offsetHeight;
      if (!w || !h) return;
      outer.style.width = w + "px";
      outer.style.height = h + "px";
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="dynamic-toolbar">
      <div ref={ref}>{children}</div>
    </div>
  );
}
