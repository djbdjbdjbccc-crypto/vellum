import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { markdownToEditorHtml as html, layoutProblem } from "../src/lib/markdownCodec.ts";
import { toggleTaskInBody } from "../src/lib/taskToggle.ts";
test("empty tasks make progress, including trailing whitespace", () => {
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      "import('./src/lib/markdownCodec.ts').then(m=>console.log(m.markdownToEditorHtml('- [ ] ')))",
    ],
    { timeout: 2000 },
  );
  assert.equal(child.status, 0);
  assert.match(child.stdout.toString(), /taskItem/);
  assert.equal(html("- [ ]\n  - [x] ok").match(/taskList/g).length, 2);
});
test("wiki aliases and escaped table pipes stay in one cell", () => {
  const text = html("| a | b |\n| --- | --- |\n| [[A\\|alias]] | a\\|b |");
  assert.equal(text.match(/<td>/g).length, 2);
  assert.match(text, /data-wikilink="A"/);
  assert.match(text, /a\|b/);
});
test("layout markers must be paired outside fences", () => {
  const md = "<!-- vellum:columns -->\n\na\n\n<!-- vellum:next -->\n\nb\n\n<!-- vellum:end -->";
  assert.equal(layoutProblem(md), false);
  assert.equal(layoutProblem(md.slice(0, -10)), true);
  assert.equal(layoutProblem("```\n<!-- vellum:columns -->\n```"), false);
  assert.equal(html(md).match(/data-column>/g).length, 2);
});

test("nested layouts preserve widths and protect markers in code fences", () => {
  const layout = (left, right, ratio = "") =>
    [
      "<!-- vellum:columns" + ratio + " -->",
      left,
      "<!-- vellum:next -->",
      right,
      "<!-- vellum:end -->",
    ].join("\n");
  const md = layout(layout("1", "2", " 35"), "3", " 60");
  assert.equal(layoutProblem(md), false);
  assert.equal(html(md).match(/data-column>/g).length, 4);
  assert.match(html(md), /data-ratio="35"/);
  assert.equal(layoutProblem(layout("a", "b", " 92")), true);
  assert.equal(layoutProblem(layout("a", "<!-- vellum:next -->")), true);
  assert.equal(layoutProblem(layout("a", "\x60\x60\x60\n<!-- vellum:end -->\n\x60\x60\x60")), false);
});
test("image sizing, code literals and URL text survive inline parsing", () => {
  const src = html(
    "![结构图|320](assets/pic%20%281%29.png) %%CODE_0%% [计划](assets/a==b==c.txt) \x60**text**\x60",
  );
  assert.match(src, /width="320"/);
  assert.match(src, /alt="结构图"/);
  assert.match(src, /href="assets\/a==b==c.txt"/);
  assert.match(src, /%%CODE_0%%/);
  assert.match(src, /<code>\*\*text\*\*<\/code>/);
});
test("ordered lists retain their start, table cells retain hard breaks", () => {
  assert.match(html("7. 起点\n8. 后续"), /<ol start="7">/);
  assert.match(html("| 计划 |\n| --- |\n| 甲<br>乙 |"), /甲<br>乙/);
});
test("nested toggles preserve each summary and following body", () => {
  const md =
    "<details>\n<summary>外层</summary>\n<details>\n<summary>内层</summary>\n内容\n</details>\n结束\n</details>\n\n下一段";
  const out = html(md);
  assert.equal(out.match(/<details>/g).length, 2);
  assert.match(out, /<\/details><p>结束<\/p><\/details><p>下一段<\/p>/);
});

test("task toggle preserves CRLF, ignores code fences, falls back uniquely and rejects ambiguity", () => {
  const crlfBody = [
    "# 待办核对",
    "",
    "```md",
    "- [ ] 确认发布清单",
    "```",
    "",
    "- [ ] 确认发布清单",
    "  * [x] 子项已完成",
  ].join("\r\n");

  // Exact 1-based line (line 7) toggles without touching fenced task on line 4
  const first = toggleTaskInBody(crlfBody, 7, "确认发布清单", false);
  assert.equal(first.ok, true);
  assert.equal(first.nextCompleted, true);
  assert.ok(first.nextBody.includes("\r\n"));
  assert.ok(first.nextBody.includes("```md\r\n- [ ] 确认发布清单\r\n```"));
  assert.ok(first.nextBody.includes("\r\n- [x] 确认发布清单\r\n"));

  // Shifted line number still finds single unambiguous match outside fences
  const shifted = toggleTaskInBody("新增段落\n\n" + first.nextBody.replaceAll("\r\n", "\n"), 7, "子项已完成", true);
  assert.equal(shifted.ok, true);
  assert.equal(shifted.nextCompleted, false);
  assert.match(shifted.nextBody, /\* \[ \] 子项已完成/);

  // Ambiguous duplicate tasks when line number no longer matches must refuse write
  const dup = "# 列表\n\n- [ ] 跟进评审\n- [ ] 跟进评审\n";
  const refused = toggleTaskInBody(dup, 99, "跟进评审", false);
  assert.equal(refused.ok, false);
});

test("long Markdown fences protect examples from layout parsing and task edits", () => {
  for (const marker of ["````", "~~~~"]) {
    const example = [
      marker + "md", marker.slice(1), "- [ ] 示例", marker + "js",
      "- [ ] 仍是示例", "<!-- vellum:next -->", marker.repeat(2) + " \t",
    ].join("\n");
    const body = example + "\n- [ ] 正式任务";
    assert.equal(layoutProblem(body), false);
    assert.equal(layoutProblem(example.replaceAll("\n", "\r\n") + "\r\n<!-- vellum:next -->"), true);
    assert.equal((html(body).match(/data-type="taskItem"/g) || []).length, 1);
    assert.equal(toggleTaskInBody(body, 3, "示例", false).ok, false);
    assert.equal(toggleTaskInBody(body, 5, "仍是示例", false).ok, false);
    const result = toggleTaskInBody(body, 8, "正式任务", false);
    assert.equal(result.nextBody, example + "\n- [x] 正式任务");
  }
});

test("list nesting consumes only its own indentation, including blank lines inside code", () => {
  const body = ["10. 父项", "    - 子项", "      ```js", "      if (ok) {",
    "", "        run()", "      }", "      ```"].join("\n");
  assert.ok(html(body).includes('<code class="language-js">if (ok) {\n\n  run()\n}</code>'));
});
