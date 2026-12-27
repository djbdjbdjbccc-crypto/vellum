import test from "node:test";
import assert from "node:assert/strict";
import { fromNotes, fromCards, createSet, search, markdown } from "../src/components/knowledge/model.ts";
import { arrange, bounds } from "../src/components/knowledge/layout.ts";
const note = {
  path: "网络.md",
  title: "网络",
  body: "# 网络\n## 传输层\n- TCP：可靠传输 #考试\n  - 握手\n- UDP：无连接\n~~~md\n## 伪标题\n~~~\n## 应用层\n[[协议]]",
};
const space = { ...createSet("网络", [note.path]), layout: "logic", schema: 1, edits: {}, revision: 0 };
test("hierarchy, fenced blocks, line references and stable anchors", () => {
  const g = fromNotes("网络", [note]);
  const [tcp] = search(g, space, "可靠 TCP");
  assert.equal(tcp.origins[0].line, 3);
  assert.equal(g.nodes.get(tcp.children[0]).title, "握手");
  assert.equal(g.nodes.get(tcp.parent).title, "传输层");
  assert.equal(search(g, space, "伪标题").length, 0);
  const revised = fromNotes("网络", [{ ...note, body: note.body.replace("可靠传输", "新答案") }]);
  assert.equal(revised.nodes.get(tcp.id).answer, "新答案 #考试");
  assert.equal(g.root.children.length, 2);
});
test("cross-note evidence and consistent source set identity", () => {
  const other = { path: "协议.md", title: "协议", body: "## 传输层\n- 分组 #考试" };
  const g = fromNotes("课", [note, other]);
  assert.ok(g.relations.some((r) => r.reason === "共同标签 · #考试"));
  assert.ok(g.relations.some((r) => r.reason === "双链 · 协议"));
  assert.ok(g.relations.some((r) => r.reason === "同名主题 · 传输层"));
  assert.equal(createSet("a", ["a.md", "b.md"]).id, createSet("b", ["b.md", "a.md"]).id);
  assert.match(markdown(g, space), /网络.md · 正文第 3 行/);
});
test("layouts, drag offsets and collapsed subtrees", () => {
  const g = fromNotes("网络", [note]);
  const [tcp] = search(g, space, "TCP");
  const moved = {
    ...space,
    edits: {
      [tcp.id]: { positions: { logic: { x: 10, y: 20 } }, fold: true, alias: "别名", memo: "自测" },
    },
  };
  for (const mode of ["logic", "tree", "radial", "network"]) {
    const get = (s) => arrange(g, s, mode, g.root.id, new Set());
    const positions = get(moved);
    assert.equal(positions.has(tcp.children[0]), false);
    assert.equal(positions.get(tcp.id).x - get(space).get(tcp.id).x, mode === "logic" ? 10 : 0);
    assert.ok(Number.isFinite(bounds([...positions.values()]).width));
  }
  assert.match(markdown(g, moved), /别名/);
  assert.equal(search(g, moved, "自测")[0].id, tcp.id);
});
test("large branches fold automatically and can be revealed for search", () => {
  const g = fromNotes("网络", [{ ...note, body: "## 概念\n" + "词条\n".repeat(500) }]);
  assert.equal(arrange(g, space, "logic", "root", new Set()).size, 2);
  assert.equal(arrange(g, space, "logic", "root", new Set(g.root.children)).size, 502);
});
test("course index preserves every source and each location", () => {
  const refs = ["老师.docx", "课件.pptx"].map((name, index) => ({
    source: { name },
    at: String(index + 1),
    text: "来源",
  }));
  const g = fromCards("课程", [{ id: "a", chapter: "第一章", question: "信道", answer: "定义", refs }]);
  assert.equal(g.nodes.get("c-a").origins.length, 2);
  assert.match(markdown(g, space), /课件.pptx · 2/);
});
