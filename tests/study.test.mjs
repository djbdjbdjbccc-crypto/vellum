import test from "node:test";
import { exercises } from "../src/components/study/exam.ts";

test("keep question sections separate and retain complete option and answer ranges", () => {
  const parts = [
    "一、选择题",
    "习题1 算法",
    "1. 哪一项？",
    "A. 树",
    "B. 图",
    "答案：B",
    "二、填空题",
    "习题1 算法",
    "1. ____",
    "答案：树",
    "三、备注",
    "答案以原卷为准",
  ].map((text, i) => ({ text, at: String(i), heading: [0, 1, 6, 7, 10].includes(i), emphasis: "" }));
  const sheet = exercises(parts);
  assert.equal(sheet.items.size, 2);
  assert.equal(sheet.items.get(2).q, "1. 哪一项？\nA. 树\nB. 图");
  assert.equal(sheet.items.get(2).a, "B");
  assert.equal(sheet.items.get(8).end, 9);
  assert.notEqual(sheet.items.get(2).chapter, sheet.items.get(8).chapter);
  assert.deepEqual(sheet.notes, [11]);
});
test("short questions with two question marks and multi-step solutions stay intact", () => {
  const parts = [
    "简答题",
    "什么是树？如何遍历？",
    "（1）定义",
    "（2）方法",
    "应用题",
    "1. 请计算",
    "1、子问",
    "2、子问",
    "解答：",
    "第一步",
    "第二步",
    "2. 没有答案",
  ].map((text, i) => ({ text, at: String(i), heading: i === 0 || i === 4, emphasis: "" }));
  const sheet = exercises(parts);
  assert.equal(sheet.items.size, 3);
  assert.equal(sheet.items.get(1).a, "（1）定义\n（2）方法");
  assert.equal(sheet.items.get(5).a, "第一步\n第二步");
  assert.equal(sheet.items.get(11).a, "");
});
import assert from "node:assert/strict";
import { organize, createCourse, includesQuery, outline } from "../src/components/study/model.ts";
function sample(lines) {
  const c = createCourse("操作系统", "");
  const parts = {};
  for (const [i, [text, role, emphasis = ""]] of lines.entries()) {
    const key = i + ".md";
    c.sources.push({ key, role, name: key, id: key, size: 1 });
    parts[key] = text
      .split("\n")
      .map((text, n) => ({ text, at: "line " + n, heading: text.startsWith("#"), emphasis }));
  }
  return { c, parts };
}
test("teacher scope, negation and independent paper count", () => {
  const { c, parts } = sample([
    ["必背：死锁", "teacher"],
    ["不考：死锁", "teacher"],
    ["必考：互斥", "material", "标红"],
    ["互斥\n互斥", "paper"],
    ["不是必考：银行家算法", "teacher"],
  ]);
  const cards = organize(c, parts);
  assert.equal(cards.length, 3);
  assert.equal(
    cards.some((x) => x.required),
    false,
  );
  assert.equal(cards.find((x) => x.question === "死锁").excluded, true);
  assert.equal(cards.find((x) => x.question === "互斥").papers, 1);
  c.sources[1].archived = true;
  assert.equal(organize(c, parts)[0].required, true);
});
test("merge exact across sources, separate differing answers, move without losing grade", () => {
  const { c, parts } = sample([
    ["# A\n问：题目？\n答：甲", "note"],
    ["# A\n题目？甲", "material"],
    ["# A\n题目？乙", "material"],
  ]);
  const cards = organize(c, parts);
  assert.equal(cards.length, 2);
  const first = cards[0];
  assert.equal(first.refs.length, 2);
  assert.equal(first.refs[0].end, 2);
  assert.ok(includesQuery(first, "甲"));
  c.marks[first.id] = { chapter: "新章", grade: 1 };
  assert.equal(organize(c, parts)[0].chapter, "新章");
  assert.match(outline("标题", cards), /line 1 – line 2/);
});
test("100 known headings and 100 source locations", () => {
  const { c, parts } = sample(
    Array.from({ length: 100 }, (_, i) => ["# Unit " + i + "\n题：" + i, "material"]),
  );
  const cards = organize(c, parts);
  assert.equal(cards.length, 100);
  for (const card of cards) {
    assert.equal(card.chapter, "Unit " + card.answer);
    assert.equal(parts[card.refs[0].source.key][card.refs[0].index].text, "题：" + card.answer);
  }
});
test("scope with no answer only joins an unambiguous definition", () => {
  const { c, parts } = sample([
    ["必背：进程", "teacher"],
    ["进程：运行中的程序", "material"],
    ["进程", "paper"],
  ]);
  const [card] = organize(c, parts);
  assert.equal(card.refs.length, 3);
  assert.equal(card.papers, 1);
  assert.equal(card.required, true);
  const extra = sample([
    ["进程：运行中的程序", "material"],
    ["进程：另一种说法", "material"],
    ["必背：进程", "teacher"],
  ]);
  assert.equal(organize(extra.c, extra.parts).length, 3);
});
