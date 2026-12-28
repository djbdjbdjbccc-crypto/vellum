const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
module.exports = async ({ page, btn, rich, root, vault, eventually, desktop }) => {
  const loc = (s) => page.locator(s).first(),
    press = (key) => page.keyboard.press(key),
    gone = (l) => l.waitFor({ state: "hidden" });
  const snap = (name) => page.screenshot({ path: path.join(root, name + ".png") });
  const tree = (name) => page.locator(".tree-label").filter({ hasText: name }).first();
  const menu = loc(".tree-menu"),
    dialog = loc(".workspace-create"),
    name = dialog.getByLabel("名称", { exact: true });
  const preview = loc(".create-location"),
    card = loc(".location-card");
  await loc(".tree-space").waitFor();
  console.log("Comfort", root, await page.evaluate(() => innerWidth));
  if (!desktop) await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await btn("知识库位置").click();
  assert((await card.innerText()).includes(vault));
  await btn("切换知识库").click();
  await page.getByText(/本地 Vault 目录切换/).waitFor();
  await press("Escape");
  await gone(loc(".vellum-modal"));
  const folder = tree("研发路线图");
  await folder.click({ button: "right" });
  await menu.getByText("在此处新建白板").click();
  await name.fill("架构");
  assert((await preview.innerText()).includes("研发路线图/架构.canvas"));
  await press("Escape");
  await gone(dialog);
  await folder.click({ button: "right" });
  await menu.waitFor();
  await press("Escape");
  await gone(menu);
  await loc(".tree-space").click({ button: "right" });
  await menu.waitFor();
  assert.equal(await menu.locator("button").count(), 4);
  await press("ArrowDown");
  await press("ArrowUp");
  await press("Enter");
  await name.waitFor();
  assert.match(await preview.innerText(), /<名称>\.md/);
  await name.fill("产品交付");
  assert((await preview.innerText()).includes(path.join(vault, "产品交付.md")));
  await press("Alt+n");
  await press("Control+/");
  assert.equal(await page.locator("dialog[open]").count(), 1);
  await name.press("Enter");
  await gone(dialog);
  await tree("产品交付").click({ button: "right" });
  await menu.getByText("新建子页面").click();
  await name.fill("讨论");
  await snap("create-child");
  assert.match(await preview.innerText(), /产品交付.md → 产品交付\/index.md/);
  const file = "产品交付/讨论.md";
  assert((await preview.innerText()).includes(path.join(vault, file)));
  await name.press("Enter");
  await gone(dialog);
  await eventually(
    () => fs.existsSync(path.join(vault, file)) && fs.existsSync(path.join(vault, "产品交付/index.md")),
    "files",
  );
  await btn("文件位置").click();
  assert((await card.innerText()).includes(path.join(vault, file)));
  assert.equal(await card.getByText("在文件夹中显示").count(), desktop ? 1 : 0);
  if (!desktop) {
    for (const [label, value] of [
      ["复制完整路径", path.join(vault, file)],
      ["复制库内路径", file],
    ]) {
      await btn(label).click();
      await eventually(
        async () => (await page.evaluate(() => navigator.clipboard.readText())) === value,
        "clipboard " + label,
      );
    }
  }
  await snap("file");
  await btn("在侧栏定位").click();
  await eventually(() => page.evaluate(() => document.activeElement.textContent === "讨论"), "reveal");
  console.log("PASS root menu, child, paths, reveal, vault switch panel");
  await press("Alt+n");
  await name.waitFor();
  await press("Escape");
  await gone(dialog);
  await press("Control+/");
  await loc(".shortcut-sheet").waitFor();
  await press("Escape");
  await gone(dialog);
  await tree("项目讨论").click();
  await rich.getByText("版本目标").waitFor();
  await press("Control+Shift+o");
  await loc(".heading-jump").waitFor();
  await press("Control+Shift+Backslash");
  await gone(loc(".heading-jump"));
  await press("Control+Backslash");
  await gone(loc(".vellum-sidebar"));
  await press("Control+Backslash");
  await loc(".vellum-sidebar").waitFor();
  const size = () => rich.evaluate((el) => getComputedStyle(el).fontSize);
  await press("Alt+Equal");
  assert.equal(await size(), "18px");
  await press("Alt+Minus");
  assert.equal(await size(), "16px");
  const theme = () => page.locator("html").getAttribute("data-theme");
  const initial = await theme();
  console.log("PASS sidebar, outline, text scale and shortcut sheet");
  await press("Alt+Shift+t");
  assert.notEqual(await theme(), initial);
  await page.getByTitle("更多页面操作").click();
  await page.getByTitle("行距（仅本机）").selectOption("airy");
  await press("Escape");
  assert((await rich.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))) > 32);
  const padding = (el) =>
    Math.round((parseFloat(getComputedStyle(el).paddingBottom) / innerHeight) * 100);
  assert.equal(await loc(".vellum-editor-inner").evaluate(padding), 40);
  await snap("reading");
  await press("Control+Shift+f");
  await loc("[data-writing=true]").waitFor();
  await press("Escape");
  await rich.locator("p").first().click();
  await press("Home");
  await press("Shift+ArrowRight");
  await press("Shift+ArrowRight");
  await loc(".reading-count").filter({ hasText: "已选" }).waitFor();
  await press("Control+Shift+k");
  await loc(".page-link-dialog").waitFor();
  await press("Escape");
  await gone(loc(".page-link-dialog"));
  await rich.press("ArrowRight");
  await rich.evaluate((el) =>
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "n", altKey: true, isComposing: true, bubbles: true }),
    ),
  );
  assert.equal(await dialog.count(), 0);
  const scroller = loc(".vellum-editor-wrap");
  await scroller.evaluate((el) => (el.scrollTop = 930));
  await page.waitForTimeout(100);
  await press("Alt+BracketLeft");
  await eventually(async () => (await loc(".location-trigger").innerText()) === file, "previous tab");
  await press("Alt+BracketRight");
  await rich.getByText("版本目标").waitFor();
  await eventually(
    async () => Math.abs((await scroller.evaluate((el) => el.scrollTop)) - 930) < 5,
    "restore scroll",
  );
  await btn("源码").click();
  await loc(".cm-content").waitFor();
  assert.equal(await loc(".cm-content").evaluate(padding), 40);
  await loc(".cm-line span").waitFor();
  const sourceScroll = loc(".cm-scroller");
  await sourceScroll.evaluate((el) => (el.scrollTop = 660));
  await page.waitForTimeout(150);
  const before = await sourceScroll.evaluate((el) => el.scrollTop);
  assert(before > 500);
  await press("Alt+BracketLeft");
  await gone(sourceScroll);
  await press("Alt+BracketRight");
  await sourceScroll.waitFor();
  await eventually(
    async () => Math.abs((await sourceScroll.evaluate((el) => el.scrollTop)) - before) < 15,
    "source scroll memory",
  );
  await sourceScroll.evaluate((el) => (el.scrollTop = 0));
  await loc(".vellum-toast").waitFor({ state: "hidden" });
  await snap("source");
  await press("Alt+Shift+t");
  await btn("富块").click();
  await press("Alt+w");
  await eventually(async () => (await loc(".location-trigger").innerText()) === file, "close tab");
  console.log(
    "PASS shortcuts, selection, IME guard, line spacing, source highlighting, 40vh, scroll memory",
  );
  await press("Control+,");
  await btn("MCP 连接").click();
  await btn("实时自检 MCP").click();
  await page.getByText(/search_notes 成功/).waitFor();
  for (const client of [
    "DeepSeek Harness",
    "Qoder",
    "WorkBuddy",
    "Cursor",
    "Claude Code CLI",
    "OpenAI Codex CLI",
    "VS Code (GitHub Copilot)",
    "Antigravity",
    "Gemini CLI",
  ]) {
    const select = page.getByLabel("MCP 客户端", { exact: true });
    await select.selectOption({ label: client });
    const pre = loc(".vellum-modal pre");
    const local = await pre.innerText();
    assert(local.includes("--vault") && local.includes("vellum-mcp"));
    if (client === "DeepSeek Harness") {
      assert.ok(local.includes("transport: stdio"));
      assert.equal(await page.getByRole("button", { name: "复制参数 2" }).count(), 1);
    }
    if (["Qoder", "WorkBuddy"].includes(client)) {
      assert.equal(JSON.parse(local).mcpServers.vellum.args[0], "--vault");
    }
    await page.getByRole("button", { name: "Streamable HTTP", exact: true }).last().click();
    await eventually(async () => (await pre.innerText()).includes("127.0.0.1"), "http " + client);
    const remote = await pre.innerText();
    assert.ok(!remote.includes("--vault"));
    if (client === "DeepSeek Harness") assert.ok(remote.includes("transport: streamable-http"));
    if (client === "WorkBuddy") assert.equal(JSON.parse(remote).mcpServers.vellum.type, "streamableHttp");
    if (client === "Qoder") assert.ok(JSON.parse(remote).mcpServers.vellum.url.endsWith("/mcp"));
  }
  await snap("mcp");
  await press("Escape");
  await gone(loc(".vellum-modal"));
  for (let i = 0; i < 6 && (await page.locator(".vellum-tab.active").count()); i++) {
    await press("Alt+w");
    await page.waitForTimeout(100);
  }
  await loc(".recent-notes").waitFor();
  await snap("recent");
  await loc(".recent-notes button").click();
  await rich.waitFor();
  console.log("PASS MCP self-check, nine client profiles, recent notes");
};
