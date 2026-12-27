import { useEffect, useState, useMemo, useRef, useLayoutEffect, type PointerEvent } from "react";
import { Focus, Minus, Plus, RotateCcw, Maximize, Download, Undo2 } from "lucide-react";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { display, type Knowledge, type Space, type Topic, type Edit, type Point } from "./model";
import { arrange, bounds, connector, wrapTitle, type Mode } from "./layout";
import { exportMap } from "./export";
const palette = ["#4f60cb", "#038175", "#bb6728", "#9c50ad", "#486f9e", "#c05b70"];
const light = ["#adb5ff", "#69d7c3", "#ffba72", "#e0a0f3", "#9ecaff", "#ff9bb8"];
type Transform = Point & { scale: number };
type Move = {
  id?: string;
  start: Point;
  origin: Transform;
  offset: Point;
  delta: Point;
  moved: boolean;
};
export function Diagram({
  g,
  space,
  mode,
  selected,
  pick,
  modify,
  reset,
  match,
}: {
  g: Knowledge;
  space: Space;
  mode: Mode;
  selected?: Topic;
  pick: (t?: Topic, edit?: boolean) => void;
  modify: (id: string, patch: Edit) => void;
  reset: () => void;
  match?: Topic;
}) {
  const theme = useWorkspaceStore((s) => s.theme),
    notify = useWorkspaceStore((s) => s.notify);
  const dark = theme === "dark",
    colors = dark ? light : palette;
  const box = useRef<HTMLDivElement>(null),
    group = useRef<SVGGElement>(null);
  const [focus, center] = useState(g.root.id);
  const camera = useRef<Transform>({ x: 0, y: 0, scale: 1 });
  const destination = useRef<Transform>();
  const frame = useRef(0);
  const percent = useRef<HTMLButtonElement>(null);
  function stop() {
    cancelAnimationFrame(frame.current);
    destination.current = undefined;
  }
  useLayoutEffect(() => stop, []);
  function paint(value: Transform) {
    camera.current = value;
    group.current?.setAttribute("transform", `translate(${value.x} ${value.y}) scale(${value.scale})`);
    const label = Math.round(value.scale * 100) + "%";
    if (percent.current && percent.current.textContent !== label) percent.current.textContent = label;
  }
  function go(target: Transform, smooth = true) {
    stop();
    const start = camera.current;
    if (!smooth || matchMedia("(prefers-reduced-motion: reduce)").matches) return paint(target);
    destination.current = target;
    const time = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - time) / 200));
      if (t === 1) {
        paint(target);
        destination.current = undefined;
        return;
      }
      const blend = 1 - (1 - t) ** 3;
      paint({
        x: start.x + (target.x - start.x) * blend,
        y: start.y + (target.y - start.y) * blend,
        scale: start.scale + (target.scale - start.scale) * blend,
      });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }
  const [size, resize] = useState({ width: 0, height: 0 });
  const gesture = useRef<Move | null>(null);
  const [drag, move] = useState<Move | null>(null);
  const [expand, unfold] = useState(new Set<string>());
  const positions = useMemo(
    () => arrange(g, space, mode, focus, expand),
    [g, space, mode, focus, expand],
  );
  const items = Array.from(positions.values());
  const rect = bounds(items);
  const start = positions.values().next().value!;
  function fit(smooth = true) {
    if (!size.width || !size.height) return;
    const k = Math.min(1.12, size.width / rect.width, size.height / rect.height);
    go(
      {
        x: size.width / 2 - (rect.x + rect.width / 2) * k,
        y: size.height / 2 - (rect.y + rect.height / 2) * k,
        scale: k || 1,
      },
      smooth,
    );
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) =>
      resize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    fit(group.current?.hasAttribute("transform"));
  }, [mode, size.width, size.height, focus, g, items.length]);
  useEffect(() => {
    if (!match || !g.nodes.has(match.id)) return;
    if (!positions.has(match.id)) {
      center(g.root.id);
      const parents = new Set<string>();
      let p = match.parent;
      while (p) {
        parents.add(p);
        p = g.nodes.get(p)?.parent;
      }
      if ([...parents].some((id) => !expand.has(id))) unfold(parents);
      return;
    }
    const pos = positions.get(match.id)!;
    go({ x: size.width / 2 - pos.x, y: size.height / 2 - pos.y, scale: 1 });
  }, [match, expand, focus, size.width, size.height]);
  function zoom(factor: number, x = size.width / 2, y = size.height / 2, smooth = true) {
    const old = destination.current ?? camera.current;
    const scale = Math.max(0.015, Math.min(3, factor === 0 ? 1 : old.scale * factor));
    go(
      {
        scale,
        x: x - ((x - old.x) * scale) / old.scale,
        y: y - ((y - old.y) * scale) / old.scale,
      },
      smooth,
    );
  }
  useEffect(() => {
    const el = box.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const b = el.getBoundingClientRect();
      stop();
      zoom(e.deltaY > 0 ? 0.88 : 1.14, e.clientX - b.x, e.clientY - b.y, false);
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  function down(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest("[data-controls]")) return;
    const id = target.closest<SVGGElement>("[data-node]")?.dataset.node;
    stop();
    gesture.current = {
      id,
      start: { x: e.clientX, y: e.clientY },
      origin: camera.current,
      offset: (id && space.edits[id]?.positions?.[mode]) || { x: 0, y: 0 },
      delta: { x: 0, y: 0 },
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function motion(e: PointerEvent) {
    const m = gesture.current;
    if (!m) return;
    const dx = e.clientX - m.start.x,
      dy = e.clientY - m.start.y;
    if (!m.moved && Math.hypot(dx, dy) < 4) return;
    m.moved = true;
    if (!m.id || m.id === start.t.id) paint({ ...m.origin, x: m.origin.x + dx, y: m.origin.y + dy });
    else {
      m.delta = { x: dx / m.origin.scale, y: dy / m.origin.scale };
      move({ ...m });
    }
  }
  const last = useRef<{ id?: string; time: number }>();
  const delayed = useRef<number>();
  useEffect(() => () => clearTimeout(delayed.current), []);
  function end() {
    const m = gesture.current;
    gesture.current = null;
    move(null);
    if (!m) return;
    if (!m.moved) {
      const now = performance.now();
      const twice = last.current?.id === m.id && now - (last.current?.time || 0) < 400;
      clearTimeout(delayed.current);
      const clicked = m.id ? g.nodes.get(m.id) : undefined;
      if (twice || !clicked) pick(clicked, twice);
      else delayed.current = window.setTimeout(() => pick(clicked), 240);
      last.current = { id: m.id, time: now };
    } else if (m.id && m.id !== start.t.id) {
      modify(m.id, {
        positions: {
          ...space.edits[m.id]?.positions,
          [mode]: { x: m.offset.x + m.delta.x, y: m.offset.y + m.delta.y },
        },
      });
    }
  }
  const at = (id: string) => {
    const p = positions.get(id)!;
    return drag?.id === id ? { ...p, x: p.x + drag.delta.x, y: p.y + drag.delta.y } : p;
  };
  const network = mode === "network";
  const edges = network ? g.relations.filter((r) => positions.has(r.from) && positions.has(r.to)) : [];
  const connected = new Set(
    edges.flatMap((e) => (e.from === selected?.id ? [e.to] : e.to === selected?.id ? [e.from] : [])),
  );
  return (
    <div className="km-diagram" ref={box}>
      <svg
        className="km-svg"
        role="group"
        aria-label={network ? "知识网络画布" : "思维导图画布"}
        width="100%"
        height="100%"
        onPointerDown={down}
        onPointerMove={motion}
        onPointerUp={end}
        onPointerCancel={() => {
          move(null);
          gesture.current = null;
        }}
      >
        <g ref={group} fontFamily="Microsoft YaHei, sans-serif">
          {items.map(({ t, color }) =>
            t.parent && positions.has(t.parent) ? (
              <path
                key={t.id}
                d={connector(at(t.parent), at(t.id), mode)}
                fill="none"
                stroke={colors[color % colors.length]}
                opacity={network ? 0.24 : 0.52}
                strokeWidth={2}
              />
            ) : null,
          )}
          {edges.map((e) => (
            <path
              key={e.from + ":" + e.to}
              d={connector(at(e.from), at(e.to), "network")}
              stroke={dark ? "#ffb96c" : "#db7633"}
              fill="none"
              strokeWidth="2.5"
              strokeDasharray="6 4"
            >
              <title>{e.reason}</title>
            </path>
          ))}
          {items.map(({ t, color }) => {
            const root = t === start.t;
            const pos = at(t.id);
            const tint = root ? colors[0] : colors[color % colors.length];
            const chosen = selected?.id === t.id;
            const lines = wrapTitle(display(t, space));
            const folded = !positions.has(t.children[0]);
            return (
              <g
                key={t.id}
                transform={"translate(" + pos.x + " " + pos.y + ")"}
                data-node={t.id}
                role="button"
                tabIndex={0}
                aria-label={display(t, space)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    pick(t, e.shiftKey);
                  }
                }}
              >
                <title>{display(t, space)}</title>
                <rect
                  x={-88}
                  y={-24}
                  width={176}
                  height={48}
                  rx={11}
                  fill={root ? "#4952b6" : dark ? "#21242e" : "#fff"}
                  stroke={connected.has(t.id) ? "#df842a" : tint}
                  strokeWidth={chosen ? 3 : 1.4}
                />
                {!root && <rect x={-81} y={-10} width={3.5} height={20} rx={2} fill={tint} />}
                {lines.map((line, i) => (
                  <text
                    key={i}
                    x={0}
                    y={lines.length === 1 ? 5 : i * 18 - 4}
                    textAnchor="middle"
                    fontWeight={t.children.length ? 650 : 500}
                    fontSize={13}
                    fill={root ? "#fff" : dark ? "#f3f5f9" : "#24273c"}
                  >
                    {line}
                  </text>
                ))}
                {space.edits[t.id]?.memo && <circle cx={77} cy={-15} r={3} fill="#ed9333" />}
                {!root && t.children.length > 0 && (
                  <g
                    data-controls="fold"
                    role="button"
                    aria-label={(folded ? "展开" : "折叠") + t.title}
                    onClick={() => {
                      const remaining = new Set(expand);
                      remaining.delete(t.id);
                      unfold(remaining);
                      modify(t.id, { fold: !folded });
                    }}
                  >
                    <circle cx={88} cy={0} r={10} fill={dark ? "#22252c" : "#fff"} stroke={tint} />
                    <text x={88} y={4} fill={tint} fontSize={13} textAnchor="middle">
                      {folded ? "+" : "−"}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="km-tools">
        <button title="缩小" onClick={() => zoom(0.8)}>
          <Minus size={14} />
        </button>
        <button ref={percent} title="还原为 100%" onClick={() => zoom(0)}>
          100%
        </button>
        <button title="放大" onClick={() => zoom(1.25)}>
          <Plus size={14} />
        </button>
        <button title="适应画布" onClick={() => fit()}>
          <Maximize size={14} />
        </button>
        {focus !== g.root.id ? (
          <button onClick={() => center(g.root.id)}>
            <Undo2 size={14} />
            全图
          </button>
        ) : selected?.children.length ? (
          <button onClick={() => center(selected.id)}>
            <Focus size={14} />
            聚焦分支
          </button>
        ) : null}
        <button
          title="恢复当前布局的自动排版"
          onClick={() => {
            reset();
            unfold(new Set());
            center(g.root.id);
          }}
        >
          <RotateCcw size={14} />
          重排
        </button>
        <select
          aria-label="导出图像"
          value=""
          onChange={(e) => {
            if (e.target.value && group.current)
              void exportMap(
                space.name,
                e.target.value as "png" | "svg",
                group.current,
                rect,
                dark ? "#17191f" : "#ffffff",
              ).catch((err) => notify(String(err), "error"));
          }}
        >
          <option value="">导出图像</option>
          <option value="svg">SVG</option>
          <option value="png">PNG</option>
        </select>
      </div>
      <small className="km-hint">
        {network ? "虚线表示跨主题关联，点击节点查看依据" : "拖动节点调整位置 · 双击编辑 · 滚轮缩放"}
      </small>
    </div>
  );
}
