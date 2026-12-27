import { exercises } from "./exam.ts";
export const roles = {
  material: "普通资料",
  teacher: "老师划定范围",
  paper: "历年题",
  note: "我的笔记",
};
export type Role = keyof typeof roles;
export type Grade = 0 | 1 | 2 | 3;
export const grades = ["未复习", "不会", "模糊", "已掌握"];
export interface Part {
  text: string;
  heading: boolean;
  emphasis: string;
  at: string;
}
export interface Source {
  id: string;
  name: string;
  role: Role;
  key?: string;
  note?: string;
  archived?: boolean;
  count?: number;
  warnings?: string[];
  error?: string;
  size: number;
}
export interface Mark {
  grade?: Grade;
  pin?: boolean;
  chapter?: string;
  group?: string;
  excluded?: boolean;
}
export interface Page {
  path: string;
  hash: string;
}
export interface Course {
  schema: 1;
  revision: number;
  id: string;
  name: string;
  exam: string;
  sources: Source[];
  marks: Record<string, Mark>;
  pages: Record<string, Page>;
  updated: number;
  session?: {
    ids: string[];
    pos: number;
    sprint: boolean;
    seconds: number;
    repeat: boolean;
    reviewed: number;
  };
}
export interface Evidence {
  source: Source;
  index: number;
  end: number;
  at: string;
  emphasis: string;
  text: string;
}
export interface Card {
  exercise?: string;
  id: string;
  chapter: string;
  question: string;
  answer: string;
  refs: Evidence[];
  mark: Mark;
  required: boolean;
  excluded: boolean;
  conflict: boolean;
  papers: number;
  variants: string[];
  priority: number;
}
export function uid() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
export function createCourse(name: string, exam: string): Course {
  return {
    schema: 1,
    revision: 0,
    id: uid(),
    name,
    exam,
    sources: [],
    marks: {},
    pages: {},
    updated: Date.now(),
  };
}
// Stable across reimports and manual chapter moves. Grouping uses full strings, never just a hash.
export function labelId(s: string) {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ s.charCodeAt(i);
  }
  return (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
}
const clean = (s: string) =>
  s
    .trim()
    .replace(/^#+\s+|^[-*•]\s+/, "")
    .replace(/\*\*|==/g, "")
    .trim();
const norm = (s: string) => s.trim().replace(/\s+/g, " ");
const scope =
  /^(?:【|\[)?(?:本次|期末|考试|老师要求)?(必背|必考|重点掌握|必须掌握|要求背诵|不是必考|并非必考|不考|了解|熟悉|重点)(?:】|\]|[：:，,\s])+\s*/;
const question = /^(?:问|问题|Q)\s*[:：]\s*/i;
const answer = /^(?:答|答案|参考答案|A)\s*[:：]\s*/i;
function parseLine(line: string, next?: string) {
  const s = line.replace(scope, "").replace(question, "");
  const pair = s.match(/^(.{1,100}?[?？])\s*(.+)$/);
  if (pair) return { q: pair[1], a: pair[2].replace(answer, ""), pair: false };
  if (next && answer.test(next) && (question.test(line) || /[?？]$/.test(s))) {
    return { q: s, a: next.replace(answer, ""), pair: true };
  }
  const def = s.match(/^([^:：。！？?]{1,65})[:：]\s*(.+)$/);
  if (def && !/^(https?|答|答案|参考答案|A)$/i.test(def[1]))
    return { q: def[1], a: def[2], pair: false };
  return { q: s || line, a: "", pair: false };
}
function scopeOf(t: string) {
  if (/^(?:【|\[)?(?:本次)?不考(?:】|\]|[：:，,\s])/.test(t)) return "out";
  if (
    /不一定|未必|不是|并非|不必|无需|可能|不确定|除外|未要求|不作要求|不作为|不列入|不需要|不用|不属于|不算|非必|仅供|不要求|不在|取消|不保证/.test(
      t,
    )
  )
    return "unknown";
  if (/不考|不纳入|不涉及|不做考查/.test(t)) return "out";
  if (
    !/[？?]|或许|据说|不见得|未确认|非重点|非本次|上次|往年/.test(t.split(/[：:]/)[0]) &&
    /^(?:【|\[)?(?:本次|期末|考试|老师要求)?(?:必背|必考|必须掌握|重点掌握|要求背诵)(?:】|\]|[：:，,\s]|$)/.test(
      clean(t),
    )
  )
    return "in";
  return "unknown";
}
export function organize(course: Course, extracts: Record<string, Part[]>): Card[] {
  const groups = new Map<string, Card>();
  for (const source of course.sources) {
    if (!source.key || source.archived) continue;
    const parts = extracts[source.key] || [];
    const sheet = exercises(parts);
    const folders = source.name.split("/");
    let chapter = folders.length > 2 ? folders.at(-2)! : "待归类";
    for (let i = 0; i < parts.length; i++) {
      if (sheet.skip.has(i)) continue;
      const exercise = sheet.items.get(i);
      const p = parts[i],
        text = clean(p.text);
      if (!text) continue;
      if (p.heading) {
        chapter = text;
        if (parts[i + 1] && !parts[i + 1].heading) continue;
      }
      const next = parts[i + 1];
      const adjacent =
        !next ||
        !/页|张|行 .*列/.test(p.at) ||
        (p.at.split(" · ")[0] === next.at.split(" · ")[0] && !p.at.startsWith("表 "));
      const parsed =
        exercise || parseLine(text, next && adjacent && !next.heading ? clean(next.text) : undefined);
      if (exercise) chapter = exercise.chapter;
      const end = "end" in parsed ? parsed.end : parsed.pair ? i + 1 : i;
      const raw =
        end === i
          ? p.text
          : parts
              .slice(i, end + 1)
              .map((p) => p.text)
              .join("\n");
      const key = JSON.stringify([norm(chapter), norm(parsed.q), norm(parsed.a)]);
      const id = labelId(key);
      const mark = course.marks[id] || {};
      const group = mark.group ? "manual:" + mark.group : key;
      let card = groups.get(group);
      if (!card) {
        const cardId = mark.group || id;
        const active = course.marks[cardId] || mark;
        card = {
          id: cardId,
          chapter: active.chapter || chapter,
          question: parsed.q,
          exercise: exercise?.type,
          answer: parsed.a,
          refs: [],
          variants: [],
          mark: active,
          required: false,
          excluded: false,
          conflict: false,
          papers: 0,
          priority: 0,
        };
        groups.set(group, card);
      }
      card.refs.push({
        source,
        index: i,
        end,
        at: end > i ? p.at + " – " + parts[end].at : p.at,
        text: raw,
        emphasis: p.emphasis,
      });
      if (!card.variants.includes(id)) card.variants.push(id);
      i = end;
    }
  }
  // A bare prompt may refer to one unambiguous definition in this chapter.
  // Never infer which answer to use when versions disagree or a student has edited a card.
  const topic = (c: Card) => JSON.stringify([c.chapter, c.question]);
  const definitions = new Map<string, Card | null>();
  for (const c of groups.values()) {
    if (c.answer) definitions.set(topic(c), definitions.has(topic(c)) ? null : c);
  }
  const studying = new Set(course.session?.ids);
  for (const [key, c] of groups) {
    const definition = definitions.get(topic(c));
    if (c.answer || !definition || course.marks[c.id] || c.variants.length > 1 || studying.has(c.id))
      continue;
    definition.refs.push(...c.refs);
    groups.delete(key);
  }
  // A different answer under the same heading stays separate, but share conflicting scope flags.
  const topics = new Map<string, Set<string>>();
  for (const c of groups.values()) {
    const scopes = topics.get(topic(c)) || new Set<string>();
    for (const r of c.refs) if (r.source.role === "teacher") scopes.add(scopeOf(r.text));
    topics.set(topic(c), scopes);
  }
  for (const c of groups.values()) {
    const scopes = topics.get(topic(c))!;
    c.conflict = scopes.has("in") && scopes.has("out");
    c.required =
      !c.conflict &&
      scopes.has("in") &&
      c.refs.some((r) => r.source.role === "teacher" && scopeOf(r.text) === "in");
    c.excluded = c.mark.excluded ?? (c.conflict || scopes.has("out"));
    c.papers = new Set(c.refs.filter((r) => r.source.role === "paper").map((r) => r.source.key)).size;
    const grade = c.mark.grade || 0;
    c.priority =
      (c.mark.pin ? 1000 : 0) +
      (c.required ? 500 : 0) +
      [30, 100, 70, 0][grade] +
      Math.min(20, c.papers * 4) +
      (c.refs.some((r) => r.emphasis) ? 1 : 0) -
      (grade === 3 ? 800 : 0);
  }
  return [...groups.values()].sort((a, b) => b.priority - a.priority);
}
export function includesQuery(c: Card, q: string) {
  const text = q.trim().toLowerCase();
  return (
    !text ||
    c.chapter.toLowerCase().includes(text) ||
    c.refs.some((r) => r.text.toLowerCase().includes(text) || r.source.name.toLowerCase().includes(text))
  );
}
// Keep imported markup inert in generated pages, especially remote images and embeds.
export function plain(s: string) {
  return s.replace(/[\r\n\t]+/g, " ").replace(/[<>\[\]`*_\\~|]/g, "\\$&");
}
export function outline(title: string, cards: Card[]) {
  return (
    [
      "# " + plain(title),
      ...cards.map((c) => {
        const tags = [
          c.required ? "老师明确要求" : "",
          c.conflict ? "范围待确认" : "",
          c.excluded ? "暂不复习" : "",
          c.papers ? c.papers + " 份试卷" : "",
          grades[c.mark.grade || 0],
        ].filter(Boolean);
        const refs = c.refs.map((r) => {
          const relative = r.source.note || ".vellum/study/" + r.source.key;
          return (
            "- [" +
            plain(r.source.name) +
            " · " +
            plain(r.at) +
            "](../../" +
            relative.split("/").map(encodeURIComponent).join("/") +
            ")"
          );
        });
        return (
          "## " +
          c.question.split("\n").map(plain).join("\n\n") +
          "\n\n" +
          tags.join(" · ") +
          "\n\n" +
          (c.answer ? c.answer.split("\n").map(plain).join("  \n") + "\n\n" : "") +
          refs.join("\n")
        );
      }),
    ].join("\n\n") + "\n"
  );
}
