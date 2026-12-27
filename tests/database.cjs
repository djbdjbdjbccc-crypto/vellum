const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

exports.setup = (vault) => {
  for (const name of ["交付项目", "开发任务"]) {
    const dir = path.join(vault, name);
    fs.mkdirSync(dir);
    const columns = [{ id: "title", name: "标题", col_type: "title" }];
    const views = [{ id: "table", name: "全部记录", view_type: "table" }];
    if (name === "开发任务") {
      columns.push(
        { id: "hours", name: "工时", col_type: "number" },
        {
          id: "status",
          name: "状态",
          col_type: "status",
          options: [{ label: "计划" }, { label: "完成" }],
        },
      );
      views.push({ id: "board", name: "交付看板", view_type: "board", group_by: "status" });
      for (const [id, name] of [
        ["calendar", "日历"],
        ["gallery", "画廊"],
        ["list", "列表"],
      ])
        views.push({ id, name, view_type: id });
      for (const [file, hours] of [
        ["a", 2],
        ["b", 3],
      ])
        fs.writeFileSync(
          path.join(dir, file + ".md"),
          "---\ntitle: 需求分析\nhours: " + hours + "\nstatus: 计划\n---\n\n任务原文\n",
        );
    } else fs.writeFileSync(path.join(dir, "p.md"), "---\ntitle: 网站改版\n---\n\n项目原文\n");
    fs.writeFileSync(
      path.join(dir, "_database.json"),
      JSON.stringify({ id: name, name, columns, views }),
    );
  }
};
exports.run = async ({ page, btn, vault, root, eventually, desktop }) => {
  const open = async (name) => {
    await page.getByText(name, { exact: true }).first().click();
    await page.locator("h2").filter({ hasText: name }).first().waitFor();
  };
  const read = (file) => fs.readFileSync(path.join(vault, file), "utf8");
  const a = "开发任务/a.md",
    b = "开发任务/b.md",
    p = "交付项目/p.md";
  const cell = (field) => page.locator('td[data-field="' + field + '"]').first();
  const expect = async (field, value) =>
    eventually(
      async () => (await cell(field).innerText({ timeout: 300 })) === value,
      field + " = " + value,
    );
  const dialog = page.locator("dialog.db-editor");
  const add = async (name, type) => {
    await btn("添加属性").click();
    await dialog.getByLabel("属性名称").fill(name);
    await dialog.getByLabel("属性类型").selectOption(type);
  };
  const confirm = async (label = "确认添加") => {
    await btn(label).click();
    await dialog.waitFor({ state: "hidden" });
  };
  await open("交付项目");
  await add("任务", "relation");
  await dialog.getByLabel("目标数据库").selectOption("开发任务/_database.json");
  await dialog.getByLabel("在目标库同步创建反向关联").check();
  await confirm();
  await btn("编辑关联 任务").click();
  await dialog.getByText(a, { exact: true }).waitFor();
  assert.equal(await dialog.getByRole("checkbox").count(), 2);
  await dialog.getByPlaceholder("搜索标题或路径").fill("a.md");
  await dialog.getByRole("checkbox").check();
  await dialog.getByPlaceholder("搜索标题或路径").fill("需求分析");
  await dialog.getByText(b, { exact: true }).click();
  await page.screenshot({ path: path.join(root, "relations.png") });
  assert(!read(p).includes(a));
  await confirm("保存关联");
  assert(read(a).includes(p) && read(b).includes(p) && read(p).includes(a) && read(p).includes(b));
  console.log("PASS scoped search, same titles, staged multi-select, reciprocal Markdown");
  await add("总工时", "rollup");
  await dialog.getByLabel("计算方式").selectOption("sum");
  await dialog.getByLabel("目标属性").selectOption("hours");
  await confirm();
  await expect("总工时", "5");
  await add("报价", "formula");
  await dialog.getByRole("button", { name: "总工时", exact: true }).click();
  await dialog.getByLabel("公式表达式").press("End");
  await page.keyboard.insertText(" * 100");
  await confirm();
  await expect("报价", "500");
  await btn("编辑属性 报价").click();
  await dialog.getByLabel("公式表达式").fill('prop("总工时") / 0');
  await confirm("保存属性");
  await expect("报价", "#ERR: 除数不能为零");
  await btn("编辑属性 报价").click();
  await dialog.getByLabel("公式表达式").fill('prop("总工时") * 80');
  await confirm("保存属性");
  await expect("报价", "400");
  assert(!read(p).includes("报价") && !read(p).includes("总工时"));
  await cell("任务").getByTitle(a, { exact: true }).click();
  const peek = page.locator(".vellum-side-peek");
  await peek.locator(".tiptap").press("Control+End");
  await page.keyboard.insertText(" 设计讨论");
  await eventually(() => read(a).includes("设计讨论"), "peek edit");
  const originalEditor = await peek.locator(".tiptap").elementHandle();
  await page.getByTitle("切换为居中弹窗 (Center Peek)").click();
  await page.locator(".peek-center .tiptap").waitFor();
  assert(await originalEditor.evaluate((el) => el.isConnected), "peek preserves editor");
  await page.keyboard.press("Escape");
  await page.locator(".peek-center").waitFor({ state: "hidden" });
  await open("开发任务");
  for (const name of ["交付看板", "日历", "画廊", "列表", "全部记录"]) {
    await btn(name).click();
    await btn(name).locator(".sliding-highlight").waitFor();
  }
  await btn("视图设置").click();
  await page.locator(".view-settings").waitFor();
  await btn("视图设置").click();
  await page.locator(".view-settings").waitFor({ state: "hidden" });
  console.log("PASS five views, view disclosure, Side to Center Peek, Escape");
  const row = page
    .locator("tr")
    .filter({ has: page.locator("input[type=number]") })
    .filter({ has: page.locator("input[type=number][value='2']") })
    .first();
  await row.locator("input[type=number]").fill("7");
  await row.locator("input[type=number]").press("Tab");
  await eventually(() => read(a).includes("hours: 7"), "edit hours");
  await btn("交付看板").click();
  const target = page.locator('[data-group="完成"]');
  await target.waitFor();
  await target.evaluate((el) => {
    const observer = new MutationObserver(() => {
      if (el.dataset.dragOver === "true") el.dataset.sawHover = "yes";
      if (el.querySelector(".number-face[data-value='1']")) el.dataset.sawCount = "yes";
    });
    observer.observe(el, {
      childList: true,
      attributes: true,
      subtree: true,
      attributeFilter: ["data-drag-over"],
    });
  });
  await page
    .locator('[data-group="计划"] [draggable="true"]')
    .first()
    .dragTo(page.locator('[data-group="完成"]'));
  await eventually(() => [a, b].some((f) => read(f).includes("status: 完成")), "board drop");
  assert.equal(await target.getAttribute("data-saw-hover"), "yes");
  await eventually(
    async () => (await target.locator(".number-value").textContent()) === "1",
    "board count",
  );
  if (!(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)))
    assert.equal(await target.getAttribute("data-saw-count"), "yes");
  await page.reload();
  await open("交付项目");
  await expect("报价", "800");
  await btn("编辑属性 总工时").click();
  await dialog.getByLabel("计算方式").selectOption("avg");
  await dialog.getByLabel("目标属性").selectOption("hours");
  await confirm("保存属性");
  await expect("报价", "400");
  console.log("PASS rollup, formula errors and corrections, note edit, board drag, reload");
  await open("开发任务");
  await btn("全部记录").click();
  await page.getByRole("button", { name: "编辑关联 交付项目" }).first().click();
  await btn("清空选择").click();
  await confirm("保存关联");
  assert([a, b].filter((f) => read(p).includes(f)).length === 1);
  await open("交付项目");
  await btn("编辑关联 任务").click();
  await btn("清空选择").click();
  await confirm("保存关联");
  await expect("总工时", "—");
  assert(
    !read(a).includes(p) &&
      !read(b).includes(p) &&
      read(p).includes("项目原文") &&
      read(a).includes("设计讨论"),
  );
  await btn("编辑关联 任务").click();
  await dialog.getByText(b, { exact: true }).click();
  const external = read(p).replace(/任务: \[\]/, "任务: [开发任务/a.md]");
  assert(external.includes(a));
  fs.writeFileSync(path.join(vault, p), external);
  await btn("保存关联").click();
  await dialog.getByText(/该属性已被其他窗口修改/).waitFor();
  assert.equal(read(p), external);
  assert(!read(b).includes(p));
  await btn("取消").click();
  console.log("PASS stale relation rejected before any reverse edit");
  console.log("PASS clear from either side without changing note body", desktop ? "desktop" : "web");
};
