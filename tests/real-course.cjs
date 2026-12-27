const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const crypto = require("node:crypto");
module.exports = async function ({ page, btn, vault, eventually, desktop }) {
  const file = process.env.VELLUM_TEST_DOC;
  const digest = () => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const hash = digest();
  const hub = page.locator(".study");
  await btn("学习中心").click();
  await hub.locator("input[type=file]").first().setInputFiles(file);
  const before = Date.now();
  await btn("整理这门课").click();
  await btn("打开复习页").waitFor({ timeout: 30000 });
  await eventually(() => btn("更新 Markdown").isEnabled(), "markdown published");
  const dir = path.join(vault, ".vellum", "study");
  const data = JSON.parse(
    fs.readFileSync(
      path.join(
        dir,
        fs.readdirSync(dir).find((f) => f.endsWith(".json")),
      ),
    ),
  );
  const source = data.sources[0];
  const parts = JSON.parse(fs.readFileSync(path.join(dir, source.key + ".parts"))).parts;
  assert.equal(source.key, hash + ".docx");
  assert.equal(source.count, 464);
  console.log(
    "import ms",
    Date.now() - before,
    "paragraphs",
    parts.length,
    "headings",
    parts.filter((p) => p.heading).length,
    "pages",
    Object.keys(data.pages).length,
  );
  console.log(await hub.locator("header p").innerText());
  // Independently read the Word paragraphs, without using Vellum's XML code.
  const python = require("node:child_process").execFileSync;
  const expected = JSON.parse(
    python(
      process.env.PYTHON || "python",
      [
        "-c",
        "import sys,docx,json; print(json.dumps([p.text.strip() for p in docx.Document(sys.argv[1]).paragraphs if p.text.strip()]))",
        file,
      ],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  const normalize = (t) => t.replace(/\s+/g, " ").trim();
  const differences = parts.flatMap((p, i) => (normalize(p.text) === normalize(expected[i]) ? [] : [i]));
  console.log("Raw text mismatches", differences.length, differences.slice(0, 6));
  assert.equal(differences.length, 0);
  const { organize } = await import("../src/components/study/model.ts");
  const cards = organize(data, { [source.key]: parts });
  const byStart = new Map(cards.map((c) => [c.refs[0].index, c]));
  const expectedSpans = [
    [3, 4, 6],
    [7, 8, 8],
    [9, 10, 11],
    [12, 13, 16],
    [17, 18, 20],
    [21, 22, 23],
    [25, 34, 39],
    [40, 46, 51],
    [52, 53, 61],
    [62, 63, 73],
    [74, 75, 93],
    [94, 102, 105],
    [106, 115, 162],
    [163, 171, 185],
  ];
  for (let i = 188; i < 460; i++) {
    if (!/^\d+[.．、]/.test(expected[i])) continue;
    let end = i + 1;
    while (end < 460 && !expected[end].startsWith("答案")) end++;
    expectedSpans.push([i, end, end]);
  }
  assert.equal(cards.length, 103);
  assert.equal(expectedSpans.length, 103);
  for (const [i, split, end] of expectedSpans) {
    const c = byStart.get(i);
    assert.ok(c, "missing exercise at " + i);
    assert.equal(c.refs.length, 1);
    assert.equal(c.refs[0].end, end, "end of exercise " + i);
    assert.ok(
      normalize(c.question) === normalize(expected.slice(i, split).join(" ")),
      "question boundary " + i,
    );
    const answer = expected
      .slice(split, end + 1)
      .join(" ")
      .replace(/^(?:答|答案|解答)[:：]/, "");
    assert.ok(c.answer && normalize(c.answer) === normalize(answer), "answer boundary " + i);
  }
  assert.equal(await hub.locator(".exam-notes p").count(), 5);
  for (const [kind, n] of Object.entries({ 简答题: 6, 应用题: 8, 填空题: 33, 选择题: 56 })) {
    await btn(kind + " · " + n).click();
    if (n > 40) await btn("更多摘录").click();
    assert.equal(await hub.locator("article").count(), n);
  }
  await btn("开始背诵").click();
  const question = hub.locator(".exam-question");
  await question.waitFor();
  assert.match(await question.innerText(), /A[.．]/);
  assert.equal(await hub.locator(".answer").count(), 0);
  await page.keyboard.press("Space");
  await hub.locator(".answer").waitFor();
  assert.equal(
    await hub.locator(".answer").innerText(),
    cards.find((c) => c.exercise === "选择题").answer,
  );
  await btn("保存并退出").click();
  await btn("思维导图").click();
  const km = page.locator(".km");
  await km.locator('[data-node][aria-label="应用题"]').waitFor();
  if (!desktop) {
    const saved = page.waitForEvent("download");
    await km.getByRole("button", { name: "大纲", exact: true }).click();
    const dl = await saved;
    const text = fs.readFileSync(await dl.path(), "utf8");
    assert.equal((text.match(/<summary>查看原文答案<\/summary>/g) || []).length, 103);
    assert.equal((text.match(/- 出处　/g) || []).length, 103);
    if (process.argv.includes("--save-example")) {
      const dir = fs.mkdtempSync(path.resolve("target", "local-review-"));
      fs.writeFileSync(path.join(dir, "数据库原理复习.md"), text);
      await hub
        .page()
        .locator(".km")
        .screenshot({ path: path.join(dir, "map.png") });
      console.log("Saved test export", dir);
    }
  }
  const search = km.getByPlaceholder(/搜索主题/);
  await search.fill("WORKS SALARY");
  await search.press("Enter");
  await km.locator(".km-origin").first().waitFor();
  assert.ok((await km.locator(".km-origin").first().innerText()).includes("SELECT"));
  await km.getByRole("button", { name: "知识网络", exact: true }).click();
  await km.locator("path[stroke-dasharray]").first().waitFor();
  console.log(
    "PASS 103 exercise prompts, answers and spans, 4 filters, recall, source and map",
    desktop ? "desktop" : "web",
  );
  assert.equal(hash, digest());
};
