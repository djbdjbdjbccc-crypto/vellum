import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, X } from "lucide-react";
import { vellumApi } from "../../lib/api";
import { pageTarget, safeWiki } from "../../lib/pageLinks";

export type PageChoice = { path: string; title: string };
export function LinkDialog({
  label,
  missing,
  choose,
  cancel,
  manual,
}: {
  label: string;
  missing?: string;
  choose: (choice: PageChoice) => Promise<void>;
  cancel: () => void;
  manual?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [notes, setNotes] = useState<PageChoice[]>([]);
  const [query, search] = useState(missing || "");
  const [error, fail] = useState("");
  const [loading, load] = useState(true);
  const [busy, setBusy] = useState(false);
  const [active, select] = useState(0);
  const [limit, more] = useState(40);
  useEffect(() => {
    const el = ref.current!;
    let alive = true;
    el.showModal();
    el.querySelector("input")?.select();
    if (!manual)
      vellumApi
        .relationOptions("", true)
        .then((res) => {
          if (!alive) return;
          setNotes(res.notes.filter((n) => safeWiki(n.path) && !n.path.includes("#")));
          load(false);
        })
        .catch((e) => {
          if (alive) {
            fail(String(e));
            load(false);
          }
        });
    return () => {
      alive = false;
      el.close();
    };
  }, []);
  const needle = query.trim().toLowerCase();
  const results = notes.filter((n) => (n.path + " " + n.title).toLowerCase().includes(needle));
  const rows = results.slice(0, limit);
  const placeholder = query.trim() || label.trim();
  const allowNew =
    safeWiki(placeholder) &&
    !/[#\\/:*?"<>]/.test(placeholder) &&
    !notes.some((n) =>
      [n.title, pageTarget(n.path), pageTarget(n.path).split("/").pop()].some(
        (s) => s?.toLowerCase() === placeholder.toLowerCase(),
      ),
    );
  const pick = async (n: PageChoice) => {
    if (busy) return;
    setBusy(true);
    try {
      await choose(n);
    } catch (e) {
      fail(String(e));
      setBusy(false);
    }
  };
  return createPortal(
    <dialog
      className="page-link-dialog"
      aria-label={manual ? "复制段落链接" : missing ? "选择要打开的页面" : "链接到页面"}
      ref={ref}
      onClick={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{manual ? "复制段落链接" : missing ? "选择要打开的页面" : "链接到页面"}</strong>
        <button type="button" aria-label="取消" disabled={busy} onClick={cancel}>
          <X size={16} />
        </button>
      </header>
      {manual ? (
        <>
          <p>无法自动写入剪贴板，请按 Ctrl+C 复制。</p>
          <input className="vellum-input" readOnly value={manual} />
        </>
      ) : (
        <>
          {missing && <p>链接没有唯一的目标。请按路径选择，或搜索其他页面。</p>}
          <input
            className="vellum-input"
            aria-label="搜索页面"
            placeholder="搜索标题或路径"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              select(0);
              more(40);
              ref.current?.querySelector(".link-results")?.scrollTo(0, 0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && rows[active]) {
                e.preventDefault();
                void pick(rows[active]);
              }
              if (["ArrowUp", "ArrowDown"].includes(e.key) && rows.length) {
                e.preventDefault();
                const next = (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
                select(next);
                ref.current
                  ?.querySelectorAll(".link-results button")
                  [next]?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
          <div className="link-results">
            {loading ? (
              <p>正在查找页面…</p>
            ) : !rows.length && !error ? (
              <p>没有找到页面，试试其他关键词。</p>
            ) : null}
            {rows.map((n, i) => (
              <button
                key={n.path}
                type="button"
                disabled={busy}
                data-active={i === active}
                onMouseMove={() => select(i)}
                onClick={() => void pick(n)}
              >
                <FileText size={15} />
                <span>
                  {n.title}
                  <small>{n.path}</small>
                </span>
              </button>
            ))}
            {limit < results.length && (
              <button type="button" onClick={() => more(limit + 40)}>
                显示更多
              </button>
            )}
          </div>
          {!loading && !error && allowNew && (
            <button
              className="pending-link"
              type="button"
              disabled={busy}
              onClick={() => void pick({ path: "", title: placeholder })}
            >
              {missing ? "新建并打开" : "先链接，稍后创建"}「{placeholder}」
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </dialog>,
    document.body,
  );
}
