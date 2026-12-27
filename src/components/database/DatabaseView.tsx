import * as m from "motion/react-m";
import { useReducedMotion } from "motion/react";
import { SlidingHighlight, settle } from "../motion/SlidingHighlight";
import { TextShimmer } from "../motion/TextShimmer";
import { SlidingNumber } from "../motion/SlidingNumber";
import { Disclosure } from "../motion/Disclosure";
import { ViewSettings, ValuesPicker } from "./ViewSettings";
import { FieldEditor, RelationCell, RelationEditor } from "./DatabaseFields";
import { promptDialog, invalidEntryName } from "../workspace/ActionDialog";
import { flushPages, refreshPages } from "../../lib/drafts";
import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowUpDown,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  ExternalLink,
  Filter,
  LayoutGrid,
  List,
  Plus,
  Search,
  Settings2,
  Table2,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { ColumnDef, DatabaseQueryResponse, DatabaseRow, ViewConfig } from "../../types/vellum";

interface DatabaseViewProps {
  dbPath: string;
  initialViewId?: string;
  embedded?: boolean;
}

const COLOR_BADGE: Record<string, string> = {
  gray: "badge-gray",
  blue: "badge-blue",
  green: "badge-green",
  amber: "badge-amber",
  red: "badge-red",
  purple: "badge-purple",
  pink: "badge-pink",
};

function displayResult(col: ColumnDef, value: unknown) {
  if (value == null) return "—";
  if (Array.isArray(value)) return value.join("、") || "—";
  if (typeof value === "number" && col.rollup_aggregation === "percent_checked") return value + "%";
  return String(value);
}

