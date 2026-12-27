import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Link2, X } from "lucide-react";
import { vellumApi } from "../../lib/api";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { ColumnDef, DatabaseConfig, VaultTreeNode } from "../../types/vellum";
import "./DatabaseFields.css";

function EditorDialog({
  title,
  action,
  disabled,
  close,
  submit,
  children,
}: React.PropsWithChildren<{
  title: string;
  action: string;
  disabled?: boolean;
  close: () => void;
  submit: () => Promise<void>;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="db-editor"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={async (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (busy || disabled) return;
          setBusy(true);
          setError("");
          try {
            await submit();
            close();
          } catch (err) {
            setError(String(err));
            setBusy(false);
          }
        }}
      >
        <header>
          <strong>{title}</strong>
          <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
            <X size={16} />
          </button>
        </header>
        <fieldset disabled={busy}>{children}</fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="vellum-pill-btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button type="submit" className="vellum-pill-btn primary" disabled={disabled || busy}>
            {busy ? "保存中…" : action}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}

function useTarget(target: string, records: boolean) {
  const [result, set] = useState<{
    path: string;
    data?: Awaited<ReturnType<typeof vellumApi.relationOptions>>;
    error?: string;
  }>();
  useEffect(() => {
    let active = true;
    if (!target && !records) return;
    vellumApi.relationOptions(target, records).then(
      (data) => {
        if (active) set({ path: target, data });
      },
      (e) => {
        if (active) set({ path: target, error: String(e) });
      },
    );
    return () => {
      active = false;
    };
  }, [target, records]);
  return result?.path === target ? result : undefined;
}

function paths(value: unknown) {
  return (Array.isArray(value) ? value : value ? [value] : []).map((s) =>
    String(s).replaceAll("\\", "/"),
  );
}

export function RelationCell({
  column,
  value,
  titles,
  edit,
}: {
  column: ColumnDef;
  value: unknown;
  titles: Record<string, string>;
  edit: () => void;
}) {
  const open = useWorkspaceStore((s) => s.openSidePeek);
  return (
    <div className="db-links">
      {paths(value).map((path) => (
        <button
          type="button"
          key={path}
          className="vellum-badge badge-blue"
          title={titles[path] ? path : "记录不在目标库中，可编辑关联移除 · " + path}
          disabled={!titles[path]}
          onClick={() => open(path)}
        >
          <ArrowUpRight size={12} />
          <span>{titles[path] || "失效 · " + path}</span>
        </button>
      ))}
      <button
        type="button"
        className="vellum-pill-btn"
        aria-label={"编辑关联 " + column.name}
        title={"编辑关联 " + column.name}
        onClick={edit}
      >
        <Link2 size={13} />
      </button>
    </div>
  );
}

export function RelationEditor({
  column,
  value,
  path,
  close,
  save,
}: {
  column: ColumnDef;
  value: unknown;
  path: string;
  close: () => void;
  save: (next: string[]) => Promise<void>;
}) {
  const [selected, set] = useState(() => new Set(paths(value)));
  const [query, search] = useState("");
  const result = useTarget(column.relation_target || "", true);
  const [limit, more] = useState(60);
  const items = new Map(
    result?.data?.notes.filter((n) => n.path !== path).map((n) => [n.path, n.title]),
  );
  const candidates = [...new Set([...paths(value), ...items.keys()])].filter((p) =>
    (p + " " + (items.get(p) || "")).toLowerCase().includes(query.toLowerCase().trim()),
  );
  return (
    <EditorDialog
      title={"关联 · " + column.name}
      action="保存关联"
      close={close}
      disabled={!result?.data}
      submit={() => save([...selected])}
    >
      <input
        className="vellum-input"
        placeholder="搜索标题或路径"
        value={query}
        onChange={(e) => {
          search(e.target.value);
          more(60);
        }}
      />
      <div className="db-selected">
        <span>
          已选 {selected.size} 条
          {column.relation_reverse_column ? " · 同步到「" + column.relation_reverse_column + "」" : ""}
        </span>
        <button type="button" onClick={() => set(new Set())}>
          清空选择
        </button>
      </div>
      {!result ? (
        <small>正在读取记录…</small>
      ) : result.error ? (
        <p role="alert">{result.error}</p>
      ) : (
        <div className="db-candidates">
          {candidates.slice(0, limit).map((p) => (
            <label key={p}>
              <input
                type="checkbox"
                checked={selected.has(p)}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(p);
                  else next.delete(p);
                  set(next);
                }}
              />
              <span>
                {items.get(p) || "记录失效，可取消勾选"}
                <small>{p}</small>
              </span>
            </label>
          ))}
          {!candidates.length && <small>没有匹配的记录</small>}
          {limit < candidates.length && (
            <button type="button" onClick={() => more(limit + 60)}>
              显示更多
            </button>
          )}
        </div>
      )}
    </EditorDialog>
  );
}

