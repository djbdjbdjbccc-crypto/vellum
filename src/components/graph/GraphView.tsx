import React, { useEffect, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { vellumApi } from "../../lib/api";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { GraphData, GraphNode } from "../../types/vellum";

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const GROUP_PALETTE = [
  "#6366f1",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#3b82f6",
  "#8b5cf6",
  "#14b8a6",
  "#ef4444",
];

interface GraphViewProps {
  localPath?: string;
  compact?: boolean;
}

export const GraphView: React.FC<GraphViewProps> = ({ localPath, compact = false }) => {
  const { theme, openItem, revision, settingsOpen, vaultInfo } = useWorkspaceStore();
  const loaded = useRef<string>();
  const wake = useRef<() => void>(() => {});
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [includeOrphans, setIncludeOrphans] = useState(true);
  const [depth, setDepth] = useState(compact ? 1 : 2);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [hovered, setHovered] = useState<string | null>(null);

  const nodesRef = useRef<SimNode[]>([]);
  const dragNodeRef = useRef<SimNode | null>(null);
  const panRef = useRef({ x: 0, y: 0, zoom: 1 });
  const isPanningRef = useRef(false);
  const lastMouseRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    // The settings overlay pauses work. Reopening the same graph should not
    // query the index or randomize positions the user has arranged.
    const key = JSON.stringify([vaultInfo?.root_path, localPath, depth, includeOrphans, compact, revision]);
    if (settingsOpen || key === loaded.current) return;
    let alive = true;
    const req = localPath
      ? vellumApi.getLocalGraph(localPath, depth)
      : vellumApi.getGlobalGraph(includeOrphans);
    req
      .then((g) => {
        if (!alive) return;
        loaded.current = key;
        setError("");
        setGraph(g);
        const angleStep = (Math.PI * 2) / Math.max(g.nodes.length, 1);
        const radius = compact ? 75 : 160;
        dragNodeRef.current=null;
        nodesRef.current = g.nodes.map((n, i) => ({
          ...n,
          x: Math.cos(i * angleStep) * radius + (Math.random() - 0.5) * 30,
          y: Math.sin(i * angleStep) * radius + (Math.random() - 0.5) * 30,
          vx: 0,
          vy: 0,
        }));
      })
      .catch((error) => {if(alive)setError(String(error))});
    return () => {
      alive = false;
    };
  }, [vaultInfo?.root_path, localPath, depth, includeOrphans, compact, revision, settingsOpen]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !graph || settingsOpen) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const colors = new Map<string, string>();
    for (const { group } of graph.nodes) {
      if (!colors.has(group)) {
        colors.set(group, group === "Unresolved" ? "#94a3b8" : GROUP_PALETTE[colors.size % GROUP_PALETTE.length]);
      }
    }

    const nodes = nodesRef.current;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    let rafId = 0;
    let remaining = 0;
    const tick = () => {
      rafId = 0;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
        canvas.width = Math.max(1, Math.floor(rect.width * dpr));
        canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      }

      // Force-directed simulation step
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        // Center pull
        a.vx += -a.x * 0.0025;
        a.vy += -a.y * 0.0025;

        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          const distSq = dx * dx + dy * dy + 25;
          const repulse = (compact ? 700 : 1800) / distSq;
          const dist = Math.sqrt(distSq);
          dx /= dist;
          dy /= dist;
          a.vx += dx * repulse;
          a.vy += dy * repulse;
          b.vx -= dx * repulse;
          b.vy -= dy * repulse;
        }
      }

      for (const edge of graph.edges) {
        const s = byId.get(edge.source);
        const t = byId.get(edge.target);
        if (!s || !t) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ideal = compact ? 75 : 130;
        const force = (dist - ideal) * 0.015;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        s.vx += fx;
        s.vy += fy;
        t.vx -= fx;
        t.vy -= fy;
      }

      for (const n of nodes) {
        if (dragNodeRef.current?.id === n.id) continue;
        if (compact && n.id === localPath) {
          n.x = n.y = n.vx = n.vy = 0;
          continue;
        }
        n.vx *= 0.85;
        n.vy *= 0.85;
        n.x += n.vx;
        n.y += n.vy;
      }

      // Draw
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const cx = rect.width / 2 + panRef.current.x;
      const cy = rect.height / 2 + panRef.current.y;
      const zoom = panRef.current.zoom;
      ctx.translate(cx, cy);
      ctx.scale(zoom, zoom);

      const isDark = theme === "dark";
      const needle = search.trim().toLowerCase();

      // Edges
      for (const edge of graph.edges) {
        const s = byId.get(edge.source);
        const t = byId.get(edge.target);
        if (!s || !t) continue;
        const highlight = hovered && (edge.source === hovered || edge.target === hovered);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.strokeStyle = highlight
          ? "#6366f1"
          : isDark
            ? "rgba(148,163,184,0.22)"
            : "rgba(100,116,139,0.25)";
        ctx.lineWidth = highlight ? 1.8 : 1;
        ctx.stroke();
      }

      // Nodes
      for (const n of nodes) {
        const r = Math.min(18, (compact ? 6 : 7.5) + n.degree * 1.4);
        const isMatch = !needle || n.title.toLowerCase().includes(needle);
        const isCenter = localPath && n.id === localPath;
        ctx.globalAlpha = isMatch ? 1 : 0.2;

        ctx.beginPath();
        ctx.arc(n.x, n.y, isCenter ? r + 2.5 : r, 0, Math.PI * 2);
        ctx.fillStyle = colors.get(n.group) ?? "#94a3b8";
        ctx.fill();

        if (isCenter || hovered === n.id) {
          ctx.lineWidth = 2.2;
          ctx.strokeStyle = isDark ? "#ffffff" : "#18181b";
          ctx.stroke();
        }

        ctx.font = `${compact ? 10.5 : 12}px Inter, -apple-system, Microsoft YaHei, sans-serif`;
        ctx.fillStyle = isDark ? "#e2e8f0" : "#1e293b";
        ctx.textAlign = "center";
        ctx.fillText(n.title, n.x, n.y + r + 13, compact ? 98 : 240);
      }

      ctx.restore();
      if (--remaining > 0 && nodes.some(n => Math.abs(n.vx) + Math.abs(n.vy) > 0.02)) {
        rafId = requestAnimationFrame(tick);
      }
    };

    // Static layouts need no animation frame until the next interaction or resize.
    const redraw = () => {
      remaining = 240;
      if (!rafId) rafId = requestAnimationFrame(tick);
    };
    wake.current = redraw;
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    redraw();
    return () => {
      observer.disconnect();
      wake.current = () => {};
      cancelAnimationFrame(rafId);
    };
  }, [graph, theme, search, hovered, compact, localPath, settingsOpen]);

  const toWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left - rect.width / 2 - panRef.current.x) / panRef.current.zoom,
      y: (clientY - rect.top - rect.height / 2 - panRef.current.y) / panRef.current.zoom,
    };
  };

  const hitTest = (wx: number, wy: number): SimNode | null => {
    for (const n of nodesRef.current) {
      const r = Math.min(20, 10 + n.degree * 1.4);
      if ((n.x - wx) ** 2 + (n.y - wy) ** 2 <= r * r) return n;
    }
    return null;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }}>
      <div
        style={{
          padding: compact ? "8px 10px" : "10px 16px",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          background: "var(--bg-app)",
        }}
      >
        {!compact && (
          <div style={{ position: "relative", width: 210 }}>
            <Search
              size={12}
              style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }}
            />
            <input
              className="vellum-input"
              style={{ paddingLeft: 26, height: 28, fontSize: 12 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="高亮节点..."
            />
          </div>
        )}
        {localPath ? (
          <label style={{ fontSize: 12, color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: 6 }}>
            {depth === 1 ? "直接关联" : depth+" 层关联"}
            <input
              aria-label="关联层数"
              type="range"
              min={1}
              max={3}
              value={depth}
              onChange={(e) => setDepth(Number(e.target.value))}
              style={{ width: 70 }}
            />
          </label>
        ) : (
          <label style={{ fontSize: 12, color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: 5 }}>
            <input
              type="checkbox"
              checked={includeOrphans}
              onChange={(e) => setIncludeOrphans(e.target.checked)}
            />
            显示孤立节点
          </label>
        )}
        <span style={{ fontSize: 11.5, color: "var(--text-muted)", marginLeft: "auto" }}>
          {graph ? `${graph.nodes.length} 节点 · ${graph.edges.length} 链接` : ""}
        </span>
        <button
          className="vellum-icon-btn"
          style={{ width: 26, height: 26 }}
          title="重置视角"
          onClick={() => {
            panRef.current = { x: 0, y: 0, zoom: 1 };
            wake.current();
          }}
        >
          <RefreshCw size={13} />
        </button>
      </div>

      {error&& <p role="alert">{error}</p>}
      {compact&&graph&&<div className="local-graph-info">
        {graph.edges.length===0?"还没有关联，选中正文可添加页面链接。":<><span>点击节点打开笔记，拖动可整理位置</span>
        <details><summary>按名称打开</summary>{graph.nodes.filter(n=>n.id!==localPath).map(n=>
          <button key={n.id} title={n.id} disabled={!n.exists} onClick={()=>openItem("note",n.id,n.title,n.icon)}>{n.title} · {n.exists?n.id:"待确认"}</button>)}</details></>}
      </div>}
      <canvas
        ref={canvasRef}
        style={{
          flex: 1, minHeight:0,
          width: "100%",
          height: "100%",
          cursor: dragNodeRef.current ? "grabbing" : hovered ? "pointer" : "grab",
        }}
        onMouseDown={(e) => {
          const w = toWorld(e.clientX, e.clientY);
          const hit = hitTest(w.x, w.y);
          lastMouseRef.current = { x: e.clientX, y: e.clientY };
          if (hit) {
            dragNodeRef.current = hit;
          } else {
            isPanningRef.current = true;
          }
        }}
        onMouseMove={(e) => {
          if (dragNodeRef.current || isPanningRef.current) wake.current();
          const w = toWorld(e.clientX, e.clientY);
          if (dragNodeRef.current) {
            dragNodeRef.current.x = w.x;
            dragNodeRef.current.y = w.y;
            dragNodeRef.current.vx = 0;
            dragNodeRef.current.vy = 0;
          } else if (isPanningRef.current) {
            panRef.current.x += e.clientX - lastMouseRef.current.x;
            panRef.current.y += e.clientY - lastMouseRef.current.y;
            lastMouseRef.current = { x: e.clientX, y: e.clientY };
          } else {
            const hit = hitTest(w.x, w.y);
            setHovered(hit ? hit.id : null);
          }
        }}
        onMouseUp={(e) => {
          if (dragNodeRef.current) {
            const moved =
              Math.hypot(e.clientX - lastMouseRef.current.x, e.clientY - lastMouseRef.current.y);
            if (moved < 5 && dragNodeRef.current.exists) {
              openItem("note", dragNodeRef.current.id, dragNodeRef.current.title, dragNodeRef.current.icon);
            }
            dragNodeRef.current = null;
          }
          isPanningRef.current = false;
          wake.current();
        }}
        onWheel={(e) => {
          e.preventDefault();
          wake.current();
          const factor = e.deltaY < 0 ? 1.1 : 0.9;
          panRef.current.zoom = Math.max(0.35, Math.min(3, panRef.current.zoom * factor));
        }}
      />
    </div>
  );
};
