const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");

exports.setup = (vault, file) => {
  fs.writeFileSync(
    file,
    "---\ntitle: 项目周报\n---\n\n## 讨论\n\n确定下一步\n\n[[计划]]\n\n[[甲/计划#发布要求|验收标准]]\n\n粘贴区\n",
  );
  for (const dir of ["甲", "乙"]) {
    fs.mkdirSync(path.join(vault, dir));
    fs.writeFileSync(
      path.join(vault, dir, "计划.md"),
      "# " + dir + "组\n\n## 发布要求\n\n" + dir + "组提交复盘报告\n",
    );
  }
  fs.writeFileSync(
    path.join(vault, "会议.md"),
    "---\ntitle: 会议备忘\n---\n\n" +
      ["~~~", "项目周报", "~~~", "[[乙/计划|项目周报]]", "", "更新项目周报"].join("\n"),
  );
};
exports.run = async ({ page, btn, rich, title, read, vault, root, eventually, desktop }) => {
  console.log("Links fixture", root);
  const opened = (name) =>
    eventually(async () => (await title.inputValue({ timeout: 400 })) === name, "open " + name);
  const open = async () => {
    await page.getByText("项目周报", { exact: true }).first().click();
    await opened("项目周报");
  };
  const press = (key) => page.keyboard.press(key);
  const dialog = page.locator("dialog.page-link-dialog");
  const link = rich.locator('a[data-wikilink="乙/计划"]');
  const select = async () => {
    await rich.getByText("确定下一步", { exact: true }).click();
    await press("Home");
    await press("Shift+End");
    await page.locator(".context-tools:visible").getByTitle("链接到页面").click();
  };
  await open();
  await rich.locator('a[data-wikilink="计划"]').click();
  await dialog.getByText("乙/计划.md").waitFor();
  assert(!fs.existsSync(path.join(vault, "计划.md")));
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await select();
  await dialog.getByLabel("搜索页面").fill("计划");
  await dialog.getByText("甲/计划.md").waitFor();
  await page.screenshot({ path: path.join(root, "chooser.png") });
  await dialog.getByLabel("搜索页面").fill("乙/计划");
  await press("Enter");
  await eventually(() => read().includes("[[乙/计划|确定下一步]]"), "save path and alias");
  await page.reload();
  await open();
  await link.click();
  await rich.getByText("乙组提交复盘报告").waitFor();
  await btn("查看关联").click();
  const panel = page.locator(".page-connections");
  await panel.locator("strong").filter({ hasText: "项目周报" }).first().waitFor();
  await page.screenshot({ path: path.join(root, "panel.png") });
  await btn("查看关联图").click();
  await page.getByText("按名称打开").click();
  await page
    .locator(".local-graph-info")
    .getByText(/项目周报/)
    .first()
    .waitFor();
  await btn("← 返回关联列表").click();
  await panel.locator("strong").filter({ hasText: "项目周报" }).first().click();
  const jumped = async (locator) =>
    eventually(
      () =>
        locator.evaluate(
          (el) => el.contains(getSelection().anchorNode) && el.getAnimations().length > 0,
          undefined,
          { timeout: 300 },
        ),
      "focus and highlight",
    );
  await jumped(link);
  await rich.getByText("验收标准").click();
  await jumped(rich.locator("h2").filter({ hasText: "发布要求" }));
  console.log(
    "PASS ambiguous targets, alias persistence, keyboard picker, local graph, backlink and heading jump",
  );

  // A test clipboard keeps the operating system clipboard untouched.
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (s) => {
          window.testLink = s;
        },
      },
    }),
  );
  const block = rich.locator("p").filter({ hasText: "甲组提交复盘报告" }).first();
  const copy = async () => {
    await block.click({ button: "right" });
    await btn("复制段落链接").click();
    await eventually(() => page.evaluate(() => !!window.testLink), "clipboard");
    return page.evaluate(() => window.testLink);
  };
  const copied = await copy();
  assert.match(copied, /^\[\[甲\/计划#\^v-[a-f0-9-]+\|甲组提交复盘报告\]\]$/);
  await page.evaluate(() => (window.testLink = ""));
  assert.equal(await copy(), copied);
  await block.click();
  await press("Control+d");
  await eventually(async()=>await rich.locator("p").filter({hasText:"甲组提交复盘报告"}).count()===2,"duplicate");
  assert.equal(await rich.locator(".paragraph-id").count(),1);
  await press("Control+z");
  await eventually(async()=>await rich.locator("p").filter({hasText:"甲组提交复盘报告"}).count()===1,"undo duplicate");
  await open();
  await rich.getByText("粘贴区").click();
  await press("End");
  await rich.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, copied);
  await eventually(() => read().includes(copied), "paste link");
  await page.reload();
  await open();
  await rich.getByText("甲组提交复盘报告", { exact: true }).click();
  await jumped(block);
  await open();
  await btn("查看关联").click();
  await panel.locator("summary").click();
  await btn("在原文中添加链接").click();
  const meeting = () => fs.readFileSync(path.join(vault, "会议.md"), "utf8");
  await eventually(
    () => meeting().includes("更新[[欢迎使用 Vellum|项目周报]]"),
    "convert exact occurrence",
  );
  assert(meeting().includes("~~~\n项目周报\n~~~\n[[乙/计划|项目周报]]"));
  if (!desktop) {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(400);
    await btn("查看关联").click();
    await panel.waitFor();
    assert(
      await panel.evaluate(
        (el) =>
          el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1,
      ),
    );
    await page.screenshot({ path: path.join(root, "narrow.png") });
    await page.locator(".close-connections").click();
    await panel.waitFor({state:"hidden"});
  }
  console.log(
    "PASS paragraph link copy, reuse, paste, reload, jump and safe mention conversion",
    desktop ? "desktop" : "web",
  );
};
