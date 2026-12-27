import type { Knowledge, Point, Space, Topic, Layout } from "./model";
export type Mode = Layout | "network";
export interface Positioned extends Point {
  t: Topic;
  color: number;
}
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function bounds(nodes: Positioned[]): Bounds {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const n of nodes) {
    left = Math.min(left, n.x);
    right = Math.max(right, n.x);
    top = Math.min(top, n.y);
    bottom = Math.max(bottom, n.y);
  }
  return { x: left - 124, y: top - 58, width: right - left + 248, height: bottom - top + 116 };
}

// Allocate one slot per visible leaf. No simulation or idle animation loop.
export function arrange(g: Knowledge, s: Space, mode: Mode, focus: string, expand: Set<string>) {
  const root = g.nodes.get(focus) || g.root;
  const items: { t: Topic; lane: number; level: number; color: number }[] = [];
  let leaves = 0;
  const visit = (t: Topic, level: number, color: number): number => {
    const first = leaves;
    const auto =
      g.nodes.size > 64 &&
      level >= 1 &&
      (mode !== "network" || t.children.some((id) => g.nodes.get(id)?.kind === "concept"));
    const folded = t !== root && (s.edits[t.id]?.fold ?? auto) && !expand.has(t.id);
    if (!folded && t.children.length) {
      t.children.forEach((id, i) => visit(g.nodes.get(id)!, level + 1, level === 0 ? i : color));
    } else leaves++;
    const lane = (first + leaves - 1) / 2;
    items.push({ t, lane, level, color });
    return lane;
  };
  visit(root, 0, -1);
  const map = new Map<string, Positioned>();
  for (const { t, lane, level, color } of items.reverse()) {
    const offset = lane - (leaves - 1) / 2;
    let x = level * 246,
      y = offset * 76;
    if (mode === "tree") {
      x = offset * 214;
      y = level * 114;
    }
    if (mode === "radial" || mode === "network") {
      const angle = (2 * Math.PI * (lane + 0.5)) / leaves - Math.PI / 2;
      const r = level ? Math.max(218, leaves * 33) + (level - 1) * 210 : 0;
      x = r * Math.cos(angle);
      y = r * Math.sin(angle) * 0.49;
    }
    const saved = s.edits[t.id]?.positions?.[mode];
    if (t !== root && saved) {
      x += saved.x;
      y += saved.y;
    }
    map.set(t.id, { x, y, t, color });
  }
  return map;
}

export function wrapTitle(text: string) {
  const lines: string[] = [];
  let line = "",
    width = 0;
  for (const c of text) {
    const weight = c.charCodeAt(0) > 255 ? 2 : 1;
    if (width + weight > 22) {
      if (lines.length) return [lines[0], line.slice(0, -1) + "…"];
      lines.push(line);
      line = "";
      width = 0;
    }
    width += weight;
    line += c;
  }
  return [...lines, line];
}

export function connector(a: Point, b: Point, mode: Mode) {
  const m = "M " + a.x + " " + a.y;
  const end = b.x + " " + b.y;
  if (mode === "logic") {
    const x = (a.x + b.x) / 2;
    return m + " C " + x + " " + a.y + " " + x + " " + b.y + " " + end;
  }
  if (mode === "tree") {
    const y = (a.y + b.y) / 2;
    return m + " C " + a.x + " " + y + " " + b.x + " " + y + " " + end;
  }
  return m + " L " + end;
}
