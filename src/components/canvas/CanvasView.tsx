import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  FileText,
  GitCommitHorizontal,
  Plus,
  Save,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { pickDialog, promptDialog } from "../workspace/ActionDialog";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { CanvasDocument, CanvasNode, VaultTreeNode } from "../../types/vellum";

function collectVaultNotes(nodes: VaultTreeNode[]): Array<{ value: string; label: string; detail: string }> {
  const out: Array<{ value: string; label: string; detail: string }> = [];
  for (const n of nodes) {
    if (n.kind === "file" || n.kind === "folder_note") {
      out.push({ value: n.path, label: n.name, detail: n.path });
    }
    if (n.children.length > 0) out.push(...collectVaultNotes(n.children));
  }
  return out;
}

interface CanvasViewProps {
  canvasPath: string;
}

export const CanvasView: React.FC<CanvasViewProps> = ({ canvasPath }) => {
  const { openSidePeek, notify } = useWorkspaceStore();
  const [doc, setDoc] = useState<CanvasDocument>({ nodes: [], edges: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [pan, setPan] = useState({ x: 460, y: 280 });
  const [zoom, setZoom] = useState(1);

  const draggingRef = useRef<{
    kind: "pan" | "node";
    nodeId?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const c = await vellumApi.readCanvas(canvasPath);
      setDoc(c);
    } catch (e) {
      notify(`加载白板失败: ${e}`, "error");
    }
  }, [canvasPath, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = async (next: CanvasDocument) => {
    setDoc(next);
    try {
      await vellumApi.writeCanvas(canvasPath, next);
    } catch (e) {
      notify(`保存白板失败: ${e}`, "error");
    }
  };

  const addNode = async (type: "text" | "file" | "group") => {
    const id = `node-${Date.now()}`;
    const cx = (180 - pan.x) / zoom + Math.random() * 80;
    const cy = (160 - pan.y) / zoom + Math.random() * 80;
    let node: CanvasNode;
    if (type === "file") {
      const noteOptions = collectVaultNotes(useWorkspaceStore.getState().tree);
      const picked = await pickDialog({
        title: "在白板中嵌入笔记卡片",
        label: "搜索或输入库内笔记路径",
        searchPlaceholder: "按标题或路径搜索笔记...",
        options: noteOptions,
        emptyMessage: "未找到匹配笔记，可直接输入库内 .md 相对路径",
        allowCustomValue: true,
        confirmText: "嵌入卡片",
      });
      if (!picked?.value.trim()) return;
      node = {
        id,
        type: "file",
        file: picked.value.trim(),
        x: cx,
        y: cy,
        width: 250,
        height: 140,
        color: "#10b981",
      };
    } else if (type === "group") {
      const label = await promptDialog({
        title: "新建白板分组",
        label: "分组标题",
        defaultValue: "新分组",
        placeholder: "例如 核心模块",
        confirmText: "创建分组",
      });
      if (label === null) return;
      node = {
        id,
        type: "group",
        label: label || "新分组",
        x: cx - 40,
        y: cy - 40,
        width: 380,
        height: 240,
        color: "#3b82f6",
      };
    } else {
      node = {
        id,
        type: "text",
        text: "### 新卡片\n\n点击直接编辑想法...",
        x: cx,
        y: cy,
        width: 240,
        height: 130,
        color: "#6366f1",
      };
    }
    void persist({ ...doc, nodes: [...doc.nodes, node] });
    setSelectedId(id);
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    const next: CanvasDocument = {
      nodes: doc.nodes.filter((n) => n.id !== selectedId),
      edges: doc.edges.filter((e) => e.fromNode !== selectedId && e.toNode !== selectedId),
    };
    setSelectedId(null);
    void persist(next);
  };

  const handleConnectClick = async (nodeId: string) => {
    if (!connectFrom) {
      setConnectFrom(nodeId);
      notify("请点击目标卡片完成连线", "info");
      return;
    }
    if (connectFrom === nodeId) {
      setConnectFrom(null);
      return;
    }
    const fromId = connectFrom;
    setConnectFrom(null);
    const labelInput = await promptDialog({
      title: "添加连线标签",
      label: "连线说明（可留空）",
      defaultValue: "",
      placeholder: "例如 依赖 / 推导 / 引用",
      confirmText: "完成连线",
      allowEmpty: true,
    });
    if (labelInput === null) return;
    const label = labelInput.trim() || undefined;
    const next: CanvasDocument = {
      ...doc,
      edges: [
        ...doc.edges,
        {
          id: `edge-${Date.now()}`,
          fromNode: fromId,
          toNode: nodeId,
          label,
        },
      ],
    };
    void persist(next);
  };

  const nodeCenter = (n: CanvasNode) => ({
    x: n.x + n.width / 2,
    y: n.y + n.height / 2,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Canvas Toolbar */}
      <div
        style={{
          minHeight: 40,
          padding: "4px 14px",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          background: "var(--bg-app)",
          overflowX: "auto",
          flexShrink: 0,
        }}
      >
        <span style={{ fontWeight: 600, fontSize: 13, marginRight: 8, whiteSpace: "nowrap", flexShrink: 0 }}>
          🎨 {canvasPath}
        </span>
        <button className="vellum-pill-btn" onClick={() => addNode("text")}>
          <Plus size={12} /> 文本卡片
        </button>
        <button className="vellum-pill-btn" onClick={() => addNode("file")}>
          <FileText size={12} /> 嵌入笔记
        </button>
        <button className="vellum-pill-btn" onClick={() => addNode("group")}>
          <Box size={12} /> 分组框
        </button>
        {selectedId && (
          <>
            <button
              className={`vellum-pill-btn ${connectFrom ? "primary" : ""}`}
              onClick={() => handleConnectClick(selectedId)}
            >
              <GitCommitHorizontal size={12} /> {connectFrom ? "点击目标节点连线..." : "发起连线"}
            </button>
            <button className="vellum-pill-btn danger" onClick={deleteSelected}>
              <Trash2 size={12} /> 删除
            </button>
          </>
        )}
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4 }}>
          <button className="vellum-icon-btn" onClick={() => setZoom((z) => Math.max(0.4, z - 0.15))}>
            <ZoomOut size={14} />
          </button>
          <span style={{ fontSize: 11.5, color: "var(--text-muted)", minWidth: 42, textAlign: "center" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button className="vellum-icon-btn" onClick={() => setZoom((z) => Math.min(2.2, z + 0.15))}>
            <ZoomIn size={14} />
          </button>
          <button
            className="vellum-pill-btn"
            onClick={() => {
              void persist(doc);
              notify("JSON Canvas 已保存", "success");
            }}
          >
            <Save size={12} /> 保存
          </button>
        </div>
      </div>

      {/* Infinite Viewport */}
      <div
        style={{
          flex: 1,
          position: "relative",
          overflow: "hidden",
          backgroundImage:
            "radial-gradient(var(--border-strong) 1px, transparent 1px)",
          backgroundSize: `${22 * zoom}px ${22 * zoom}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
          cursor: draggingRef.current?.kind === "pan" ? "grabbing" : "default",
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            setSelectedId(null);
            draggingRef.current = {
              kind: "pan",
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }
        }}
        onMouseMove={(e) => {
          const d = draggingRef.current;
          if (!d) return;
          if (d.kind === "pan") {
            setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) });
          } else if (d.kind === "node" && d.nodeId) {
            const dx = (e.clientX - d.startX) / zoom;
            const dy = (e.clientY - d.startY) / zoom;
            setDoc((prev) => ({
              ...prev,
              nodes: prev.nodes.map((n) =>
                n.id === d.nodeId ? { ...n, x: d.origX + dx, y: d.origY + dy } : n
              ),
            }));
          }
        }}
        onMouseUp={() => {
          if (draggingRef.current?.kind === "node") {
            void persist(doc);
          }
          draggingRef.current = null;
        }}
      >
        {/* World Layer */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "0 0",
            pointerEvents: "none",
          }}
        >
          {/* SVG Edges */}
          <svg
            style={{
              position: "absolute",
              left: -3000,
              top: -3000,
              width: 6000,
              height: 6000,
              overflow: "visible",
              pointerEvents: "none",
            }}
          >
            <defs>
              <marker id="vellum-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3.5" orient="auto">
                <polygon points="0 0, 8 3.5, 0 7" fill="var(--accent)" />
              </marker>
            </defs>
            {doc.edges.map((edge) => {
              const from = doc.nodes.find((n) => n.id === edge.fromNode);
              const to = doc.nodes.find((n) => n.id === edge.toNode);
              if (!from || !to) return null;
              const a = nodeCenter(from);
              const b = nodeCenter(to);
              const mx = (a.x + b.x) / 2 + 3000;
              const my = (a.y + b.y) / 2 + 3000;
              return (
                <g key={edge.id}>
                  <line
                    x1={a.x + 3000}
                    y1={a.y + 3000}
                    x2={b.x + 3000}
                    y2={b.y + 3000}
                    stroke={edge.color || "var(--accent)"}
                    strokeWidth={2}
                    markerEnd="url(#vellum-arrow)"
                  />
                  {edge.label && (
                    <text
                      x={mx}
                      y={my - 6}
                      textAnchor="middle"
                      fill="var(--text-secondary)"
                      fontSize="12"
                      fontWeight="500"
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Groups first, then cards */}
          {[...doc.nodes]
            .sort((a, b) => (a.type === "group" ? -1 : b.type === "group" ? 1 : 0))
            .map((node) => {
              const isSelected = selectedId === node.id;
              const isGroup = node.type === "group";
              return (
                <div
                  key={node.id}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    if (connectFrom && connectFrom !== node.id) {
                      handleConnectClick(node.id);
                      return;
                    }
                    setSelectedId(node.id);
                    draggingRef.current = {
                      kind: "node",
                      nodeId: node.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: node.x,
                      origY: node.y,
                    };
                  }}
                  style={{
                    position: "absolute",
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                    pointerEvents: "auto",
                    borderRadius: "var(--radius-md)",
                    border: `${isSelected ? 2 : 1.5}px solid ${
                      isSelected ? "var(--accent)" : node.color || "var(--border-strong)"
                    }`,
                    background: isGroup
                      ? "rgba(99, 102, 241, 0.05)"
                      : "var(--bg-elevated)",
                    boxShadow: isGroup ? "none" : "var(--shadow-md)",
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    cursor: "grab",
                  }}
                >
                  {isGroup ? (
                    <div style={{ fontSize: 12, fontWeight: 600, color: node.color || "var(--accent)" }}>
                      {node.label || "分组"}
                    </div>
                  ) : node.type === "file" ? (
                    <>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
                        <FileText size={14} style={{ color: node.color || "var(--accent)" }} />
                        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {node.file}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)", flex: 1 }}>
                        嵌入式 Vault 笔记卡片
                      </div>
                      <button
                        className="vellum-pill-btn"
                        style={{ alignSelf: "flex-start", fontSize: 11.5 }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => node.file && openSidePeek(node.file)}
                      >
                        Side Peek 打开
                      </button>
                    </>
                  ) : (
                    <textarea
                      value={node.text || ""}
                      onMouseDown={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDoc((prev) => ({
                          ...prev,
                          nodes: prev.nodes.map((n) => (n.id === node.id ? { ...n, text: val } : n)),
                        }));
                      }}
                      onBlur={() => void persist(doc)}
                      style={{
                        flex: 1,
                        width: "100%",
                        resize: "none",
                        border: "none",
                        outline: "none",
                        background: "transparent",
                        fontSize: 13,
                        lineHeight: 1.55,
                      }}
                    />
                  )}
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
};
