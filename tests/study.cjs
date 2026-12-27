const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
module.exports = async function ({ page, btn, root, vault, eventually, desktop }) {
  const folder = path.join(root, "操作系统");
  execFileSync(process.env.PYTHON || "python", ["tests/study_samples.py", folder], {
    windowsHide: true,
  });
  await btn("学习中心").click();
  const hub = page.locator(".study");
  const select = async () => {
    await hub.locator("input[webkitdirectory]").setInputFiles(folder);
    await hub
      .locator(".pending .study-row")
      .filter({ hasText: "word00.docx" })
      .locator("select")
      .selectOption("teacher");
    await btn("整理这门课").click();
  };
  const dir = path.join(vault, ".vellum", "study");
  const data = () =>
    JSON.parse(
      fs.readFileSync(
        path.join(
          dir,
          fs.readdirSync(dir).find((s) => s.endsWith(".json")),
        ),
        "utf8",
      ),
    );
  await select();
  await btn("暂停导入").click();
  await hub.getByRole("button", { name: /继续导入剩余/ }).click({ timeout: 15000 });
  const importError = hub.getByRole("alert");
  await btn("打开复习页").or(importError).first().waitFor({ timeout: 45000 });
  if (await importError.isVisible()) throw Error("课程导入失败 · " + await importError.innerText());
  await eventually(() => btn("更新 Markdown").isEnabled(), "published");
  await page.screenshot({ path: path.join(root, "course.png") });
  const c = data();
  console.log(
    root,
    c.sources.length,
    c.sources.filter((x) => x.error).map((x) => [x.name, x.error]),
  );
  assert.equal(c.sources.length, 29);
  assert.equal(c.sources.filter((x) => x.error).length, 2);
  assert.equal(c.sources.filter((x) => x.count > 0).length, 26);
  assert.equal(c.sources.find((x) => x.name.endsWith("scan.pdf")).count, 0);
  assert.equal(c.sources.filter((x) => x.name.endsWith("a.txt")).length, 2);
  const query = hub.getByPlaceholder("搜知识点、章节、文件名或原文");
  await query.fill("死锁条件");
  assert.equal(await hub.locator("article").count(), 1);
  assert.equal(await hub.locator(".refs button").count(), 2);
  await hub.locator(".refs button").filter({ hasText: "word00" }).click();
  await hub.locator("aside .hit").getByText("第 2 段", { exact: false }).waitFor();
  await btn("关闭原文").click();
  await query.fill("备注1");
  await hub
    .locator(".refs")
    .getByText(/第 1 张备注/)
    .waitFor();
  await query.fill("RAM");
  assert.match(await hub.locator(".refs button").first().innerText(), /第 2 页/);
  await query.fill("");
  await btn("开始背诵").click();
  await hub.getByRole("heading", { name: "死锁条件" }).waitFor();
  await page.keyboard.press("Space");
  await hub.locator(".answer").waitFor();
  await page.keyboard.press("1");
  await hub.getByText("撤销上一步").waitFor();
  await btn("撤销上一步").click();
  await hub.getByRole("heading", { name: "死锁条件" }).waitFor();
  assert.deepEqual(data().marks, {});
  await page.keyboard.press("1");
  await hub.getByText("撤销上一步").waitFor();
  await btn("保存并退出").click();
  await btn("继续上次复习").waitFor();
  await page.reload();
  await btn("学习中心").click();
  await btn("继续上次复习").click();
  await hub.getByText(/自由背诵 · 2/).waitFor();
  await btn("提前结束").click();
  await btn("回到总览").click();
  await btn("30 分钟速复习").click();
  await btn("暂停").click();
  await btn("继续").click();
  await btn("保存并退出").click();
  await btn("继续上次复习").waitFor();
  assert.equal(data().session.sprint, true);
  const generated = path.join(vault, "课程复习", "操作系统", "第四章 死锁.md");
  fs.appendFileSync(generated, "\n我的批注\n");
  await btn("添加资料").click();
  await select();
  await hub.getByText(/重复 30 份/).waitFor({ timeout: 45000 });
  await btn("另存对照稿").waitFor({ timeout: 15000 });
  assert.equal(data().sources.length, 29);
  assert.ok(fs.readFileSync(generated, "utf8").includes("我的批注"));
  assert.ok(Object.values(data().marks).some((m) => m.grade === 1));
  console.log(
    "PASS study mixed import, provenance, recall, restart, duplicates and edits",
    desktop ? "desktop" : "web",
  );
};
