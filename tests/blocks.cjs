const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
module.exports = async ({ page, btn, rich, title, read, vault, root, eventually, desktop }) => {
  console.log("Blocks fixture", root);
  async function open() {
    await page.getByText("项目会议纪要", { exact: true }).first().click();
    await eventually(async () => (await title.inputValue()) === "项目会议纪要", "open meeting");
    await rich.locator("table").waitFor();
  }
  const press = (key) => page.keyboard.press(key);
  const tools = page.locator(".context-tools:visible");
  const saved = () => page.locator(".writing-status[data-state=saved]").first().waitFor();
  const content = (t) => rich.getByText(t, { exact: true });
  const split = rich.getByRole("separator", { name: "调整分栏宽度" });
  await open();
  await content("确认发布窗口").click();
  await press("Home");
  await press("Shift+End");
  await tools.getByTitle("加粗").click();
  await eventually(() => read().includes("**确认发布窗口**"), "selected bold saved");
  await page.screenshot({ path: path.join(root, "blocks.png") });
  await content("确认发布窗口").click();
  await press("Home");
  await press("Shift+ArrowDown");
  await press("Shift+End");
  assert.match(await page.evaluate(() => getSelection().toString()), /收集设计反馈/);
  await press("Alt+ArrowDown");
  await eventually(
    () => read().indexOf("更新项目文档") < read().indexOf("确认发布窗口"),
    "move selected blocks",
  );
  assert.ok(read().includes("收集设计反馈"));
  await press("Control+z");
  await eventually(
    () => read().indexOf("更新项目文档") > read().indexOf("收集设计反馈"),
    "undo selected blocks",
  );
  await content("更新项目文档").click();
  await press("Home");
  await press("Shift+End");
  await tools.getByTitle("链接到页面").click();
  await page.getByRole("button", {name:/先链接，稍后创建/}).click();
  await eventually(() => read().includes("[[更新项目文档]]"), "convert selected text to wiki link");
  await content("收集设计反馈").click();
  await content("收集设计反馈").click({ button: "right" });
  await btn("转为三级标题").click();
  await eventually(() => read().includes("### 收集设计反馈"), "convert");
  console.log("PASS selection, two-block keyboard move, undo and heading conversion");
  await split.press("Shift+ArrowLeft");
  await eventually(() => read().includes("<!-- vellum:columns 40 -->"), "keyboard resize");
  const bar = await split.boundingBox();
  await page.mouse.move(bar.x + bar.width / 2, bar.y + 9);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 2 + 65, bar.y + 9, { steps: 5 });
  await page.mouse.up();
  const ratio = Number(await split.getAttribute("aria-valuenow"));
  assert.ok(ratio > 40 && ratio <= 80);
  const marker = ratio === 50 ? "<!-- vellum:columns -->" : "<!-- vellum:columns " + ratio + " -->";
  await eventually(() => read().includes(marker), "mouse resize");
  await content("初稿").click();
  await tools.getByTitle("在下方插入行").click();
  await eventually(
    () =>
      rich
        .locator("tr")
        .count()
        .then((n) => n === 3),
    "insert row",
  );
  await rich.locator("tr").last().locator("td").first().click();
  await page.keyboard.insertText("评审");
  await press("Shift+Enter");
  await page.keyboard.insertText("跟进");
  await tools.getByTitle("在右侧插入列").click();
  await eventually(
    () => read().includes("评审<br>跟进") && read().includes("| 里程碑 |  | 负责人 |"),
    "table line break and new column",
  );
  await rich.locator("tr").last().locator("td").nth(1).click();
  await tools.getByTitle("删除当前列").click();
  await eventually(() => read().includes("| 里程碑 | 负责人 |"), "remove column");
  console.log("PASS keyboard and pointer column resize, tables and multiline cell");
  await content("会议附件").click();
  await press("End");
  await press("Enter");
  const wav = Buffer.alloc(844);
  wav.write("RIFF");
  wav.writeUInt32LE(836, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(800, 40);
  wav.fill(128, 44);
  const input = page.locator('input[aria-label="选择附件"]').first();
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAADwAAAAaCAIAAABka6gOAAAARklEQVR4nNXOMREAIBDAsFJxSGRCLB5+4RoFWftcaiRIgiRIgiRIgiRIgiRIgiRIgiRIgiRIgiRIgiRIgiRIgiRIgvwdmHjupAGsYvIG3AAAAABJRU5ErkJggg==",
    "base64",
  );
  const image = { name: "会议 截图(1).png", mimeType: "image/png", buffer: png };
  await input.setInputFiles([
    image,
    image,
    { name: "项目 计划(1).txt", mimeType: "text/plain", buffer: Buffer.from("project") },
    { name: "录音.wav", mimeType: "audio/wav", buffer: wav },
  ]);
  const imgs = rich.locator("img:not(.ProseMirror-separator)");
  const loaded = async () =>
    imgs.evaluateAll(
      (nodes) => nodes.length === 2 && nodes.every((n) => n.complete && n.naturalWidth > 0),
    );
  await eventually(loaded, "local images loaded").catch(async (e) => {
    console.log(await imgs.evaluateAll((ns) => ns.map((n) => [n.naturalWidth, n.outerHTML])));
    throw e;
  });
  await imgs.first().scrollIntoViewIfNeeded();
  await imgs.first().hover();
  const resize = await rich.locator(".image-resize").first().boundingBox();
  await page.mouse.move(resize.x + 6, resize.y + 14);
  await page.mouse.down();
  await page.mouse.move(resize.x + 65, resize.y + 14, { steps: 4 });
  await page.mouse.up();
  await eventually(
    async () => Number(await imgs.first().getAttribute("width")) > 80,
    "drag image wider",
  );
  await imgs.first().click();
  await tools.getByTitle("图片宽度 160 px").click();
  await tools.getByText("说明", { exact: true }).click();
  const caption = tools.getByLabel("图片说明");
  await caption.fill("未提交说明");
  // Hold focus past BubbleMenu's delayed selection update before cancelling.
  await page.waitForTimeout(150);
  assert(await caption.evaluate(el => el === document.activeElement));
  await press("Escape");
  await eventually(()=>rich.evaluate(el=>el===document.activeElement),"caption Escape restores focus");
  assert(!read().includes("未提交说明"));
  await tools.getByText("说明", { exact: true }).click();
  await tools.getByLabel("图片说明").fill("流程原型");
  await tools.getByText("确定").click();
  await eventually(() => read().includes("![流程原型|160](assets/"), "image size caption");
  assert.equal(
    fs.readdirSync(path.join(vault, "assets")).filter((x) => x.endsWith("会议 截图(1).png")).length,
    2,
  );
  assert.doesNotMatch(read(), /blob:|data:image|\/api\/assets/);
  await saved();
  await btn("源码").click();
  await page.locator(".cm-editor").waitFor();
  await btn("富块").click();
  await eventually(loaded, "mode roundtrip");
  await page.reload();
  await open();
  await eventually(loaded, "attachment reload");
  assert.equal(await imgs.first().getAttribute("width"), "160");
  assert.equal(await imgs.first().getAttribute("alt"), "流程原型");
  assert.equal(Number(await split.getAttribute("aria-valuenow")), ratio);
  assert.equal(await rich.locator("tr").count(), 3);
  assert.equal(await rich.locator("td br:not(.ProseMirror-trailingBreak)").count(), 1);
  await rich.locator("a").filter({ hasText: "项目 计划(1).txt" }).click();
  await page.getByRole("link", { name: "另存附件" }).waitFor();
  const bytes = await page
    .getByRole("link", { name: "另存附件" })
    .evaluate(async (el) => (await fetch(el.href)).text());
  assert.equal(bytes, "project");
  await btn("关闭预览").click();
  await rich.locator("a").filter({ hasText: "录音.wav" }).click();
  await eventually(
    async () =>
      page
        .locator("dialog audio")
        .evaluate((audio) => Number.isFinite(audio.duration) && audio.duration > 0),
    "audio loaded",
  );
  await btn("关闭预览").click();
  console.log(
    "PASS persistent images, caption and width, unique names, file preview, source and reload",
    desktop ? "desktop" : "web",
  );
};
