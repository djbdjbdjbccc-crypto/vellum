import React, { useEffect, useRef, useState } from "react";
import type { ColumnDef, ViewConfig } from "../../types/vellum";

export function ValuesPicker({
  column,
  value,
  save,
}: {
  column: ColumnDef;
  value: unknown;
  save: (v: string[]) => void;
}) {
  const [expanded, show] = useState(false);
  const [query, search] = useState("");
  const hostRef = useRef<HTMLDivElement>(null);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const selected = Array.isArray(value) ? value.map(String) : value ? [String(value)] : [];
  const options = expanded ? column.options?.map((o) => o.label) || [] : [];

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (e: PointerEvent) => {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) {
        show(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        show(false);
        toggleBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [expanded]);

  return (
    <div
      ref={hostRef}
      style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", position: "relative" }}
    >
      {selected.map((item) => (
        <button key={item} className="vellum-badge badge-blue" title={item} onClick={() => show(true)}>
          {item}
        </button>
      ))}
      <button
        ref={toggleBtnRef}
        className="vellum-pill-btn"
        aria-expanded={expanded}
        title={"编辑" + column.name}
        onClick={() => show(!expanded)}
      >
        {expanded ? "完成" : "＋"}
      </button>
      {expanded && (
        <div
          style={{
            display: "grid",
            minWidth: 150,
            gap: 4,
            maxHeight: 180,
            overflow: "auto",
            width: "100%",
          }}
        >
          <input
            className="vellum-input"
            placeholder="搜索选项"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {[...new Set([...selected, ...options])]
            .filter((v) => v.toLowerCase().includes(query.toLowerCase()))
            .slice(0, 100)
            .map((v) => (
              <label key={v}>
                <input
                  type="checkbox"
                  checked={selected.includes(v)}
                  onChange={(e) =>
                    save(e.target.checked ? [...selected, v] : selected.filter((x) => x !== v))
                  }
                />{" "}
                {v}
              </label>
            ))}
          <button className="vellum-pill-btn" onClick={() => save([])}>
            清空
          </button>
        </div>
      )}
    </div>
  );
}

export function ViewSettings({
  view,
  columns,
  save,
  cancel,
}: {
  view: ViewConfig;
  columns: ColumnDef[];
  save: (v: ViewConfig, c: ColumnDef[]) => void;
  cancel: () => void;
}) {
  const [v, set] = useState(view);
  const [cols, update] = useState(columns);
  const hidden = v.hidden_columns || [];
  const options = cols.map((c) => (
    <option key={c.id} value={c.id}>
      {c.name}
    </option>
  ));
  const ops = {
    eq: "等于",
    neq: "不等于",
    contains: "包含",
    not_contains: "不包含",
    gt: "大于",
    lt: "小于",
    gte: "至少",
    lte: "至多",
    is_empty: "为空",
    is_not_empty: "不为空",
  };
  const pick = (key: "filters" | "sorts", i: number, patch?: Record<string, string>) => {
    const rows = v[key];
    set({
      ...v,
      [key]: patch
        ? rows.map((r, j) => (i === j ? { ...r, ...patch } : r))
        : rows.filter((_, j) => j !== i),
    });
  };
  return (
    <div
      className="view-settings"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <label>
        视图名称
        <input value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />
      </label>
      {v.view_type === "board" && (
        <label>
          分组
          <select
            value={v.group_by || ""}
            onChange={(e) => set({ ...v, group_by: e.target.value || null })}
          >
            <option value="">自动</option>
            {cols
              .filter((c) => ["status", "select", "text"].includes(c.col_type))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {v.view_type === "calendar" && (
        <label>
          日历日期
          <select
            value={v.date_property || ""}
            onChange={(e) => set({ ...v, date_property: e.target.value })}
          >
            {cols
              .filter((c) => c.col_type === "date")
              .map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
      )}
      <button
        onClick={() =>
          set({ ...v, filters: [...v.filters, { column: "title", op: "contains", value: "" }] })
        }
      >
        ＋ 筛选
      </button>
      <button onClick={() => set({ ...v, sorts: [...v.sorts, { column: "title", direction: "asc" }] })}>
        ＋ 排序
      </button>
      {v.filters.map((r, i) => (
        <div className="row" key={i}>
          {i ? "并且" : "筛选"}
          <select
            aria-label="筛选字段"
            value={r.column}
            onChange={(e) => pick("filters", i, { column: e.target.value })}
          >
            {options}
          </select>
          <select value={r.op} onChange={(e) => pick("filters", i, { op: e.target.value })}>
            {Object.entries(ops).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          {!r.op.startsWith("is_") && (
            <input
              placeholder="筛选值"
              value={String(r.value ?? "")}
              onChange={(e) => pick("filters", i, { value: e.target.value })}
            />
          )}
          <button onClick={() => pick("filters", i)}>移除</button>
        </div>
      ))}
      {v.sorts.map((r, i) => (
        <div className="row" key={i}>
          排序 {i + 1}
          <select value={r.column} onChange={(e) => pick("sorts", i, { column: e.target.value })}>
            {options}
          </select>
          <select value={r.direction} onChange={(e) => pick("sorts", i, { direction: e.target.value })}>
            <option value="asc">升序</option>
            <option value="desc">降序</option>
          </select>
          <button onClick={() => pick("sorts", i)}>移除</button>
        </div>
      ))}
      <div className="row">
        显示字段{" "}
        {cols
          .filter((c) => c.col_type !== "title")
          .map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={!hidden.includes(c.id)}
                onChange={(e) =>
                  set({
                    ...v,
                    hidden_columns: e.target.checked
                      ? hidden.filter((x) => x !== c.id)
                      : [...hidden, c.id],
                  })
                }
              />
              {c.name}
            </label>
          ))}
      </div>
      <details style={{ width: "100%" }}>
        <summary>管理数据库字段（应用到所有视图）</summary>
        {cols.map((c, i) => {
          const patch = (p: Partial<ColumnDef>) =>
            update(cols.map((x, j) => (j === i ? { ...x, ...p } : x)));
          return (
            <div key={c.id} className="row" style={{ marginTop: 6 }}>
              <input value={c.name} onChange={(e) => patch({ name: e.target.value })} />
              <code>{c.id}</code>
              {c.col_type === "formula" && (
                <input value={c.formula || ""} onChange={(e) => patch({ formula: e.target.value })} />
              )}
              {["status", "select", "multi_select"].includes(c.col_type) && (
                <input
                  defaultValue={c.options?.map((o) => o.label).join(",")}
                  placeholder="逗号分隔选项"
                  onChange={(e) =>
                    patch({
                      options: [
                        ...new Set(
                          e.target.value
                            .split(/[,，]/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        ),
                      ].map(
                        (label) => c.options?.find((o) => o.label === label) || { label, color: "blue" },
                      ),
                    })
                  }
                />
              )}
            </div>
          );
        })}
      </details>
      <button onClick={cancel}>取消</button>
      <button
        disabled={!v.name.trim() || cols.some((c) => !c.name.trim())}
        onClick={() => save(v, cols)}
      >
        保存视图
      </button>
    </div>
  );
}
