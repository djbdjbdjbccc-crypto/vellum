import { labelId, plain, type Card, type Evidence } from "../study/model.ts";

export type View = "map" | "library" | "network";
export type Layout = "logic" | "tree" | "radial";
export interface SourceSet {
  id: string;
  name: string;
  paths: string[];
  course?: string;
  updated?: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Edit {
  alias?: string;
  memo?: string;
  fold?: boolean;
  positions?: Partial<Record<Layout | "network", Point>>;
}
export interface Space extends SourceSet {
  schema: 1;
  revision: number;
  edits: Record<string, Edit>;
  layout: Layout;
}
export interface Note {
  path: string;
  title: string;
  body: string;
}
export interface Origin {
  name: string;
  at: string;
  text: string;
  path?: string;
  line?: number;
  evidence?: Evidence;
}
export interface Topic {
  exercise?: string;
  id: string;
  parent?: string;
  children: string[];
  title: string;
  answer: string;
  kind: "root" | "note" | "chapter" | "concept";
  origins: Origin[];
  depth: number;
}
export interface Edge {
  from: string;
  to: string;
  reason: string;
}
export interface Knowledge {
  nodes: Map<string, Topic>;
  relations: Edge[];
  root: Topic;
}
export function createSet(name: string, paths: string[], course?: string): SourceSet {
  const unique = [...new Set(paths)];
  return {
    id: course ? "course-" + course : "notes-" + labelId(JSON.stringify([...unique].sort())),
    name,
    paths: unique,
    course,
  };
}
function normalize(s: string) {
  return s.toLowerCase().trim().replace(/\s+/g, " ");
}
const clean = (s: string) =>
  s
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name, alias) => alias || name)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|~~|==|__|`/g, "")
    .replace(/\s+\^[\w-]+$/, "")
    .trim();

function makeRoot(title: string): Knowledge {
  const root: Topic = {
    id: "root",
    title,
    kind: "root",
    children: [],
    answer: "",
    origins: [],
    depth: 0,
  };
  return { root, nodes: new Map([["root", root]]), relations: [] };
}
function push(
  g: Knowledge,
  parent: Topic,
  id: string,
  kind: Topic["kind"],
  title: string,
  answer: string,
  origins: Origin[],
) {
  const t: Topic = {
    id,
    kind,
    title,
    answer,
    origins,
    children: [],
    depth: parent.depth + 1,
    parent: parent.id,
  };
  parent.children.push(id);
  g.nodes.set(id, t);
  return t;
}
function relations(g: Knowledge) {
  const buckets = new Map<string, Topic[]>(),
    targets = new Map<string, Topic[]>(),
    seen = new Set<string>();
  function insert(map: Map<string, Topic[]>, key: string, t: Topic) {
    if (!key) return;
    const list = map.get(key) || [];
    if (list.at(-1) !== t) list.push(t);
    map.set(key, list);
  }
  function edge(a: Topic, b: Topic, reason: string) {
    if (a === b || a.parent === b.id || b.parent === a.id) return;
    const k = [a.id, b.id].sort().join("/");
    if (seen.has(k)) return;
    seen.add(k);
    g.relations.push({ from: a.id, to: b.id, reason });
  }
  for (const t of g.nodes.values()) {
    if (t.kind === "root") continue;
    const key = normalize(t.title);
    insert(targets, key, t);
    if (t.kind === "note") {
      insert(targets, normalize(t.origins[0].path!.replace(/\.md$/i, "")), t);
      insert(targets, normalize(t.origins[0].path!.split("/").pop()!.replace(/\.md$/i, "")), t);
    } else if (key.length >= 2 && key.length <= 90) insert(buckets, "同名主题 · " + key, t);
    for (const origin of t.origins) {
      for (const m of origin.text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu))
        insert(buckets, "共同标签 · #" + m[1], t);
      for (const m of origin.text.matchAll(/\[\[([^\]#|]+)(?:[#|][^\]]*)?\]\]/g))
        insert(buckets, "共同引用 · " + m[1], t);
    }
  }
  for (const t of g.nodes.values())
    for (const origin of t.origins) {
      for (const m of origin.text.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
        const matches = targets.get(normalize(m[1].replace(/\.md$/i, ""))) || [];
        const notes = matches.filter((x) => x.kind === "note");
        if (notes.length === 1) edge(t, notes[0], "双链 · " + m[1]);
        else if (matches.length === 1) edge(t, matches[0], "双链 · " + m[1]);
      }
    }
  // Connect each group through a representative. A common tag must not create a quadratic clique.
  for (const [reason, items] of buckets)
    for (let i = 1; i < items.length; i++) edge(items[0], items[i], reason);
  return g;
}
export function fromNotes(name: string, notes: Note[]): Knowledge {
  const g = makeRoot(name);
  for (const note of notes) {
    const doc =
      notes.length === 1 && name === note.title
        ? g.root
        : push(g, g.root, "d-" + labelId(note.path), "note", note.title, "", [
            { name: note.title, path: note.path, text: "", at: "整篇笔记" },
          ]);
    const stack: { level: number; t: Topic }[] = [{ level: 0, t: doc }],
      list: { indent: number; t: Topic }[] = [];
    const counts = new Map<string, number>();
    let fence = "",
      math = false,
      comment = false;
    const lines = note.body.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i],
        s = raw.trim();
      if (fence) {
        if (s.startsWith(fence) && !s.slice(fence.length).trim()) fence = "";
        continue;
      }
      if (comment) {
        if (s.includes("-->")) comment = false;
        continue;
      }
      if (!s) continue;
      if (s.startsWith("<!--")) {
        comment = !s.includes("-->");
        continue;
      }
      const code = s.match(/^([\x60]{3,}|~{3,})/);
      if (code) {
        fence = code[1];
        continue;
      }
      if (s === "$$") {
        math = !math;
        continue;
      }
      if (math || /^<\/?details\b|^[-*_]{3,}$|^\|?[\s:|-]+\|$/.test(s)) continue;
      const h = s.match(/^(#{1,6})\s+(.+)/);
      const bullet = raw.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)/);
      let text = clean(h?.[2] || bullet?.[2] || s.replace(/^>\s*/, "").replace(/<\/?summary>/gi, ""));
      if (!text) continue;
      let parent = stack.at(-1)!.t;
      let indent = 0;
      if (h) {
        list.length = 0;
        while (stack.at(-1)!.level >= h[1].length) stack.pop();
        parent = stack.at(-1)!.t;
        if (parent === doc && h[1].length === 1 && text === doc.title && !doc.children.length) continue;
      } else if (bullet) {
        indent = bullet[1].replace(/\t/g, "    ").length;
        while (list.length && (list.at(-1)!.indent >= indent || list.length >= 24)) list.pop();
        parent = list.at(-1)?.t || parent;
      } else list.length = 0;
      const pair = !h && text.match(/^([^：:。！？?]{1,48})[：:]\s*(.+)$/);
      const title = pair ? pair[1].trim() : text;
      const anchor = s.match(/\s+\^([\w-]+)$/);
      const base = anchor
        ? doc.id + "#" + anchor[1]
        : parent.id + "|" + (h ? "h" : "p") + normalize(title);
      const nth = counts.get(base) || 0;
      counts.set(base, nth + 1);
      const topic = push(
        g,
        parent,
        "n-" + labelId(base + "|" + nth),
        h ? "chapter" : "concept",
        title,
        pair ? pair[2] : "",
        [{ name: note.title, path: note.path, line: i + 1, at: "正文第 " + (i + 1) + " 行", text: raw }],
      );
      if (h) stack.push({ level: h[1].length, t: topic });
      else if (bullet) list.push({ indent, t: topic });
    }
  }
  return relations(g);
}
export function fromCards(name: string, cards: Card[]): Knowledge {
  const g = makeRoot(name),
    chapters = new Map<string, Topic>();
  // Revising a grade changes the study queue, never the order of a source paper.
  const ordered = [...cards].sort(
    (a, b) =>
      Number(!!b.exercise) - Number(!!a.exercise) ||
      (a.exercise && b.exercise
        ? a.refs[0].source.name.localeCompare(b.refs[0].source.name) || a.refs[0].index - b.refs[0].index
        : 0),
  );
  for (const c of ordered) {
    let chapter = chapters.get(c.chapter);
    if (!chapter) {
      let parent = g.root;
      if (c.exercise && c.chapter.startsWith(c.exercise + " / ")) {
        const id = "ch-" + labelId(c.exercise);
        parent = g.nodes.get(id) || push(g, g.root, id, "chapter", c.exercise, "", []);
      }
      const label = parent === g.root ? c.chapter : c.chapter.slice(parent.title.length + 3);
      const id = "ch-" + labelId(c.chapter);
      chapter = g.nodes.get(id) || push(g, parent, id, "chapter", label, "", []);
      chapters.set(c.chapter, chapter);
    }
    const node = push(
      g,
      chapter,
      "c-" + c.id,
      "concept",
      c.question,
      c.answer,
      c.refs.map((e) => ({
        name: e.source.name,
        at: e.at,
        text: e.text,
        evidence: e,
      })),
    );
    node.exercise = c.exercise;
  }
  return relations(g);
}
export function display(t: Topic, s: Space) {
  return s.edits[t.id]?.alias || t.title;
}
export function search(g: Knowledge, s: Space, query: string) {
  const q = normalize(query);
  const words = q.split(/[\s，。！？、？?]+/).filter(Boolean);
  const results: { topic: Topic; score: number }[] = [];
  for (const t of g.nodes.values()) {
    if (t === g.root) continue;
    const title = normalize(t.title + " " + display(t, s));
    const content = normalize(
      [title, t.answer, s.edits[t.id]?.memo, ...t.origins.map((o) => o.name + " " + o.text)].join(" "),
    );
    if (!words.every((w) => content.includes(w))) continue;
    results.push({ topic: t, score: q && title.includes(q) ? 3 : t.kind === "concept" ? 2 : 1 });
  }
  return results.sort((a, b) => b.score - a.score).map((r) => r.topic);
}
export function markdown(g: Knowledge, s: Space) {
  const rows = ["# " + plain(display(g.root, s)), ""];
  const hasExercises = Array.from(g.nodes.values()).some((t) => t.exercise);
  function write(t: Topic) {
    const indent = "  ".repeat(Math.max(t.depth - 1, 0));
    if (t.exercise) {
      const [first, ...rest] = display(t, s).split("\n");
      rows.push("", "#### " + plain(first), "", ...rest.map((line) => plain(line) + "  "), "");
      if (t.answer)
        rows.push(
          "<details>",
          "<summary>查看原文答案</summary>",
          "",
          ...t.answer.split("\n").map((line) => plain(line) + "  "),
          "",
          "</details>",
          "",
        );
      else rows.push("原文没有单列答案。", "");
    } else if (hasExercises && t.kind === "chapter") {
      rows.push("", "#".repeat(Math.min(3, t.depth + 1)) + " " + plain(display(t, s)), "");
    } else if (t !== g.root)
      rows.push(indent + "- " + plain(display(t, s)) + (t.answer ? "　" + plain(t.answer) : ""));
    const prefix = hasExercises ? "" : indent + "  ";
    const memo = s.edits[t.id]?.memo;
    if (memo) rows.push(prefix + "- 批注　" + plain(memo));
    for (const o of t.origins)
      rows.push(prefix + "- 出处　" + plain(o.path || o.name) + " · " + plain(o.at));
    for (const id of t.children) write(g.nodes.get(id)!);
  }
  write(g.root);
  if (g.relations.length) rows.push("", "## 关联依据", "");
  for (const edge of g.relations)
    rows.push(
      "- " +
        plain(display(g.nodes.get(edge.from)!, s)) +
        " ↔ " +
        plain(display(g.nodes.get(edge.to)!, s)) +
        "　" +
        plain(edge.reason),
    );
  return rows.join("\n") + "\n";
}