function databases(tree: VaultTreeNode[]): VaultTreeNode[] {
  return tree.flatMap((node) => [
    ...(["database", "base"].includes(node.kind) ? [node] : []),
    ...databases(node.children || []),
  ]);
}
const types = {
  text: "文本",
  number: "数字",
  select: "单选",
  multi_select: "多选",
  status: "状态",
  date: "日期",
  checkbox: "复选框",
  relation: "关联",
  rollup: "汇总",
  formula: "公式",
};
const aggregations: Record<string, string> = {
  count: "记录数",
  sum: "求和",
  avg: "平均值",
  min: "最小值",
  max: "最大值",
  percent_checked: "勾选比例 (%)",
  show_original: "显示原值",
};
const keyFor = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, "_");

export function FieldEditor({
  config,
  dbPath,
  existing,
  save,
  close,
}: {
  config: DatabaseConfig;
  dbPath: string;
  existing?: ColumnDef;
  save: (next: DatabaseConfig) => Promise<void>;
  close: () => void;
}) {
  const tree = useWorkspaceStore((s) => s.tree);
  const [name, setName] = useState(existing?.name || "");
  const [kind, setKind] = useState(existing?.col_type || "text");
  const [choices, setChoices] = useState("");
  const [target, setTarget] = useState("");
  const [reverse, setReverse] = useState(false);
  const [back, setBack] = useState(config.name);
  const [formula, setFormula] = useState(existing?.formula || "");
  const input = useRef<HTMLTextAreaElement>(null);
  const relations = config.columns.filter((c) => c.col_type === "relation");
  const [rel, setRel] = useState(existing?.rollup_relation || relations[0]?.id || "");
  const [agg, setAgg] = useState(existing?.rollup_aggregation || "count");
  const [prop, setProp] = useState(existing?.rollup_property || "title");
  const link = relations.find((c) => c.id === rel);
  const source =
    kind === "rollup" && link?.relation_target?.endsWith(".json") ? link.relation_target : "";
  const result = useTarget(source, false);
  const cols =
    result?.data?.columns.filter(
      (c) => !["formula", "rollup", "relation", "created_time", "updated_time"].includes(c.col_type),
    ) || [];
  const available = cols.filter((c) =>
    agg === "percent_checked"
      ? c.col_type === "checkbox"
      : agg === "show_original" || c.col_type === "number",
  );
  const list = ["status", "select", "multi_select"].includes(kind);
  const options = [
    ...new Set(
      choices
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const dual = kind === "relation" && target && target !== dbPath && reverse;
  const invalidRollup =
    kind === "rollup" &&
    (!link ||
      (!!source && !result?.data) ||
      (agg !== "count" && (source ? !available.some((c) => c.id === prop) : !prop.trim())));
  const insert = (text: string) => {
    const el = input.current!;
    const pos = el.selectionStart;
    setFormula(formula.slice(0, pos) + text + formula.slice(el.selectionEnd));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + text.length, pos + text.length);
    });
  };
  return (
    <EditorDialog
      title={existing ? "编辑计算列" : "新建属性"}
      action={existing ? "保存属性" : "确认添加"}
      close={close}
      disabled={
        !name.trim() ||
        (list && !options.length) ||
        (kind === "formula" && !formula.trim()) ||
        !!(dual && !back.trim()) ||
        invalidRollup
      }
      submit={async () => {
        const id = existing?.id || keyFor(name);
        if (config.columns.some((c) => c.id !== existing?.id && (c.id === id || c.name === name.trim())))
          throw Error("字段名称重复，请换一个名称");
        const col: ColumnDef = {
          width: kind === "relation" ? 210 : 150,
          options: [],
          ...existing,
          id,
          name: name.trim(),
          col_type: kind,
        };
        if (list)
          col.options = options.map((label, i) => ({
            label,
            color: ["blue", "green", "amber", "purple"][i % 4],
          }));
        if (kind === "relation") {
          col.relation_target = target || null;
          col.relation_reverse_column = dual ? back.trim() : null;
        }
        if (kind === "formula") col.formula = formula.trim();
        if (kind === "rollup") {
          col.rollup_relation = rel;
          col.rollup_property = agg === "count" ? "title" : prop.trim();
          col.rollup_aggregation = agg;
        }
        await save({
          ...config,
          columns: existing
            ? config.columns.map((c) => (c.id === id ? col : c))
            : [...config.columns, col],
        });
      }}
    >
      <div className="db-pair">
        <label>
          属性名称
          <input
            className="vellum-input"
            placeholder="例如 总工时"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          属性类型
          <select
            className="vellum-input"
            disabled={!!existing}
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            {Object.entries(types).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {list && (
        <label>
          选项
          <input
            className="vellum-input"
            placeholder="选项，用逗号分隔"
            value={choices}
            onChange={(e) => setChoices(e.target.value)}
          />
        </label>
      )}
      {kind === "relation" && (
        <>
          <label>
            目标数据库
            <select
              className="vellum-input"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setReverse(false);
              }}
            >
              <option value="">全部 Markdown 笔记</option>
              {databases(tree).map((db) => (
                <option key={db.path} value={db.path}>
                  {db.name} · {db.path}
                </option>
              ))}
            </select>
          </label>
          {target && target !== dbPath && (
            <label className="db-check">
              <input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} />
              在目标库同步创建反向关联
            </label>
          )}
          {dual && (
            <label>
              反向属性名称
              <input className="vellum-input" value={back} onChange={(e) => setBack(e.target.value)} />
            </label>
          )}
          <small>
            关联保存为笔记库内的相对路径。
            {dual ? "在任意一侧修改，另一侧都会同步更新。" : "可从关联标签直接打开笔记。"}
          </small>
        </>
      )}
      {kind === "rollup" &&
        (!relations.length ? (
          <small>请先在本库添加一个关联属性。</small>
        ) : (
          <>
            <label>
              关联属性
              <select
                className="vellum-input"
                value={rel}
                onChange={(e) => {
                  setRel(e.target.value);
                  setProp("title");
                  setAgg("count");
                }}
              >
                {relations.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="db-pair">
              <label>
                计算方式
                <select
                  className="vellum-input"
                  value={agg}
                  onChange={(e) => {
                    setAgg(e.target.value);
                    setProp("");
                  }}
                >
                  {Object.entries(aggregations).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {agg !== "count" && (
                <label>
                  目标属性
                  {source ? (
                    <select
                      className="vellum-input"
                      value={prop}
                      onChange={(e) => setProp(e.target.value)}
                    >
                      <option value="">请选择属性</option>
                      {available.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="vellum-input"
                      placeholder="Markdown 属性名"
                      value={prop}
                      onChange={(e) => setProp(e.target.value)}
                    />
                  )}
                </label>
              )}
            </div>
            {result?.error ? (
              <p role="alert">{result.error}</p>
            ) : (
              <small>
                {source && !result
                  ? "正在读取字段…"
                  : source && agg !== "count" && !available.length
                    ? "目标库暂无匹配的属性，请先添加相应的基础字段。"
                    : "按有效关联去重计算，忽略已删除记录。比例以全部有效记录为分母。"}
              </small>
            )}
          </>
        ))}
      {kind === "formula" && (
        <>
          <label>
            公式表达式
            <textarea
              className="vellum-input"
              ref={input}
              rows={3}
              value={formula}
              onChange={(e) => setFormula(e.target.value)}
              placeholder={'例如 if(prop("done"), "已完成", "进行中")'}
            />
          </label>
          <small>点击属性插入引用，列名修改后仍按原 ID 计算。</small>
          <div className="db-insert">
            {config.columns
              .filter((c) => c.id !== existing?.id)
              .map((c) => (
                <button
                  type="button"
                  key={c.id}
                  title={c.id}
                  onClick={() => insert("prop(" + JSON.stringify(c.id) + ")")}
                >
                  {c.name}
                </button>
              ))}
          </div>
          <small>
            支持四则运算、if、round、concat、length、dateBetween
            等。保存后在表格查看结果，点击列名旁的设置可修改。
          </small>
        </>
      )}
    </EditorDialog>
  );
}
