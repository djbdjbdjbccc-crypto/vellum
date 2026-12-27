import { useState, useEffect, useRef, useMemo } from "react";
import {
  Library,
  Workflow,
  Network,
  BookOpen,
  ArrowUpRight,
  Search,
  Download,
  RefreshCw,
  X,
  Plus,
  PenLine,
} from "lucide-react";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { vellumApi } from "../../lib/api";
import type { VaultTreeNode, WorkspaceTab } from "../../types/vellum";
import { type Course, organize } from "../study/model";
import { type Extracts, request, readSources, download } from "../study/storage";
import { openSpace } from "./KnowledgeButtons";
import {
  createSet,
  fromNotes,
  fromCards,
  display,
  search,
  markdown,
  type Space,
  type SourceSet,
  type Knowledge,
  type View,
  type Origin,
  type Topic,
  type Note,
  type Layout,
  type Edit,
} from "./model";
import { Diagram } from "./Diagram";
import { downloadBlob } from "./export";
import "./knowledge.css";

type Target = NonNullable<WorkspaceTab["knowledge"]>;
type Data = { graph: Knowledge; extracts: Extracts; warnings: string[] };
function pathsOf(tree: VaultTreeNode[]): string[] {
  return tree.flatMap((n) => [...(/\.md$/i.test(n.path) ? [n.path] : []), ...pathsOf(n.children)]);
}
function Home({ root }: { root: string }) {
  const tree = useWorkspaceStore((s) => s.tree);
  const studyEnabled = useWorkspaceStore((s) => s.corePlugins.study_hub !== false);
  const [entries, list] = useState<SourceSet[]>([]),
    [error, warn] = useState("");
  const [selected, choose] = useState<string[]>([]),
    [name, title] = useState(""),
    [query, filter] = useState("");
  const [create, toggle] = useState(false);
  useEffect(() => {
    request<{ entries: SourceSet[]; warnings: string[] }>(root, "knowledgeList")
      .then((v) => {
        list(v.entries.sort((a, b) => (b.updated || 0) - (a.updated || 0)));
        warn(v.warnings.join("\n"));
      })
      .catch((e) => warn(String(e)));
  }, [root]);
  const paths = pathsOf(tree).filter((p) => p.toLowerCase().includes(query.toLowerCase()));
  return (
    <div className="km km-home">
      <div className="km-row">
        <Library size={23} />
        <h1>知识库</h1>
        <span className="spacer" />
        <button className="primary" onClick={() => toggle(!create)}>
          <Plus size={15} />
          {create ? "收起" : "组合笔记"}
        </button>
      </div>
      <p>
        把相关笔记放在一起，按主题检索、查看关联或生成思维导图。
        {studyEnabled ? "课程可以从学习中心加入。" : ""}
      </p>
      {error && <p role="alert">{error}</p>}
      {(create || !entries.length) && (
        <section className="km-picker">
          <div className="km-row">
            <input
              aria-label="知识库名称"
              placeholder="知识库名称（可选）"
              value={name}
              onChange={(e) => title(e.target.value)}
              maxLength={70}
            />
            <input placeholder="筛选库内笔记" value={query} onChange={(e) => filter(e.target.value)} />
          </div>
          <div>
            {paths.map((p) => (
              <label key={p}>
                <input
                  type="checkbox"
                  checked={selected.includes(p)}
                  onChange={() =>
                    choose((old) => (old.includes(p) ? old.filter((x) => x !== p) : [...old, p]))
                  }
                />
                {p}
              </label>
            ))}
          </div>
          <div className="km-row">
            <small>已选 {selected.length} 篇</small>
            <span className="spacer" />
            <button
              disabled={!selected.length}
              className="primary"
              onClick={() =>
                openSpace(
                  createSet(
                    name.trim() ||
                      selected[0].split("/").pop()!.replace(/\.md$/i, "") +
                        (selected.length > 1 ? " 等 " + selected.length + " 篇" : ""),
                    selected,
                  ),
                  "library",
                )
              }
            >
              构建知识库
            </button>
          </div>
        </section>
      )}
      {entries.length > 0 && <h3>最近使用</h3>}
      {entries.map((s) => (
        <div className="km-row km-record" key={s.id}>
          <button className="km-name" onClick={() => openSpace(s, "library")}>
            <BookOpen size={16} />
            {s.name}
          </button>
          <small>{s.course ? "课程" : s.paths.length + " 篇笔记"}</small>
          <span className="spacer" />
          <button onClick={() => openSpace(s, "map")}>思维导图</button>
          <button onClick={() => openSpace(s, "network")}>知识网络</button>
        </div>
      ))}
    </div>
  );
}