export const DatabaseView: React.FC<DatabaseViewProps> = ({
  dbPath,
  initialViewId,
  embedded = false,
}) => {
  const { openSidePeek, openItem, notify, refreshVault, revision } = useWorkspaceStore();
  const root = useWorkspaceStore((s) => s.vaultInfo?.root_path);
  const request = React.useRef(0);
  const [editing, setEditing] = useState(false);
  const settingsBase = React.useRef<DatabaseQueryResponse["config"]>();
  const [error, setError] = useState("");
  const [data, setData] = useState<DatabaseQueryResponse | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | undefined>(initialViewId);
  const [quickFilter, setQuickFilter] = useState("");
  const [field, setField] = useState<{ config: DatabaseQueryResponse["config"]; column?: ColumnDef }>();
  const [relation, setRelation] = useState<{ row: DatabaseRow; column: ColumnDef }>();
  const scope = React.useId();
  const reduced = useReducedMotion();
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);
  const endDrag = () => {
    setDragOverGroup(null);
    setDragRowPath(null);
  };
  const [dragRowPath, setDragRowPath] = useState<string | null>(null);
  const [sortState, setSortState] = useState<{ colId: string; dir: "asc" | "desc" } | null>(null);
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  useEffect(() => {
    setActiveViewId(initialViewId);
    setData(null);
    setField(undefined);
    setRelation(undefined);
    setEditing(false);
  }, [dbPath, initialViewId]);
  const load = useCallback(async () => {
    const ticket = ++request.current;
    try {
      const res = await vellumApi.queryDatabase(dbPath, activeViewId);
      if (ticket !== request.current) return;
      setError("");
      setData(res);
      if (!activeViewId) setActiveViewId(res.active_view_id);
    } catch (e) {
      if (ticket !== request.current) return;
      setError(String(e));
      notify(`加载数据库失败: ${e}`, "error");
    }
  }, [dbPath, activeViewId, notify]);

  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [load, revision]);

  if (!data) {
    return (
      <div style={{ padding: 24, color: "var(--text-muted)", fontSize: 13 }}>
        {error ? (
          <button onClick={() => void load()}>加载失败 · 点击重试 {error}</button>
        ) : (
          <TextShimmer>正在加载多维数据库...</TextShimmer>
        )}
      </div>
    );
  }

  const { config } = data;
  const activeView: ViewConfig = config.views.find((v) => v.id === data.active_view_id) ||
    config.views[0] || {
      id: "table",
      name: "表格",
      view_type: "table",
      filters: [],
      sorts: [],
    };

  const visible = config.columns.filter(
    (c) => c.col_type === "title" || !activeView.hidden_columns?.includes(c.id),
  );
  const saveSettings = async (view: ViewConfig, columns: ColumnDef[]) => {
    const next = { ...config, columns, views: config.views.map((v) => (v.id === view.id ? view : v)) };
    try {
      await vellumApi.saveDatabaseConfig(dbPath, next, settingsBase.current, root);
      setEditing(false);
      setSortState(null);
      await refreshVault();
      await load();
      notify("视图已保存", "success");
    } catch (e) {
      notify(String(e), "error");
    }
  };
  const filteredRowsRaw = quickFilter.trim()
    ? data.rows.filter(
        (r) =>
          r.title.toLowerCase().includes(quickFilter.toLowerCase()) ||
          JSON.stringify(r.cells).toLowerCase().includes(quickFilter.toLowerCase()),
      )
    : data.rows;

  const filteredRows = sortState
    ? [...filteredRowsRaw].sort((a, b) => {
        const va = a.cells[sortState.colId];
        const vb = b.cells[sortState.colId];
        const na = Number(va);
        const nb = Number(vb);
        const cmp =
          va !== null && vb !== null && va !== "" && vb !== "" && !Number.isNaN(na) && !Number.isNaN(nb)
            ? na - nb
            : String(va ?? "").localeCompare(String(vb ?? ""), "zh-CN");
        return sortState.dir === "asc" ? cmp : -cmp;
      })
    : filteredRowsRaw;

  const toggleSort = (colId: string) => {
    setSortState((prev) =>
      prev && prev.colId === colId
        ? prev.dir === "asc"
          ? { colId, dir: "desc" }
          : null
        : { colId, dir: "asc" },
    );
  };

  const handleExportDb = async (fmt: "xlsx" | "csv") => {
    try {
      const res = await vellumApi.exportDatabase(dbPath, fmt);
      const bin = atob(res.content_base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: res.mime_type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      notify(`${res.message}（${res.filename}）`, "success");
    } catch (e) {
      notify(`导出失败: ${e}`, "error");
    }
  };

  const writeCell = async (
    row: DatabaseRow,
    colId: string,
    value: unknown,
    column = config.columns.find((c) => c.id === colId),
  ) => {
    const paths = new Set([row.path]);
    if (column?.relation_reverse_column) {
      for (const item of [row.cells[colId], value].flat()) {
        if (typeof item === "string") paths.add(item.replaceAll("\\", "/"));
      }
    }
    await flushPages(root || "", false, paths);
    await vellumApi.updateDatabaseCell(dbPath, row.path, colId, value, {
      root,
      column,
      expected: row.cells[colId] ?? null,
    });
    refreshPages(root || "", [...paths]);
    useWorkspaceStore.getState().bumpRevision();
  };
  const handleCellUpdate = async (rowPath: string, colId: string, value: unknown) => {
    const row = data.rows.find((r) => r.path === rowPath);
    if (!row) return;
    try {
      await writeCell(row, colId, value);
    } catch (e) {
      await load();
      notify("更新属性失败 · " + e, "error");
    }
  };

  const handleCreateRow = async (presetCells?: Record<string, unknown>) => {
    const presetHint =
      presetCells && Object.keys(presetCells).length > 0
        ? `预设属性：${Object.entries(presetCells)
            .map(([k, v]) => `${k}=${String(v ?? "")}`)
            .join(" · ")}`
        : "记录将作为标准本地 Markdown 页面保存在数据库目录中。";
    const title = await promptDialog({
      title: `新建记录 · ${config.name}`,
      label: "记录标题",
      defaultValue: "新条目",
      placeholder: "输入记录名称",
      hint: presetHint,
      confirmText: "创建记录",
      validate: (val) => invalidEntryName(val),
    });
    if (!title?.trim()) return;
    try {
      const created = await vellumApi.createDatabaseRow(dbPath, title.trim(), presetCells);
      await load();
      await refreshVault();
      openSidePeek(created.path);
    } catch (e) {
      notify(`创建记录失败: ${e}`, "error");
    }
  };

  const viewIcon = (type: string) => {
    switch (type) {
      case "board":
        return <Columns3 size={13} />;
      case "gallery":
        return <LayoutGrid size={13} />;
      case "calendar":
        return <CalendarIcon size={13} />;
      case "list":
        return <List size={13} />;
      default:
        return <Table2 size={13} />;
    }
  };

  const renderCell = (row: DatabaseRow, col: ColumnDef) => {
    const val = row.cells[col.id];

    if (col.col_type === "title") {
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span>{row.icon || "📄"}</span>
          <button
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey) {
                openItem("note", row.path, row.title, row.icon);
              } else {
                openSidePeek(row.path);
              }
            }}
            style={{
              border: "none",
              background: "transparent",
              textAlign: "left",
              fontWeight: 500,
              color: "var(--text-primary)",
              padding: 0,
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title="点击 Side Peek 快速编辑，Ctrl+点击 在新标签打开"
          >
            {row.title}
          </button>
          <button
            className="vellum-tab-close"
            title="在新标签页打开完整页面"
            onClick={() => openItem("note", row.path, row.title, row.icon)}
          >
            <ExternalLink size={11} />
          </button>
        </div>
      );
    }

    if (col.col_type === "checkbox") {
      return (
        <input
          type="checkbox"
          checked={Boolean(val)}
          onChange={(e) => void handleCellUpdate(row.path, col.id, e.target.checked)}
          style={{ width: 15, height: 15, accentColor: "var(--accent)", cursor: "pointer" }}
        />
      );
    }

    if (col.col_type === "status" || col.col_type === "select") {
      const strVal = String(val ?? "");
      const opt = col.options?.find((o) => o.label === strVal);
      const badgeCls = COLOR_BADGE[opt?.color || "gray"] || "badge-gray";
      return (
        <select
          value={strVal}
          onChange={(e) => void handleCellUpdate(row.path, col.id, e.target.value)}
          className={`vellum-badge ${badgeCls}`}
          style={{ border: "none", cursor: "pointer", outline: "none", maxWidth: "100%" }}
        >
          <option value="">—</option>
          {(col.options || []).map((o) => (
            <option key={o.label} value={o.label}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }

    if (col.col_type === "relation") {
      return (
        <RelationCell
          column={col}
          value={val}
          titles={data.relation_titles}
          edit={() => setRelation({ row, column: col })}
        />
      );
    }
    if (col.col_type === "multi_select") {
      return (
        <ValuesPicker
          column={col}
          value={val}
          save={(next) => void handleCellUpdate(row.path, col.id, next)}
        />
      );
    }

    if (col.col_type === "date") {
      return (
        <input
          type="date"
          value={String(val ?? "").slice(0, 10)}
          onChange={(e) => void handleCellUpdate(row.path, col.id, e.target.value)}
          style={{
            border: "none",
            background: "transparent",
            fontSize: 12.5,
            color: "var(--text-secondary)",
            outline: "none",
          }}
        />
      );
    }

    if (col.col_type === "number") {
      return (
        <input
          type="number"
          defaultValue={val === undefined || val === null ? "" : String(val)}
          onBlur={(e) => {
            const num = e.target.value === "" ? null : Number(e.target.value);
            if (num !== val) void handleCellUpdate(row.path, col.id, num);
          }}
          style={{
            width: "100%",
            border: "none",
            background: "transparent",
            fontSize: 13,
            outline: "none",
          }}
        />
      );
    }

    if (col.col_type === "formula" || col.col_type === "rollup") {
      return (
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            color: String(val).startsWith("#ERR:") ? "var(--danger)" : "var(--accent)",
          }}
          title={col.formula || col.name}
        >
          {displayResult(col, val)}
        </span>
      );
    }

    if (col.col_type === "updated_time" || col.col_type === "created_time") {
      return (
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
          {String(val ?? "").slice(0, 10)}
        </span>
      );
    }

    return (
      <input
        defaultValue={String(val ?? "")}
        onBlur={(e) => {
          if (e.target.value !== String(val ?? "")) {
            void handleCellUpdate(row.path, col.id, e.target.value);
          }
        }}
        style={{
          width: "100%",
          border: "none",
          background: "transparent",
          fontSize: 13,
          outline: "none",
        }}
      />
    );
  };

  // Calendar grid helper
  const renderCalendarView = () => {
    const dateCol = activeView.date_property || "due_date";
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ day: number | null; iso?: string }> = [];
    for (let i = 0; i < firstDay; i++) cells.push({ day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({ day: d, iso });
    }

    return (
      <div style={{ padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <button className="vellum-icon-btn" onClick={() => setCalMonth(new Date(year, month - 1, 1))}>
            <ChevronLeft size={15} />
          </button>
          <span style={{ fontWeight: 600, fontSize: 15 }}>
            {year} 年 {month + 1} 月
          </span>
          <button className="vellum-icon-btn" onClick={() => setCalMonth(new Date(year, month + 1, 1))}>
            <ChevronRight size={15} />
          </button>
          <span style={{ fontSize: 12, color: "var(--text-muted)", marginLeft: "auto" }}>
            日期字段：{dateCol}
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
            borderTop: "1px solid var(--border-subtle)",
            borderLeft: "1px solid var(--border-subtle)",
          }}
        >
          {["日", "一", "二", "三", "四", "五", "六"].map((w) => (
            <div
              key={w}
              style={{
                padding: "6px 8px",
                fontSize: 11.5,
                fontWeight: 600,
                color: "var(--text-muted)",
                background: "var(--bg-sidebar)",
                borderRight: "1px solid var(--border-subtle)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              周{w}
            </div>
          ))}
          {cells.map((c, idx) => {
            const dayRows = c.iso
              ? filteredRows.filter((r) => String(r.cells[dateCol] ?? "").startsWith(c.iso!))
              : [];
            return (
              <div
                key={idx}
                style={{
                  minHeight: 92,
                  padding: 6,
                  borderRight: "1px solid var(--border-subtle)",
                  borderBottom: "1px solid var(--border-subtle)",
                  background: c.day ? "var(--bg-app)" : "var(--bg-subtle)",
                }}
              >
                {c.day && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 11.5,
                      color: "var(--text-muted)",
                      marginBottom: 4,
                    }}
                  >
                    <span>{c.day}</span>
                    <button
                      className="vellum-tab-close"
                      title="在此日期新建记录"
                      onClick={() => void handleCreateRow({ [dateCol]: c.iso })}
                    >
                      <Plus size={11} />
                    </button>
                  </div>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {dayRows.map((r) => (
                    <button
                      key={r.path}
                      onClick={() => openSidePeek(r.path)}
                      style={{
                        border: "1px solid var(--border-subtle)",
                        background: "var(--bg-elevated)",
                        borderRadius: 4,
                        padding: "3px 6px",
                        fontSize: 11.5,
                        textAlign: "left",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {r.icon || "📄"} {r.title}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: embedded ? "auto" : "100%",
        overflow: "hidden",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: embedded ? "12px 16px 8px" : "22px 28px 10px",
          borderBottom: "1px solid var(--border-subtle)",
          background: "var(--bg-app)",
        }}
      >
        <div
          style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}
        >
          <span style={{ fontSize: embedded ? 18 : 24 }}>{config.icon || "🗄️"}</span>
          <h2
            style={{
              margin: 0,
              fontSize: embedded ? 16 : 22,
              fontWeight: 700,
              letterSpacing: "-0.02em",
              whiteSpace: "nowrap",
            }}
          >
            {config.name}
          </h2>
          <span className="vellum-badge badge-gray" style={{ whiteSpace: "nowrap" }}>
            {config.mode === "query" ? "Bases 跨库视图" : "Notion 目录库"} ·{" "}
            <SlidingNumber value={filteredRows.length} /> 条
          </span>
          <div
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <div style={{ position: "relative", width: 170 }}>
              <Search
                size={12}
                style={{
                  position: "absolute",
                  left: 8,
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "var(--text-muted)",
                }}
              />
              <input
                className="vellum-input"
                style={{ paddingLeft: 26, height: 28, fontSize: 12 }}
                value={quickFilter}
                onChange={(e) => setQuickFilter(e.target.value)}
                placeholder="实时筛选..."
              />
            </div>
            <button
              className="vellum-pill-btn"
              style={{ height: 28, fontSize: 12 }}
              onClick={() => {
                setEditing(false);
                setField({ config });
              }}
            >
              <Plus size={12} /> 添加属性
            </button>
            <button
              className="vellum-pill-btn"
              style={{ height: 28, fontSize: 12 }}
              onClick={() => void handleExportDb("xlsx")}
              title="通过 Python 引擎导出带公式计算结果的 Excel (.xlsx)"
            >
              <Download size={12} /> 导出 Excel
            </button>
            <button
              className="vellum-pill-btn primary"
              style={{ height: 28, fontSize: 12 }}
              onClick={() => void handleCreateRow()}
            >
              <Plus size={13} /> 新建记录
            </button>
          </div>
        </div>

        {config.description && !embedded && (
          <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginBottom: 10 }}>
            {config.description}
          </div>
        )}

        {/* View Tabs */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          {config.views.map((v) => {
            const active = v.id === activeView.id;
            return (
              <button
                key={v.id}
                aria-pressed={active}
                className="db-view-tab"
                onClick={() => {
                  setActiveViewId(v.id);
                  setEditing(false);
                  setSortState(null);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "5px 10px",
                  borderRadius: "var(--radius-sm)",
                  border: "none",
                  background: "transparent",
                  color: active ? "var(--accent)" : "var(--text-secondary)",
                  fontWeight: active ? 600 : 400,
                  fontSize: 12.5,
                }}
              >
                {active && <SlidingHighlight scope={scope} />}
                {viewIcon(v.view_type)}
                {v.name}
              </button>
            );
          })}
          <button
            className="vellum-pill-btn"
            aria-expanded={editing}
            onClick={() => {
              settingsBase.current = config;
              setEditing(!editing);
            }}
          >
            <Filter size={12} /> 视图设置
          </button>
        </div>

        <Disclosure open={editing}>
          <ViewSettings
            key={activeView.id}
            view={
              sortState
                ? { ...activeView, sorts: [{ column: sortState.colId, direction: sortState.dir }] }
                : activeView
            }
            columns={config.columns}
            save={saveSettings}
            cancel={() => setEditing(false)}
          />
        </Disclosure>
      </div>
      {field && (
        <FieldEditor
          config={field.config}
          dbPath={dbPath}
          existing={field.column}
          close={() => setField(undefined)}
          save={async (next) => {
            await vellumApi.saveDatabaseConfig(dbPath, next, field.config, root);
            await refreshVault();
          }}
        />
      )}
      {relation && (
        <RelationEditor
          path={relation.row.path}
          value={relation.row.cells[relation.column.id]}
          column={relation.column}
          close={() => setRelation(undefined)}
          save={async (next) => {
            try {
              await writeCell(relation.row, relation.column.id, next, relation.column);
            } catch (err) {
              await load();
              throw err;
            }
          }}
        />
      )}
      {/* Active View Body */}
      <div style={{ flex: 1, overflow: "auto" }}>
        {/* 1. TABLE VIEW */}
        {activeView.view_type === "table" && (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--bg-sidebar)" }}>
                  {visible.map((col) => (
                    <th
                      key={col.id}
                      onClick={() => toggleSort(col.id)}
                      title="点击按此列升序/降序排序"
                      style={{
                        textAlign: "left",
                        padding: "8px 12px",
                        borderBottom: "1px solid var(--border-subtle)",
                        borderRight: "1px solid var(--border-subtle)",
                        fontSize: 12,
                        fontWeight: 600,
                        color: sortState?.colId === col.id ? "var(--accent)" : "var(--text-secondary)",
                        minWidth: col.width || 130,
                        whiteSpace: "nowrap",
                        cursor: "pointer",
                        userSelect: "none",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {col.name}
                        {col.col_type === "formula" && (
                          <span style={{ color: "var(--accent)", fontSize: 10 }}>ƒx</span>
                        )}
                        {["formula", "rollup"].includes(col.col_type) && (
                          <button
                            className="db-edit-column"
                            title={"编辑属性 " + col.name}
                            aria-label={"编辑属性 " + col.name}
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditing(false);
                              setField({ config, column: col });
                            }}
                          >
                            <Settings2 size={13} />
                          </button>
                        )}
                        <ArrowUpDown
                          size={11}
                          style={{ opacity: sortState?.colId === col.id ? 1 : 0.35 }}
                        />
                        {sortState?.colId === col.id && (
                          <span style={{ fontSize: 10 }}>{sortState.dir === "asc" ? "↑" : "↓"}</span>
                        )}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr
                    key={row.path}
                    style={{ borderBottom: "1px solid var(--border-subtle)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-subtle)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    {visible.map((col) => (
                      <td
                        key={col.id + JSON.stringify(row.cells[col.id])}
                        data-field={col.id}
                        style={{
                          padding: "7px 12px",
                          borderRight: "1px solid var(--border-subtle)",
                          verticalAlign: "middle",
                        }}
                      >
                        {renderCell(row, col)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 2. BOARD VIEW (Kanban with Drag & Drop between status columns) */}
        {activeView.view_type === "board" && (
          <div
            style={{
              display: "flex",
              gap: 14,
              padding: 16,
              overflowX: "auto",
              alignItems: "flex-start",
              minHeight: 360,
            }}
          >
            {data.groups.map((grp) => {
              const groupCol =
                activeView.group_by ||
                config.columns.find((c) => ["select", "status"].includes(c.col_type))?.id ||
                "status";
              const grpRows = quickFilter
                ? grp.rows.filter(
                    (r) => filteredRows.includes(r) || filteredRows.some((row) => row.path === r.path),
                  )
                : grp.rows;
              return (
                <div
                  key={grp.key}
                  data-group={grp.key}
                  data-drag-over={dragOverGroup === grp.key}
                  onDragOver={(e) => {
                    if (dragRowPath) {
                      e.preventDefault();
                      setDragOverGroup(grp.key);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
                      setDragOverGroup((current) => (current === grp.key ? null : current));
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragRowPath) {
                      void handleCellUpdate(dragRowPath, groupCol, grp.key || null);
                      endDrag();
                    }
                  }}
                  style={{
                    width: 265,
                    flexShrink: 0,
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-md)",
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                  >
                    <span className={`vellum-badge ${COLOR_BADGE[grp.color || "gray"] || "badge-gray"}`}>
                      {grp.key || "未分组"}
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      <SlidingNumber value={grpRows.length} />
                    </span>
                  </div>

                  {grpRows.map((row) => (
                    <m.div
                      key={row.path}
                      layout={reduced ? false : "position"}
                      layoutId={reduced ? undefined : scope + "-row-" + row.path}
                      transition={settle}
                    >
                      <div
                        draggable
                        data-dragging={dragRowPath === row.path}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("application/x-vellum-row", row.path);
                          setDragRowPath(row.path);
                        }}
                        onDragEnd={endDrag}
                        onClick={() => openSidePeek(row.path)}
                        style={{
                          background: "var(--bg-elevated)",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: "var(--radius-sm)",
                          padding: 10,
                          cursor: "grab",
                          boxShadow: "var(--shadow-sm)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        }}
                      >
                        <div style={{ fontWeight: 500, fontSize: 13 }}>
                          {row.icon || "📄"} {row.title}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {visible
                            .filter((c) => ["select", "formula", "rollup", "date"].includes(c.col_type))
                            .slice(0, 3)
                            .map((c) => {
                              const v = row.cells[c.id];
                              if (v == null || v === "") return null;
                              return (
                                <span
                                  key={c.id}
                                  className="vellum-badge badge-gray"
                                  style={{ fontSize: 11 }}
                                >
                                  {displayResult(c, v)}
                                </span>
                              );
                            })}
                        </div>
                      </div>
                    </m.div>
                  ))}

                  <button
                    className="vellum-pill-btn"
                    style={{ width: "100%", justifyContent: "center", fontSize: 12 }}
                    onClick={() => void handleCreateRow(grp.key ? { [groupCol]: grp.key } : {})}
                  >
                    <Plus size={12} /> 添加卡片
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 3. GALLERY VIEW */}
        {activeView.view_type === "gallery" && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
              gap: 14,
              padding: 18,
            }}
          >
            {filteredRows.map((row) => (
              <div
                key={row.path}
                onClick={() => openSidePeek(row.path)}
                style={{
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-md)",
                  background: "var(--bg-elevated)",
                  overflow: "hidden",
                  cursor: "pointer",
                  boxShadow: "var(--shadow-sm)",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div
                  style={{
                    height: 82,
                    background:
                      row.cover || "linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-hover) 100%)",
                    padding: 12,
                    fontSize: 12,
                    color: row.cover ? "rgba(255,255,255,0.9)" : "var(--text-muted)",
                    overflow: "hidden",
                  }}
                >
                  {row.body_preview || "点击打开页面编辑内容..."}
                </div>
                <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                    {row.icon || "📄"} {row.title}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {visible
                      .filter((c) => c.col_type !== "title")
                      .slice(0, 3)
                      .map((c) => {
                        const v = row.cells[c.id];
                        if (v === undefined || v === null || v === "") return null;
                        return (
                          <span key={c.id} className="vellum-badge badge-gray" style={{ fontSize: 11 }}>
                            {c.name}: {Array.isArray(v) ? v.join(", ") : String(v)}
                          </span>
                        );
                      })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 4. CALENDAR VIEW */}
        {activeView.view_type === "calendar" && renderCalendarView()}

        {/* 5. LIST VIEW */}
        {activeView.view_type === "list" && (
          <div style={{ padding: "8px 18px" }}>
            {filteredRows.map((row) => (
              <div
                key={row.path}
                onClick={() => openSidePeek(row.path)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "9px 10px",
                  borderBottom: "1px solid var(--border-subtle)",
                  cursor: "pointer",
                }}
              >
                <span>{row.icon || "📄"}</span>
                <span style={{ fontWeight: 500, flex: 1 }}>{row.title}</span>
                {visible
                  .filter(
                    (c) => c.col_type === "status" || c.col_type === "select" || c.col_type === "date",
                  )
                  .slice(0, 3)
                  .map((c) => {
                    const v = row.cells[c.id];
                    if (!v) return null;
                    return (
                      <span key={c.id} className="vellum-badge badge-gray">
                        {String(v)}
                      </span>
                    );
                  })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
