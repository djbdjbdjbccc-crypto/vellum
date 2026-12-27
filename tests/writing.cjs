const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ page, btn, rich, title, read, file, root, eventually, desktop }) => {
  await page.getByText("测试页面", { exact: true }).first().click();
  await eventually(async () => (await title.inputValue()) === "测试页面", "open");
  const press = (key) => page.keyboard.press(key);
  const insert = (text) => page.keyboard.insertText(text);
  const saved = () => page.locator(".writing-status[data-state=saved]").first().waitFor();
  const option = page.locator('.completion-list [aria-selected="true"]');
  const menu = page.getByRole("listbox", { name: "插入候选" });
  if (!(await page.locator(".heading-jump").isVisible()))
    await page.getByTitle("页面大纲", { exact: true }).click();
  await btn("验收").click();
  assert.equal(
    await page.evaluate(() => getSelection().anchorNode.parentElement.closest("h1")?.textContent),
    "验收",
  );
  await btn("源码").click();
  await page.locator(".cm-editor").waitFor();
  if (!(await page.locator(".heading-jump").isVisible()))
    await page.getByTitle("页面大纲", { exact: true }).click();
  await btn("验收").click();
  await eventually(
    async () => (await page.evaluate(() => getSelection().toString())).includes("# 验收"),
    "source heading",
  );
  await btn("富块").click();
  await rich.press("Control+End");
  await press("Enter");
  await insert("/");
  await menu.waitFor();
  await press("ArrowDown");
  assert.match(await option.innerText(), /二级/);
  await press("Enter");
  await insert("复习提纲");
  await rich.locator("h2").filter({ hasText: "复习提纲" }).waitFor();
  await press("Enter");
  await insert("[[项目面板");
  await option.waitFor();
  assert.match(await option.innerText(), /项目面板/);
  await press("Enter");
  await eventually(
    () => read().includes("[[项目面板]]") && read().includes("## 复习提纲"),
    "slash and link",
  );
  await press("Enter");
  await insert("/todo");
  await menu.waitFor();
  await press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.ok((await rich.innerText()).includes("/todo"));
  console.log("PASS outline rich/source, keyboard slash, link and Escape");
  await page.getByTitle("向右分屏对比编辑").first().click();
  await page.locator(".tiptap").nth(1).waitFor();
  await page.locator(".tiptap").nth(1).press("Control+End");
  await press("Control+Shift+f");
  await page.locator("[data-writing=true]").waitFor();
  assert.equal(await page.locator(".tiptap:visible").count(), 1);
  await insert("专注模式");
  await press("Escape");
  await page.locator("[data-writing=false]").waitFor();
  await eventually(async () => (await rich.innerText()).includes("专注模式"), "focus shared");
  await page.getByTitle("关闭此分屏").last().click();
  await saved();
  assert.ok(read().includes("专注模式"));
  console.log("PASS focus, split draft and restore");
  await btn("源码").click();
  await page.locator(".cm-content").press("Control+End");
  await insert("恢复源码草稿");
  await page.reload();
  await page.getByText("测试页面", { exact: true }).first().click();
  await btn("对比版本").click();
  assert.ok(
    (await page.locator(".compare-draft textarea").last().inputValue()).includes("恢复源码草稿"),
  );
  await btn("保存右侧内容").click();
  await eventually(() => read().includes("恢复源码草稿"), "source recovered");
  await btn("富块").click();
  await rich.waitFor();
  console.log("PASS reload with source draft and manual recovery");
  if (!desktop) {
    const endpoint = "**/api/notes/save";
    const fail = (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"模拟写入失败"}' });
    await page.route(endpoint, fail);
    await rich.press("Control+End");
    await insert("失败后重试");
    await btn("重试保存").waitFor();
    assert.ok(!read().includes("失败后重试"));
    await page.unroute(endpoint, fail);
    await press("Control+s");
    await eventually(() => read().includes("失败后重试"), "retry via Ctrl+S");
    await saved();
    await page.route(endpoint, fail);
    await insert("保留本地草稿");
    await btn("重试保存").waitFor();
    fs.writeFileSync(file, read().replace("失败后重试", "外部更新"));
    await page.unroute(endpoint, fail);
    await btn("重试保存").click();
    await btn("对比版本").click();
    await eventually(
      async () =>
        (await page.locator(".compare-draft textarea").first().inputValue()).includes("外部更新"),
      "disk after retry",
    );
    assert.ok(
      (await page.locator(".compare-draft textarea").last().inputValue()).includes("保留本地草稿"),
    );
    await btn("保留磁盘版本").click();
    console.log("PASS failed disk write, Ctrl+S, retry conflict with both versions available");
    await title.fill("计算机网络复习提纲 · 第一章和第二章的重要知识点整理");
    await saved();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 860 });
      await eventually(
        async () => page.locator(".writing-tools").evaluate((el) => el.scrollWidth <= el.clientWidth),
        "toolbar " + width,
      );
      await page.getByTitle("更多页面操作").click();
      await page.getByTitle("页面字体风格").waitFor();
      await press("Escape");
      await page.locator(".writing-menu").waitFor({ state: "hidden" });
      await btn("插入").click();
      await page.locator(".writing-menu").getByTitle("插入笔记模板").waitFor();
      await press("Escape");
      await page.locator(".writing-menu").waitFor({ state: "hidden" });
      assert.ok(
        await page.locator(".writing-surface").evaluate((el) => el.scrollWidth <= el.clientWidth),
      );
      assert.ok((await btn("思维导图").isVisible()) && (await btn("构建知识库").isVisible()));
      assert.ok(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
      await page.screenshot({ path: path.join(root, "writing-" + width + ".png") });
    }
    console.log("PASS 1440/768/390/320 widths, toolbar and menu");
  }
};
