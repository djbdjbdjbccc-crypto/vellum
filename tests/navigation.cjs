const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
module.exports = async ({ page, btn, rich, title, vault, root, eventually, desktop }) => {
  console.log("Navigation fixture", root);
  const read = (f) => fs.readFileSync(path.join(vault, f), "utf8");
  const snap = (name) =>
    page.screenshot({ path: path.join(root, name + ".png"), animations: "disabled" });
  const dialog = page.locator(".workspace-create");
  const field = dialog.getByLabel("名称", { exact: true });
  const action = (label) => dialog.getByRole("button", { name: label, exact: true });
  const active = (name) =>
    eventually(async () => (await title.inputValue({ timeout: 250 })) === name, "active " + name);
  const start = async (type, name, dir = "") => {
    await btn("新建").click();
    await action(type).click();
    await field.fill(name);
    if (dir) await dialog.getByLabel("保存位置").selectOption(dir);
  };
  const submit = async (label) => {
    await action("创建" + label).click();
    await dialog.waitFor({ state: "hidden" });
  };
  await page.getByText("写下第一篇笔记").waitFor();
  await eventually(
    () => page.locator(".vellum-rail-brand img").evaluate((el) => el.naturalWidth > 0),
    "brand icon",
  );
  await snap("welcome");
  await btn("了解如何使用 Vellum").click();
  await dialog.getByText("整理页面").waitFor();
  await action("新建笔记").click();
  await field.fill("取消测试");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(!fs.existsSync(path.join(vault, "取消测试.md")));
  await start("文件夹", "产品设计");
  await submit("文件夹");
  await btn("收起产品设计").waitFor();
  await start("笔记", "发布会", "产品设计");
  await snap("create");
  await field.press("Enter");
  await active("发布会");
  await eventually(() => rich.evaluate((el) => el === document.activeElement), "body focused");
  await page.keyboard.insertText("本周交付 #里程碑");
  await eventually(() => read("产品设计/发布会.md").includes("本周交付"), "typed");
  assert(!read("产品设计/发布会.md").includes("# 发布会"));
  await btn("插入").click();
  await btn("新建子页面").click();
  await dialog.getByText(/移入同名文件夹/).waitFor();
  await field.fill("开场讨论");
  await action("会议纪要").click();
  await submit("子页面");
  await active("开场讨论");
  await rich.getByText("讨论要点").waitFor();
  assert(read("产品设计/发布会/index.md").includes("本周交付"));
  assert(read("产品设计/发布会/开场讨论.md").includes("下一步"));
  const trail = page.getByRole("navigation", { name: "页面路径" });
  await trail.getByText("发布会", { exact: true }).waitFor();
  await page.locator(".tree-label[aria-current=page]").filter({ hasText: "开场讨论" }).waitFor();
  await eventually(
    () =>
      rich.evaluate(
        (el) =>
          el === document.activeElement &&
          el.querySelector("h2 + p")?.contains(window.getSelection().anchorNode),
      ),
    "template body focused",
  );
  await page.keyboard.insertText("演示新版工作空间");
  await eventually(
    () => /## 讨论要点\s+演示新版工作空间\s+## 决定/.test(read("产品设计/发布会/开场讨论.md")),
    "template body saved",
  );
  await page.locator(".vellum-toast").last().waitFor({ state: "hidden" });
  const currentSection = page.locator('.heading-jump[aria-current="location"]');
  await currentSection.filter({ hasText: "讨论要点" }).waitFor();
  const label = page.locator(".tree-label[aria-current=page]");
  const bounds = await label.boundingBox();
  await label.hover();
  assert.deepEqual(await label.boundingBox(), bounds);
  await page.mouse.move(1, 1);
  await snap("child");
  await page.locator(".heading-jump").filter({ hasText: "决定" }).click();
  await currentSection.filter({ hasText: "决定" }).waitFor();
  await page.getByTitle("切换深色主题").click();
  await page.locator('html[data-theme="dark"]').waitFor();
  await snap("dark");
  await page.getByTitle("切换浅色主题").click();
  const noteFile = "产品设计/发布会/开场讨论.md";
  const original = read(noteFile);
  const sizeControl = page.getByTitle("正文字号（仅本机）");
  const textSize = () => rich.evaluate((el) => getComputedStyle(el).fontSize);
  await page.getByTitle("更多页面操作").click();
  await sizeControl.selectOption("18");
  await eventually(async () => (await textSize()) === "18px", "apply text size");
  await page.keyboard.press("Escape");
  await page.reload();
  await page.locator(".tree-label").filter({ hasText: "开场讨论" }).click();
  await active("开场讨论");
  await rich.getByText("讨论要点").waitFor();
  assert.equal(await textSize(), "18px");
  assert.equal(read(noteFile), original);
  await rich.getByText("演示新版工作空间").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(
    "。先打开本地的项目目录，再演示如何整理会议记录、链接页面和追踪待办事项。".repeat(32),
  );
  await eventually(() => read(noteFile).includes("项目目录"), "save long paragraph");
  const scroll = page.locator(".vellum-editor-wrap").first();
  await scroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await currentSection.filter({ hasText: "下一步" }).waitFor();
  await scroll.evaluate((el) => {
    el.scrollTop = 0;
  });
  await currentSection.filter({ hasText: "讨论要点" }).waitFor();
  await page.getByTitle("更多页面操作").click();
  await sizeControl.selectOption("16");
  await page.keyboard.press("Escape");
  console.log(
    "PASS text size after reload, original Markdown unchanged, long note outline follows scroll",
  );
  if (!desktop) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await btn("格式").click();
    assert(
      await page
        .locator(".tool-dropdown")
        .evaluate((el) => getComputedStyle(el).transitionDuration === "0s"),
    );
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  console.log("PASS brand, stable tree, current section, theme and menu feedback");
  await btn("全部收起").click();
  await trail.getByRole("button", { name: "发布会" }).click();
  await active("发布会");
  await page.locator(".tree-label[aria-current=page]").filter({ hasText: "发布会" }).waitFor();
  await btn("展开发布会").click();
  await page.reload();
  await page.locator(".tree-label").filter({ hasText: "开场讨论" }).waitFor();
  console.log("PASS empty start, cancel, template, hierarchy, tree reveal and restore");
  await page.locator(".nav-tags summary").click();
  await page.locator(".nav-tags button").filter({ hasText: "里程碑" }).click();
  const search = page.getByLabel("搜索笔记与命令");
  await eventually(async () => (await search.inputValue()) === "tag:#里程碑", "tag seed");
  await page.locator(".vellum-modal").getByText("发布会", { exact: true }).waitFor();
  await search.press("Enter");
  await active("发布会");
  await start("数据库", "进度", "产品设计");
  await submit("数据库");
  await page.locator("h2").filter({ hasText: "进度" }).waitFor();
  assert(fs.existsSync(path.join(vault, "产品设计/进度/_database.json")));
  await start("白板", "草图");
  await submit("白板");
  const before = read("草图.canvas");
  await start("白板", "草图");
  await action("创建白板").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(read("草图.canvas"), before);
  await action("取消").click();
  console.log(
    "PASS tag lookup, database location, duplicate canvas protected",
    desktop ? "desktop" : "web",
  );
  if (!desktop) {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.getByTitle("切换左侧导航树").click();
    await start("笔记", "随记");
    await snap("small-dialog");
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await submit("笔记");
    await active("随记");
    await btn("插入").click();
    const menu = page.locator(".tool-dropdown");
    await menu.waitFor();
    assert(
      await menu.evaluate(
        (el) =>
          el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1,
      ),
    );
    await snap("small-menu");
    console.log("PASS 320px create and insert menu");
  }
};