async function derive(root: string, source: SourceSet): Promise<Data> {
  const warnings: string[] = [],
    extracts: Extracts = {};
  if (source.course) {
    const { courses } = await request<{ courses: Course[] }>(root, "list");
    const c = courses.find((c) => c.id === source.course);
    if (!c) throw Error("找不到这门课，请检查当前笔记库。");
    await readSources(root, c, extracts, (s) => warnings.push(s));
    if (c.sources.some((s) => !s.archived && (!s.count || s.error || s.warnings?.length)))
      warnings.push("部分资料未完整读取，可到学习中心核对。");
    return { graph: fromCards(c.name, organize(c, extracts)), extracts, warnings };
  }
  const notes: Note[] = [];
  for (const path of source.paths) {
    try {
      if (useWorkspaceStore.getState().vaultInfo?.root_path !== root) throw Error("笔记库已切换");
      const { title, body } = await vellumApi.readNote(path);
      notes.push({ path, title, body });
    } catch (e) {
      warnings.push("未能读取 " + path + " · " + String(e));
    }
  }
  return {
    graph: fromNotes(
      notes.length === 1 && source.paths.length === 1 ? notes[0].title : source.name,
      notes,
    ),
    extracts,
    warnings,
  };
}
function jump(o: Origin, root: string) {
  if (!o.path) return;
  const state = useWorkspaceStore.getState();
  if (o.line)
    useWorkspaceStore.setState({
      jump: { root, path: o.path, line: o.line, text: o.text, pane: state.activePaneId },
    });
  state.openItem("note", o.path, o.name);
}
function Details({
  topic,
  space,
  g,
  root,
  extracts,
  editing,
  edit,
  modify,
  pick,
}: {
  topic: Topic;
  space: Space;
  g: Knowledge;
  root: string;
  extracts: Extracts;
  editing: boolean;
  edit: (b: boolean) => void;
  modify: (id: string, patch: Edit) => void;
  pick: (topic?: Topic) => void;
}) {
  const prefs = space.edits[topic.id] || {};
  const [alias, label] = useState(prefs.alias || ""),
    [memo, write] = useState(prefs.memo || "");
  const related = g.relations.filter((e) => e.from === topic.id || e.to === topic.id);
  const notify = useWorkspaceStore((s) => s.notify);
  return (
    <aside>
      <div className="km-row">
        <strong>节点详情</strong>
        <span className="spacer" />
        <button aria-label="编辑节点" onClick={() => edit(true)}>
          <PenLine size={14} />
        </button>
        <button aria-label="关闭节点详情" onClick={() => pick()}>
          <X size={15} />
        </button>
      </div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            modify(topic.id, { alias: alias.trim() || undefined, memo: memo.trim() || undefined });
            edit(false);
          }}
        >
          <label>
            显示名
            <input
              autoFocus
              placeholder={topic.title}
              maxLength={140}
              value={alias}
              onChange={(e) => label(e.target.value)}
            />
          </label>
          <label>
            我的批注
            <textarea rows={4} maxLength={4000} value={memo} onChange={(e) => write(e.target.value)} />
          </label>
          <small>仅修改本知识库的显示，不更改原文。</small>
          <div className="km-row">
            <button className="primary" type="submit">
              保存节点
            </button>
            <button
              type="button"
              onClick={() => {
                label(prefs.alias || "");
                write(prefs.memo || "");
                edit(false);
              }}
            >
              取消
            </button>
          </div>
        </form>
      ) : (
        <>
          <h3>{display(topic, space)}</h3>
          {topic.answer && <p>{topic.answer}</p>}
          {prefs.memo && <blockquote>{prefs.memo}</blockquote>}
        </>
      )}
      {topic.origins.length > 0 && <h4>原文与出处</h4>}
      {topic.origins.map((o, i) => {
        const ev = o.evidence,
          src = ev?.source;
        const parts = src?.key ? extracts[src.key] : undefined;
        return (
          <div className="km-origin" key={i}>
            <small>
              {o.name} · {o.at}
            </small>
            {o.text && <p>{o.text}</p>}
            {o.path && (
              <button onClick={() => jump(o, root)}>
                {o.line ? "定位原文" : "打开笔记"}
                <ArrowUpRight size={13} />
              </button>
            )}
            {ev && parts && (
              <details>
                <summary>查看上下文</summary>
                {parts.slice(Math.max(0, ev.index - 2), ev.end + 3).map((p, j) => (
                  <p key={j}>
                    <small>{p.at}</small>
                    <br />
                    {p.text}
                  </p>
                ))}
              </details>
            )}
            {src && (
              <button onClick={() => void download(root, src).catch((e) => notify(String(e), "error"))}>
                <Download size={13} />
                原件
              </button>
            )}
          </div>
        );
      })}
      {related.length > 0 && <h4>关联依据 · {related.length}</h4>}
      {related.map((e) => {
        const other = g.nodes.get(e.from === topic.id ? e.to : e.from)!;
        return (
          <button className="km-link" key={other.id} onClick={() => pick(other)}>
            {display(other, space)}
            <small>{e.reason}</small>
          </button>
        );
      })}
      {topic.children.length > 0 && <h4>下级主题</h4>}
      {topic.children.map((id) => (
        <button className="km-link" key={id} onClick={() => pick(g.nodes.get(id))}>
          {display(g.nodes.get(id)!, space)}
        </button>
      ))}
    </aside>
  );
}

