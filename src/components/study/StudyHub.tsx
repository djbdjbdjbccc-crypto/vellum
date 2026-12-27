import { useEffect, useMemo, useState, useRef } from "react";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Clock3,
  Download,
  FileText,
  GraduationCap,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from "lucide-react";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { confirmDialog, promptDialog } from "../workspace/ActionDialog";
import { settleEdits } from "../../lib/pageActions";
import {
  type Course,
  type Card,
  type Source,
  type Mark,
  type Evidence,
  organize,
  createCourse,
  includesQuery,
  grades,
} from "./model";
import {
  type Extracts,
  type FileItem,
  download,
  readSources,
  importFiles,
  persist,
  publish,
  request,
} from "./storage";
import { ImportPanel, RolePicker } from "./ImportPanel";
import { Review } from "./Review";
import { exercises } from "./exam";
import "./study.css";
import { KnowledgeButtons } from "../knowledge/KnowledgeButtons";

export default function StudyHub() {
  const root = useWorkspaceStore((s) => s.vaultInfo?.root_path);
  return root ? <Hub key={root} root={root} /> : null;
}
const options = ["全部", "老师明确要求", "历年题", "薄弱点", "已掌握", "暂不复习"];
function Hub({ root }: { root: string }) {
  const { notify, openItem, refreshVault } = useWorkspaceStore();
  const [courses, list] = useState<Course[]>([]),
    [course, set] = useState<Course>();
  const [extracts, load] = useState<Extracts>({});
  const [view, show] = useState<"home" | "add" | "sources" | "review" | "new">("home");
  const [query, search] = useState(""),
    [filter, select] = useState(0),
    [chapter, choose] = useState(""),
    [limit, more] = useState(40);
  const [ref, preview] = useState<Evidence>();
  const [busy, work] = useState(false),
    [message, report] = useState(""),
    [error, warn] = useState("");
  const [merging, merge] = useState<Card>();
  const lock = useRef(false),
    stop = useRef(false),
    [importing, queue] = useState(false);
  const [ready, loaded] = useState(false);
  const [type, selectType] = useState("");
  const [pending, resume] = useState<{ id: string; items: FileItem[] }>();
  const sessionKey = "vellum.study." + root;
  const remember = (c: Course) => {
    set(c);
    list((prev) => [c, ...prev.filter((i) => i.id !== c.id)]);
    try {
      localStorage.setItem(sessionKey, c.id);
    } catch {}
  };
  async function run(fn: () => Promise<void>) {
    if (lock.current) return false;
    lock.current = true;
    work(true);
    warn("");
    try {
      await fn();
      return true;
    } catch (e) {
      warn(String(e));
      return false;
    } finally {
      lock.current = false;
      work(false);
    }
  }
  async function open(c: Course) {
    const cache: Extracts = {};
    await readSources(root, c, cache, warn);
    remember(c);
    load(cache);
    show("home");
    reset();
    report("");
  }
  function reload() {
    void run(async () => {
      const { courses, warnings } = await request<{ courses: Course[]; warnings: string[] }>(
        root,
        "list",
      );
      courses.sort((a, b) => b.updated - a.updated);
      list(courses);
      const last = courses.find((c) => c.id === localStorage.getItem(sessionKey)) || courses[0];
      if (last) await open(last);
      if (warnings.length) warn(warnings.join("\n"));
      loaded(true);
    });
  }
  useEffect(() => {
    reload();
    return () => {
      stop.current = true;
    };
  }, []);
  const save = (c: Course) => run(async () => remember(await persist(root, c)));
  function reset() {
    selectType("");
    search("");
    select(0);
    choose("");
    preview(undefined);
    merge(undefined);
    more(40);
  }
  function changeSource(s: Source, fields: Partial<Source>) {
    if (!course) return;
    const next = {
      ...course,
      sources: course.sources.map((x) => (x.id === s.id ? { ...x, ...fields } : x)),
    };
    void run(async () => {
      const cache = { ...extracts };
      await readSources(root, next, cache, warn);
      remember(await persist(root, next));
      load(cache);
      reset();
    });
  }
  const cards = useMemo(
    () => (course ? organize(course, extracts) : []),
    [course?.marks, course?.sources, course?.session?.ids, extracts],
  );
  useEffect(() => {
    preview(undefined);
  }, [course?.session?.pos, course?.session?.repeat]);
  const types = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) if (c.exercise) counts.set(c.exercise, (counts.get(c.exercise) || 0) + 1);
    return counts;
  }, [cards]);
  const notes = useMemo(
    () =>
      course?.sources.flatMap((s) => {
        const parts = (!s.archived && s.key && extracts[s.key]) || [];
        return exercises(parts)
          .notes.sort((a, b) => a - b)
          .map((i) => ({ name: s.name, part: parts[i] }));
      }) || [],
    [course?.sources, extracts],
  );
  const visible = useMemo(
    () =>
      cards.filter(
        (c) =>
          (!chapter || chapter === c.chapter) &&
          (!type || type === c.exercise) &&
          includesQuery(c, query) &&
          [
            true,
            c.required,
            c.papers > 0,
            [1, 2].includes(c.mark.grade || 0),
            c.mark.grade === 3,
            c.excluded,
          ][filter],
      ),
    [cards, query, chapter, filter, type],
  );
  const chapters = [...new Set(cards.map((c) => c.chapter))].sort((a, b) =>
    a.localeCompare(b, "zh", { numeric: true }),
  );
  const mastered = cards.filter((c) => c.mark.grade === 3).length;
  const weak = cards.filter((c) => [1, 2].includes(c.mark.grade || 0)).length;
  const incomplete =
    course?.sources.filter((s) => !s.archived && (!s.count || s.warnings?.length || s.error)).length ||
    0;
  async function generate(mode: "all" | "weak" | "copy", c = course, cache = extracts) {
    if (!c) return;
    await settleEdits();
    const result = await publish(root, c, cache, mode, remember);
    if (result.errors.length) warn(result.errors.join("\n"));
    if (result.path) {
      await refreshVault();
      if (mode !== "all") openItem("note", result.path, result.path.split("/").pop()!);
      else notify("复习页已保存到「课程复习」", "success");
    }
  }
  function startImport(name: string, date: string, items: FileItem[], retry?: Source) {
    const fresh = view === "new" || !course;
    const c = fresh ? createCourse(name, date) : { ...course, exam: date };
    const cache = fresh ? {} : { ...extracts };
    void run(async () => {
      await settleEdits();
      stop.current = false;
      queue(true);
      reset();
      try {
        const result = await importFiles(
          root,
          c,
          items,
          cache,
          report,
          (value, parts) => {
            remember(value);
            load(parts);
            show("home");
          },
          () => stop.current,
          retry,
        );
        resume(result.remaining.length ? { id: c.id, items: result.remaining } : undefined);
        report(result.summary);
        if (!stop.current) await generate("all", result.current, cache);
      } finally {
        queue(false);
      }
    });
  }
  function mark(card: Card, patch: Mark) {
    if (course)
      void save({ ...course, marks: { ...course.marks, [card.id]: { ...card.mark, ...patch } } });
  }
  function group(card: Card, other?: Card) {
    if (!course) return;
    const marks = { ...course.marks };
    for (const id of [...card.variants, ...(other?.variants || [])]) {
      const m = { ...marks[id] };
      if (other) m.group = card.id;
      else delete m.group;
      marks[id] = m;
    }
    void save({ ...course, marks });
    merge(undefined);
  }
  async function start(sprint: boolean) {
    if (!course) return;
    const ids = visible
      .filter((c) => !c.excluded && (filter === 4 || c.mark.grade !== 3 || c.mark.pin))
      .map((c) => c.id);
    if (!ids.length) {
      warn("没有待复习的条目。可以切换到「已掌握」重新背诵。");
      return;
    }
    if (course.session && course.session.pos < course.session.ids.length) {
      const ok = await confirmDialog({
        title: "重新开始本轮复习",
        message: "重新开始会替换上次未完成的会话进度，但已有的掌握记录会完整保留。确定继续吗？",
        confirmText: "重新开始",
      });
      if (!ok) return;
    }
    void save({
      ...course,
      session: { ids, pos: 0, sprint, seconds: 1200, reviewed: 0, repeat: false },
    }).then((ok) => {
      if (ok) {
        preview(undefined);
        show("review");
      }
    });
  }
  const references = (card: Card) => (
    <div className="refs">
      {card.refs.map((r) => (
        <button className="quiet" key={r.source.id + "-" + r.index} onClick={() => preview(r)}>
          <FileText size={13} />
          {r.source.name} · {r.at}
          {r.emphasis && " · " + r.emphasis}
        </button>
      ))}
    </div>
  );
  const original = (s: Source) => (
    <button className="quiet" title="下载原件副本" onClick={() => void run(() => download(root, s))}>
      <Download size={14} />
      原件
    </button>
  );
  const days = course?.exam
    ? Math.round((Date.parse(course.exam + "T00:00:00") - new Date().setHours(0, 0, 0, 0)) / 86400000)
    : null;
  const back = () => {
    show("home");
    preview(undefined);
  };
  return (
    <div className="study">
      <main>
        <div className="study-row bar">
          <GraduationCap size={19} />
          <strong>学习中心</strong>
          <span className="grow" />
          {courses.length > 0 && (
            <>
              <select
                disabled={busy}
                aria-label="切换课程"
                value={course?.id || ""}
                onChange={(e) => {
                  const c = courses.find((i) => i.id === e.target.value);
                  if (c) void run(() => open(c));
                }}
              >
                {courses.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                disabled={busy}
                className="quiet"
                onClick={() => {
                  show("new");
                  reset();
                }}
              >
                <Plus size={14} />
                新课程
              </button>
            </>
          )}
        </div>
        {error && (
          <div className="alert" role="alert">
            {error}{" "}
            <button onClick={reload} disabled={busy}>
              重新加载
            </button>
            {course && error.includes("手写") && (
              <button disabled={busy} onClick={() => void run(() => generate("copy"))}>
                另存对照稿
              </button>
            )}
          </div>
        )}
        {pending && course?.id === pending.id && !busy && (
          <button onClick={() => startImport(course.name, course.exam, pending.items)}>
            继续导入剩余 {pending.items.length} 份
          </button>
        )}
        {(message || busy) && (
          <div className="study-row status" role="status">
            {busy && !importing ? "保存或加载中…" : message}
            {importing ? (
              <button
                onClick={() => {
                  stop.current = true;
                  report("将在当前文件完成后暂停");
                }}
              >
                暂停导入
              </button>
            ) : (
              message && (
                <button className="quiet" aria-label="关闭提示" onClick={() => report("")}>
                  <X size={13} />
                </button>
              )
            )}
          </div>
        )}
        {ready && (!course || view === "new" || view === "add") ? (
          <fieldset disabled={busy}>
            <ImportPanel
              key={view}
              course={view === "add" ? course : undefined}
              cancel={course ? back : undefined}
              submit={startImport}
            />
          </fieldset>
        ) : course && view === "review" && course.session ? (
          <Review
            course={course}
            cards={cards}
            save={save}
            busy={busy}
            exit={back}
            sources={references}
            weak={() => void run(() => generate("weak"))}
          />
        ) : course && view === "sources" ? (
          <>
            <div className="study-row">
              <button onClick={back}>
                <ArrowLeft size={14} />
                复习总览
              </button>
              <h2>课程资料 · {course.sources.length}</h2>
            </div>
            <p>
              只将确认为老师发放的范围标为「老师划定范围」。同一张试卷只标一份。归档旧版会保留原件和已生成的历史笔记。
            </p>
            {course.sources.map((s) => (
              <article key={s.id}>
                <strong>{s.name}</strong>
                {course.sources.some((x) => x.id !== s.id && x.name === s.name && !x.archived) &&
                  !s.archived && <p className="alert">同名不同内容 · 请核对并归档旧版</p>}
                <p>
                  {s.archived
                    ? "已归档"
                    : s.error ||
                      (s.count === undefined
                        ? s.key
                          ? "等待解析"
                          : "等待重选原文件"
                        : s.count + " 段可读文字")}
                  {s.warnings?.join(" · ")}
                </p>
                <div className="study-row">
                  <fieldset disabled={busy}>
                    <RolePicker value={s.role} change={(role) => changeSource(s, { role })} />
                  </fieldset>
                  {s.key && original(s)}
                  {s.note && (
                    <button onClick={() => openItem("note", s.note!, s.note!)}>打开笔记</button>
                  )}
                  {s.key && !s.archived && (
                    <button disabled={busy} onClick={() => startImport(course.name, course.exam, [], s)}>
                      重新解析
                    </button>
                  )}
                  <button disabled={busy} onClick={() => changeSource(s, { archived: !s.archived })}>
                    {s.archived ? "恢复" : "归档"}
                  </button>
                  {!s.key && (
                    <button disabled={busy} onClick={() => show("add")}>
                      重选文件
                    </button>
                  )}
                </div>
              </article>
            ))}
          </>
        ) : (
          course && (
            <>
              <header>
                <div className="study-row">
                  <h1 className="grow">{course.name}</h1>
                  <button disabled={busy} onClick={() => show("sources")}>
                    资料 · {course.sources.length}
                  </button>
                  <button disabled={busy} onClick={() => show("add")}>
                    <Plus size={15} />
                    添加资料
                  </button>
                </div>
                <p>
                  {days !== null &&
                    (days > 0
                      ? "距考试 " + days + " 天 · "
                      : days === 0
                        ? "今天考试 · "
                        : "考试已结束 · ")}
                  {chapters.length} {types.size ? "个分组" : "章"}　{cards.length}{" "}
                  {cards.length > 0 && cards.every((c) => c.exercise) ? "道题" : "条摘录"}　{mastered}{" "}
                  已掌握　{weak} 条薄弱点
                </p>
                <progress max={Math.max(1, cards.length)} value={mastered} />
                <div className="study-row">
                  {course.session && course.session.pos < course.session.ids.length && (
                    <button className="main" disabled={busy} onClick={() => show("review")}>
                      继续上次复习
                    </button>
                  )}
                  <button
                    className={course.session ? "" : "main"}
                    onClick={() => start(false)}
                    disabled={busy || !visible.length}
                  >
                    <BookOpen size={15} />
                    开始背诵
                  </button>
                  <button disabled={busy || !visible.length} onClick={() => start(true)}>
                    <Clock3 size={15} />
                    30 分钟速复习
                  </button>
                  {weak > 0 && (
                    <button disabled={busy} onClick={() => void run(() => generate("weak"))}>
                      薄弱点清单
                    </button>
                  )}
                  <KnowledgeButtons
                    name={course.name}
                    course={course.id}
                    paths={[]}
                    disabled={busy || !cards.length}
                  />
                </div>
              </header>
              {types.size > 0 && (
                <div className="study-row exercise-types" aria-label="按题型复习">
                  <button
                    aria-pressed={!type}
                    onClick={() => {
                      selectType("");
                      choose("");
                      more(40);
                    }}
                  >
                    全部题型
                  </button>
                  {Array.from(types).map(([k, n]) => (
                    <button
                      aria-pressed={type === k}
                      key={k}
                      onClick={() => {
                        selectType(k);
                        choose("");
                        more(40);
                      }}
                    >
                      {k} · {n}
                    </button>
                  ))}
                </div>
              )}
              {notes.length > 0 && (
                <details className="exam-notes">
                  <summary>资料说明与备注</summary>
                  {notes.map(({ name, part }, i) => (
                    <p key={i}>
                      <small>
                        {name} · {part.at}
                      </small>
                      <br />
                      {part.text}
                    </p>
                  ))}
                </details>
              )}
              {incomplete > 0 && (
                <button disabled={busy} className="alert" onClick={() => show("sources")}>
                  {incomplete} 份资料未完整读取，查看原因和重试 <ChevronRight size={14} />
                </button>
              )}
              <div className="study-row">
                <div className="study-search grow">
                  <Search size={15} />
                  <input
                    value={query}
                    onChange={(e) => {
                      search(e.target.value);
                      more(40);
                    }}
                    placeholder="搜知识点、章节、文件名或原文"
                  />
                </div>
                <select
                  aria-label="章节"
                  value={chapter}
                  onChange={(e) => {
                    choose(e.target.value);
                    more(40);
                  }}
                >
                  <option value="">全部章节</option>
                  {chapters
                    .filter((c) => !type || cards.some((x) => x.exercise === type && x.chapter === c))
                    .map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                </select>
                <select
                  aria-label="复习筛选"
                  value={filter}
                  onChange={(e) => {
                    select(Number(e.target.value));
                    more(40);
                  }}
                >
                  {options.map((t, i) => (
                    <option key={t} value={i}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="study-row">
                <small className="grow">{visible.length} 条 · 按复习优先级</small>
                {course.pages.overview && (
                  <button
                    className="quiet"
                    onClick={() => openItem("note", course.pages.overview.path, "复习总览")}
                  >
                    打开复习页
                  </button>
                )}
                <button
                  className="quiet"
                  disabled={busy || !cards.length}
                  onClick={() => void run(() => generate("all"))}
                >
                  <RefreshCw size={13} />
                  更新 Markdown
                </button>
              </div>

              {merging && (
                <p>
                  选择要和「{merging.question}」合并显示的条目。保留所有出处。{" "}
                  <button onClick={() => merge(undefined)}>取消</button>
                </p>
              )}
              {!visible.length && (
                <p>{cards.length ? "没有匹配的摘录。" : "还没有可读的摘录。请在「资料」中检查文件。"}</p>
              )}
              {visible.slice(0, limit).map((c) => (
                <article key={c.id}>
                  <div className="study-row">
                    <small>{c.chapter}</small>
                    {c.required && <em>老师明确要求</em>}
                    {c.conflict && <em>范围待确认</em>}
                    {c.excluded && <small>暂不复习</small>}
                    {c.papers > 0 && <em>{c.papers} 份历年题</em>}
                    {c.refs.some((r) => r.emphasis) && <small>原文强调</small>}
                    <span className="grow" />
                    <small>{grades[c.mark.grade || 0]}</small>
                    <button
                      className="quiet"
                      disabled={busy}
                      aria-label="置顶"
                      aria-pressed={!!c.mark.pin}
                      onClick={() => mark(c, { pin: !c.mark.pin })}
                    >
                      <Star size={15} fill={c.mark.pin ? "currentColor" : "none"} />
                    </button>
                  </div>
                  <details open={query.trim() ? true : undefined}>
                    <summary>
                      {c.question}
                      <small>　{c.refs.length} 处来源</small>
                    </summary>
                    {c.answer && <p className="answer">{c.answer}</p>}
                    {c.refs.length > 1 &&
                      new Set(c.refs.map((r) => r.text)).size > 1 &&
                      c.refs.map((r) => <p key={r.source.id + "-" + r.index}>{r.text}</p>)}
                    {references(c)}
                    <div className="study-row">
                      <button
                        disabled={busy}
                        className="quiet"
                        onClick={async () => {
                          const chapter = (
                            await promptDialog({
                              title: "调整所属章节",
                              label: "章节名称",
                              defaultValue: c.chapter,
                              confirmText: "移动章节",
                            })
                          )?.trim();
                          if (chapter) {
                            mark(c, { chapter });
                            choose("");
                          }
                        }}
                      >
                        调整章节
                      </button>
                      <button
                        disabled={busy}
                        className="quiet"
                        onClick={() => mark(c, { excluded: !c.excluded })}
                      >
                        {c.excluded ? "加入复习" : "暂不复习"}
                      </button>
                      {c.variants.length > 1 ? (
                        <button className="quiet" onClick={() => group(c)}>
                          拆分
                        </button>
                      ) : (
                        <button className="quiet" onClick={() => merge(c)}>
                          合并显示
                        </button>
                      )}
                    </div>
                  </details>
                  {merging && merging.id !== c.id && (
                    <button disabled={busy} onClick={() => group(merging, c)}>
                      与此条合并
                    </button>
                  )}
                </article>
              ))}
              {visible.length > limit && <button onClick={() => more(limit + 40)}>更多摘录</button>}
            </>
          )
        )}
      </main>
      {ref && (
        <aside>
          <div className="study-row">
            <strong className="grow">原文上下文</strong>
            <button aria-label="关闭原文" onClick={() => preview(undefined)}>
              <X size={15} />
            </button>
          </div>
          <h3>{ref.source.name}</h3>
          {original(ref.source)}
          {(extracts[ref.source.key!] || [])
            .slice(Math.max(0, ref.index - 2), ref.end + 3)
            .map((p, i) => {
              const idx = Math.max(0, ref.index - 2) + i;
              return (
                <div key={idx} className={idx >= ref.index && idx <= ref.end ? "hit" : ""}>
                  <small>
                    {p.at}　{p.emphasis}
                  </small>
                  <p>{p.text}</p>
                </div>
              );
            })}
        </aside>
      )}
    </div>
  );
}
