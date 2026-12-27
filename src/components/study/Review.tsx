import { Disclosure } from "../motion/Disclosure";
import { SlidingNumber } from "../motion/SlidingNumber";
import { useEffect, useState, useRef, type ReactNode } from "react";
import { Pause, Play, Undo2 } from "lucide-react";
import { type Card, type Course, grades, type Grade } from "./model";

export function Review({
  course,
  cards,
  save,
  exit,
  sources,
  weak,
  busy,
}: {
  course: Course;
  cards: Card[];
  save: (next: Course) => Promise<boolean>;
  exit: () => void;
  sources: (c: Card) => ReactNode;
  weak: () => void;
  busy: boolean;
}) {
  const session = course.session!;
  const [shown, reveal] = useState(false),
    [paused, pause] = useState(false);
  const [seconds, setSeconds] = useState(session.seconds);
  const [undo, setUndo] = useState<Course>();
  const [done, finish] = useState(false);
  const saving = useRef(false);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const item = byId.get(session.ids[session.pos]);
  const weakIds = (ids: string[], c: Course) =>
    ids.filter((id) => [1, 2].includes(c.marks[id]?.grade || 0) && byId.has(id));
  const expired = session.sprint && seconds === 0;
  const timed = session.sprint && !paused && !done && !expired;
  useEffect(() => {
    if (!timed) return;
    const deadline = Date.now() + seconds * 1000;
    const timer = setInterval(
      () => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))),
      500,
    );
    return () => clearInterval(timer);
  }, [timed, session.repeat]);
  useEffect(() => {
    if (timed && seconds % 15 === 0 && seconds !== session.seconds && !busy)
      void save({ ...course, session: { ...session, seconds } });
  }, [seconds]);
  async function advance(grade?: Grade) {
    if (saving.current || busy || done || paused) return;
    saving.current = true;
    try {
      const marks = { ...course.marks };
      if (item && grade) marks[item.id] = { ...marks[item.id], grade };
      const pos = session.pos + 1;
      const next = { ...session, seconds, pos, reviewed: session.reviewed + (grade ? 1 : 0) };
      const atEnd = pos >= session.ids.length;
      const repeat =
        atEnd && session.sprint && !session.repeat ? weakIds(session.ids, { ...course, marks }) : [];
      if (repeat.length) Object.assign(next, { ids: repeat, pos: 0, seconds: 600, repeat: true });
      if (await save({ ...course, marks, session: next })) {
        setUndo({ ...course, session: { ...session, seconds } });
        reveal(false);
        setSeconds(next.seconds);
        if (atEnd && !repeat.length) finish(true);
      }
    } finally {
      saving.current = false;
    }
  }
  async function leave(clear = false) {
    if (await save({ ...course, session: clear ? undefined : { ...session, seconds } })) exit();
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        e.repeat ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        done ||
        paused ||
        busy ||
        !item ||
        expired
      )
        return;
      if ((e.target as Element)?.matches("input,select,textarea,[contenteditable=true]")) return;
      if (e.code === "Space") {
        e.preventDefault();
        reveal(true);
      }
      if (shown && /^[123]$/.test(e.key)) {
        e.preventDefault();
        void advance(Number(e.key) as Grade);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const finished = done || session.pos >= session.ids.length;
  return (
    <section className="study-review">
      <div className="study-row">
        <strong>
          {session.sprint ? (session.repeat ? "回看薄弱点" : "限时回忆") : "自由背诵"} ·{" "}
          <SlidingNumber value={Math.min(session.ids.length, session.pos + 1)} /> / {session.ids.length}
        </strong>
        <span className="grow" />
        {session.sprint && !finished && (
          <strong>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </strong>
        )}
        {!finished && (
          <button
            onClick={() => {
              pause(!paused);
              void save({ ...course, session: { ...session, seconds } });
            }}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? "继续" : "暂停"}
          </button>
        )}
        <button onClick={() => void leave(finished)}>{finished ? "回到总览" : "保存并退出"}</button>
      </div>
      <progress max={session.ids.length} value={session.pos} />
      {finished ? (
        <div className="recall">
          <h2>本轮完成 · 自评 {session.reviewed} 次</h2>
          <p>这门课还有 {cards.filter((c) => [1, 2].includes(c.mark.grade || 0)).length} 条薄弱点。</p>
          <button onClick={weak}>生成薄弱点清单</button>
        </div>
      ) : paused ? (
        <h2>已暂停</h2>
      ) : expired ? (
        <div className="recall">
          <h2>时间到了</h2>
          {!session.repeat && (
            <button
              className="main"
              onClick={async () => {
                const ids = weakIds(session.ids, course);
                if (!ids.length) {
                  finish(true);
                  return;
                }
                if (
                  await save({
                    ...course,
                    session: { ...session, ids, pos: 0, repeat: true, seconds: 600 },
                  })
                ) {
                  setSeconds(600);
                  reveal(false);
                }
              }}
            >
              回看薄弱点 · 10 分钟
            </button>
          )}
          <button onClick={() => setSeconds(300)}>再来 5 分钟</button>
          <button onClick={() => finish(true)}>结束本轮</button>
        </div>
      ) : item ? (
        <div className="recall">
          <small>
            {item.chapter} · {item.answer ? "回忆答案" : "阅读摘录"}
          </small>
          <h2 className={item.exercise ? "exam-question" : undefined}>{item.question}</h2>
          <Disclosure key={session.pos} open={shown}>
            {shown && (
              <>
                <div className="answer">{item.answer || "原文未单列答案，请对照下方出处。"}</div>
                {sources(item)}
                <div className="study-row rates">
                  {([1, 2, 3] as Grade[]).map((g) => (
                    <button key={g} disabled={busy} onClick={() => void advance(g)}>
                      {g}　{grades[g]}
                    </button>
                  ))}
                </div>
              </>
            )}
          </Disclosure>
          {!shown && (
            <button className="main" onClick={() => reveal(true)}>
              {item.answer ? "显示答案" : "查看原文"}　Space
            </button>
          )}
          <button className="quiet" onClick={() => void advance()}>
            跳过
          </button>
        </div>
      ) : (
        <button onClick={() => void advance()}>条目已移除，继续</button>
      )}
      <div className="study-row">
        {undo && (
          <button
            disabled={busy}
            className="quiet"
            onClick={async () => {
              if (await save({ ...course, marks: undo.marks, session: undo.session })) {
                finish(false);
                reveal(true);
                setSeconds(undo.session!.seconds);
                setUndo(undefined);
              }
            }}
          >
            <Undo2 size={14} />
            撤销上一步
          </button>
        )}
        {!finished && (
          <button className="quiet" onClick={() => finish(true)}>
            提前结束
          </button>
        )}
      </div>
    </section>
  );
}
