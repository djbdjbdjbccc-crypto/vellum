import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp, CaseSensitive, ChevronDown, ChevronRight, X } from "lucide-react";
import { EditorView } from "@codemirror/view";
import { confirmDialog } from "../workspace/ActionDialog";
import { indexFrom } from "../../lib/pageFind";
import { docOf, highlight, matches, replaceHits, selection, type PageEditor } from "./pageFindAdapters";
import "./pageFind.css";

export type FindRequest = { view: PageEditor; replace: boolean };
export function PageFind({ request, close, blocked }: {
  request: FindRequest; close: () => void; blocked: boolean;
}) {
  const { view } = request;
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [value, setValue] = useState("");
  const [exact, setExact] = useState(false);
  const [expanded, setExpanded] = useState(request.replace);
  const [anchor, setAnchor] = useState(0);
  const [notice, setNotice] = useState("");
  const source = view instanceof EditorView;
  const subscribe = useCallback((changed: () => void) => {
    if (view instanceof EditorView) {
      view.dom.addEventListener("vellum:source-change", changed);
      return () => view.dom.removeEventListener("vellum:source-change", changed);
    }
    view.on("transaction", changed);
    return () => { view.off("transaction", changed); };
  }, [view]);
  const doc = useSyncExternalStore(subscribe, () => docOf(view));
  const latest = useRef({ blocked, doc });
  latest.current = { blocked, doc };
  const hits = useMemo(() => matches(view, query, exact), [view, doc, query, exact]);
  const index = indexFrom(hits, anchor);
  const current = hits[index];

  useEffect(() => {
    const { text, from } = selection(view);
    if (text && !/[\r\n]/.test(text)) {
      setQuery(text);
      setAnchor(from);
    }
    if (request.replace) setExpanded(true);
    input.current?.focus();
    input.current?.select();
  }, [request, view]);

  useEffect(() => {
    if (docOf(view) === doc) highlight(view, hits, index, !!input.current?.closest(".page-find")?.contains(document.activeElement));
  }, [view, doc, hits, index]);
  useEffect(() => () => highlight(view, [], -1, false), [view]);

  const step = (offset: number) => {
    if (!hits.length) return;
    setNotice("");
    if (hits.length === 1) highlight(view, hits, index, true);
    else setAnchor(hits[(index + offset + hits.length) % hits.length].from);
  };
  const replace = async (all: boolean) => {
    if (!current || blocked) return;
    const targets = all ? hits : [current];
    if (all && targets.length > 1 && !await confirmDialog({
      title: "替换当前页的 " + targets.length + " 处匹配？",
      message: (value ? "将「" + query + "」替换为「" + value + "」。" : "将删除所有「" + query + "」。") +
        (source ? "源码包括页面属性和 Markdown 标记。" : "") + "可用 Ctrl+Z 一次撤销。",
      confirmText: "确认替换",
    })) return;
    if (!input.current?.isConnected) return;
    if (latest.current.blocked || latest.current.doc !== doc || docOf(view) !== doc) {
      setNotice("页面已更新，请重新核对");
      return;
    }
    replaceHits(view, targets, value);
    setAnchor(all ? 0 : current.from + value.length);
    setNotice("已替换 " + targets.length + " 处");
    input.current.focus();
  };

  return (
    <div className="page-find" role="search" aria-label="页内查找">
      <div className="find-row">
        <button title="显示或收起替换" aria-label="显示或收起替换" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </button>
        <div className="find-term">
          <input aria-label="查找内容" ref={input} value={query} placeholder={source ? "在源码中查找" : "在正文中查找"}
            onChange={e => { setQuery(e.target.value); setAnchor(0); setNotice(""); }}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              }
            }} />
          <span role="status">{query ? hits.length ? (index + 1) + " / " + hits.length : "无结果" : ""}</span>
        </div>
        <button title="区分大小写" aria-label="区分大小写" aria-pressed={exact} onClick={() => { setExact(!exact); setAnchor(0); setNotice(""); }}><CaseSensitive /></button>
        <button disabled={!current} title="上一处 (Shift+Enter)" aria-label="上一处" onClick={() => step(-1)}><ArrowUp /></button>
        <button disabled={!current} title="下一处 (Enter)" aria-label="下一处" onClick={() => step(1)}><ArrowDown /></button>
        <button title="关闭查找 (Esc)" aria-label="关闭查找" onClick={close}><X /></button>
      </div>
      {expanded && <div className="find-row find-replace">
        <div className="find-term">
          <input value={value} aria-label="替换内容" placeholder="替换为（留空删除）"
            onChange={e => { setValue(e.target.value); setNotice(""); }}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void replace(false);
              }
            }} />
        </div>
        <button disabled={!current || blocked} onClick={() => void replace(false)}>替换</button>
        <button disabled={!current || blocked} onClick={() => void replace(true)}>全部替换</button>
      </div>}
      {expanded && (blocked || notice || source) && <div className="find-status" role="status">
        {blocked ? "请先处理页面冲突" : notice || "范围包含页面属性和 Markdown 标记"}
      </div>}
    </div>
  );
}