function Reader({ root, target }: { root: string; target: Target }) {
  const { source } = target;
  const [view, switchView] = useState<View>(target.view),
    [space, setSpace] = useState<Space>();
  const [data, setData] = useState<Data>(),
    [error, warn] = useState(""),
    [status, statusText] = useState("加载中");
  const [selected, choose] = useState<string>(),
    [editing, edit] = useState(false),
    [match, locate] = useState<Topic>();
  const [query, searchFor] = useState(""),
    [limit, more] = useState(60);
  const [epoch, refresh] = useState(0);
  const [wide, full] = useState(false);
  useEffect(() => {
    if (!wide) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") full(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [wide]);
  const revision = useWorkspaceStore((s) => s.revision);
  const notify = useWorkspaceStore((s) => s.notify);
  const openItem = useWorkspaceStore((s) => s.openItem);
  const studyEnabled = useWorkspaceStore((s) => s.corePlugins.study_hub !== false);
  // Serialize quick drags/edits and send the acknowledged revision, never a speculative one.
  const latest = useRef<Space>(),
    pending = useRef(Promise.resolve()),
    failed = useRef(false);
  function commit(next: Space) {
    if (failed.current) {
      notify("请先重新载入知识库", "error");
      return;
    }
    const draft = { ...next, updated: Date.now() };
    latest.current = draft;
    setSpace(draft);
    statusText("保存中");
    pending.current = pending.current.then(async () => {
      if (failed.current) return;
      try {
        const revision = await request<number>(root, "knowledgeSave", {
          id: draft.id,
          revision: latest.current!.revision,
          data: draft,
        });
        const last = latest.current === draft;
        latest.current!.revision = revision;
        if (last) statusText("已保存");
      } catch (e) {
        failed.current = true;
        warn(String(e));
        statusText("未保存");
        notify(String(e), "error");
      }
    });
  }
  useEffect(() => {
    switchView(target.view);
  }, [target]);
  useEffect(() => {
    let alive = true;
    void pending.current
      .then(async () => {
        const saved = await request<Space | null>(root, "knowledgeRead", { id: source.id });
        if (!alive) return;
        failed.current = false;
        warn("");
        if (saved) {
          latest.current = saved;
          setSpace(saved);
          statusText("已保存");
        } else commit({ ...source, schema: 1, revision: 0, layout: "logic", edits: {} });
      })
      .catch((e) => {
        if (alive) warn(String(e));
      });
    return () => {
      alive = false;
    };
  }, [root, source.id, epoch]);
  useEffect(() => {
    if (!space) return;
    let alive = true;
    void derive(root, space)
      .then((d) => {
        if (alive) setData(d);
      })
      .catch((e) => {
        if (alive) warn(String(e));
      });
    return () => {
      alive = false;
    };
  }, [root, space?.id, revision, epoch]);
  const g = data?.graph;
  const results = useMemo(() => (g && space ? search(g, space, query) : []), [g, space, query]);
  function reload() {
    setData(undefined);
    setSpace(undefined);
    refresh((n) => n + 1);
  }
  if (!g || !space || !data)
    return (
      <div className="km km-home">
        {error || "正在整理知识点…"} {error && <button onClick={reload}>重新加载</button>}
      </div>
    );
  const current = selected ? g.nodes.get(selected) : undefined;
  const mode = view === "network" ? "network" : space.layout;
  function pick(t?: Topic, editing = false) {
    choose(t?.id);
    edit(editing);
    locate(undefined);
  }
  const modify = (id: string, patch: Edit) =>
    commit({ ...space, edits: { ...space.edits, [id]: { ...space.edits[id], ...patch } } });
  const reset = () => {
    const edits = { ...space.edits };
    for (const [id, pref] of Object.entries(edits)) {
      const positions = { ...pref.positions };
      delete positions[mode];
      edits[id] = { ...pref, positions };
    }
    commit({ ...space, edits });
  };
  return (
    <div className={wide ? "km km-wide" : "km"}>
      <div className="km-row km-head">
        <button
          title="全部知识库"
          onClick={() => openItem("knowledge", "__knowledge__", "知识库", "📚")}
        >
          <Library size={16} />
        </button>
        <strong>{g.root.title}</strong>
        <small>
          {g.nodes.size - 1} 个节点 · {g.relations.length} 条关联
        </small>
        <span className="spacer" />
        <small>{status}</small>
        <button onClick={() => full(!wide)}>{wide ? "退出专注" : "专注"}</button>
        <button aria-label="刷新知识库" title="重新读取来源和布局" onClick={reload}>
          <RefreshCw size={14} />
        </button>
        <button
          onClick={() =>
            downloadBlob(
              space.name,
              "md",
              new Blob([markdown(g, space)], { type: "text/markdown;charset=utf-8" }),
            )
          }
        >
          <Download size={14} />
          大纲
        </button>
      </div>
      <div className="km-row km-tabs">
        {space.paths.length === 1 && (
          <button onClick={() => openItem("note", space.paths[0], g.root.title)}>
            <BookOpen size={14} />
            文档
          </button>
        )}
        {space.course && studyEnabled && (
          <button
            onClick={() => {
              localStorage.setItem("vellum.study." + root, space.course!);
              openItem("study", "__study__", "学习中心", "🎓");
            }}
          >
            课程
          </button>
        )}
        <button aria-pressed={view === "library"} onClick={() => switchView("library")}>
          <Library size={14} />
          知识总览
        </button>
        <button aria-pressed={view === "map"} onClick={() => switchView("map")}>
          <Workflow size={14} />
          思维导图
        </button>
        <button aria-pressed={view === "network"} onClick={() => switchView("network")}>
          <Network size={14} />
          知识网络
        </button>
        <span className="spacer" />
        {view === "map" && (
          <select
            aria-label="导图布局"
            value={space.layout}
            onChange={(e) => commit({ ...space, layout: e.target.value as Layout })}
          >
            <option value="logic">逻辑图</option>
            <option value="tree">树状图</option>
            <option value="radial">放射图</option>
          </select>
        )}
      </div>
      {(error || data.warnings.length > 0) && (
        <div role="alert">
          {error || data.warnings.join("\n")} {error && <button onClick={reload}>重新加载</button>}
        </div>
      )}
      <div className="km-row km-search">
        <Search size={15} />
        <input
          placeholder="搜索主题、批注或原文，空格分隔关键词"
          value={query}
          onChange={(e) => {
            searchFor(e.target.value);
            more(60);
            locate(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results.length) {
              const t = results[(results.indexOf(match!) + 1) % results.length];
              pick(t);
              locate(t);
            }
          }}
        />
        {query && (
          <>
            <small>{results.length} 条 · 回车定位</small>
            <button
              aria-label="清空搜索"
              onClick={() => {
                searchFor("");
                locate(undefined);
              }}
            >
              <X size={13} />
            </button>
          </>
        )}
      </div>
      <div className="km-body">
        {view === "library" ? (
          <div className="km-results">
            {results.length === 0 && <p>没有匹配的知识点</p>}
            {results.slice(0, limit).map((t) => (
              <button
                className="km-result"
                key={t.id}
                aria-pressed={selected === t.id}
                onClick={() => pick(t)}
              >
                <small>
                  {display(g.nodes.get(t.parent!)!, space)} ·{" "}
                  {t.origins.length ? t.origins.length + " 处来源" : t.children.length + " 项"}
                </small>
                <strong>{display(t, space)}</strong>
                {t.answer && <span>{t.answer}</span>}
                {space.edits[t.id]?.memo && <span>{space.edits[t.id].memo}</span>}
              </button>
            ))}
            {results.length > limit && <button onClick={() => more((n) => n + 60)}>继续显示</button>}
          </div>
        ) : (
          <Diagram
            g={g}
            space={space}
            mode={mode}
            selected={current}
            pick={pick}
            modify={modify}
            reset={reset}
            match={match}
          />
        )}
        {current && (
          <Details
            key={current.id}
            topic={current}
            space={space}
            root={root}
            g={g}
            extracts={data.extracts}
            editing={editing}
            edit={edit}
            modify={modify}
            pick={pick}
          />
        )}
      </div>
    </div>
  );
}
export default function KnowledgeTab({ target }: { target?: Target }) {
  const root = useWorkspaceStore((s) => s.vaultInfo?.root_path);
  if (!root) return null;
  return target ? <Reader root={root} target={target} /> : <Home root={root} />;
}
