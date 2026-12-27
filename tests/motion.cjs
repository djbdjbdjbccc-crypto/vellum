const assert = require("node:assert/strict");
const path = require("node:path");
module.exports = async ({ page, btn, rich, read, root, eventually, desktop }) => {
  // WebView2 can expose the initial blank page before app navigation commits.
  await page.locator(".tree-label").filter({ hasText: "测试页面" }).first().click();
  const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  console.log("Motion fixture", root, await page.evaluate(() => innerWidth), { reduced });
  const press = (key) => page.keyboard.press(key);
  await rich.press("Control+End");
  if (!desktop) {
    const session = await page.context().newCDPSession(page);
    for (const text of ["bi", "biji", "笔记"])
      await session.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await session.send("Input.insertText", { text: "笔记" });
    await session.detach();
  }
  await page.keyboard.insertText("项目进度已核对");
  await eventually(() => read().includes("项目进度已核对"), "direct typing");
  if (!desktop) assert(read().includes("笔记项目进度已核对") && !read().includes("biji"));
  const expand = page.locator(".tree-expand[aria-expanded=false]").first();
  const dir = (await expand.getAttribute("aria-label")).slice(2);
  await expand.click();
  await btn("收起" + dir).click();
  await btn("展开" + dir).waitFor();
  await press("Control+k");
  const search = page.getByLabel("搜索笔记与命令");
  await search.waitFor();
  await page.locator(".search-feedback").waitFor({ state: "hidden" });
  const selected = page.locator(".vellum-modal [data-selected=true]");
  const initial = await selected.innerText();
  await search.press("ArrowDown");
  await selected.locator(".sliding-highlight").waitFor();
  assert.notEqual(await selected.innerText(), initial);
  await search.press("ArrowUp");
  assert.equal(await selected.innerText(), initial);
  await page.screenshot({ path: path.join(root, "palette.png") });
  await press("Escape");
  await page.evaluate(() => {
    for (const node of document.querySelectorAll("[data-exiting]")) {
      if (!node.inert || getComputedStyle(node).pointerEvents !== "none")
        throw Error("exit captures input");
    }
  });
  await press("Control+k");
  await search.waitFor();
  await press("Escape");
  await search.waitFor({ state: "detached" });
  for (const opener of [
    page.getByTitle(/一键格式转换/),
    page.getByTitle(/MCP 编程软件/),
    page.getByTitle("回收站", { exact: true }),
  ]) {
    await opener.click();
    await page.locator(".vellum-modal").waitFor();
    await press("Escape");
    await page.locator(".vellum-modal").waitFor({ state: "detached" });
  }
  console.log("PASS typing, tree, Ctrl+K arrows, interrupt exit, three lazy modals");
  await page.locator(".tree-label").filter({ hasText: "计算机网络" }).first().click();
  await btn("思维导图").click();
  const km = page.locator(".km");
  const g = km.locator(".km-svg > g").first();
  await g.waitFor();
  const transform = () => g.getAttribute("transform");
  await eventually(async () => !!(await transform()), "fit map");
  const zoom = km.getByTitle("放大", { exact: true });
  const start = await transform();
  await zoom.click();
  await eventually(async () => (await transform()) !== start, "zoom in");
  await g.evaluate((el) =>
    el.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: 420,
        clientY: 360,
        deltaY: 12,
      }),
    ),
  );
  const stopped = await transform();
  await page.waitForTimeout(240);
  assert.equal(await transform(), stopped, "wheel overrides camera");
  await km.getByTitle("适应画布").click();
  await eventually(async () => (await transform()) === start, "fit again");
  const count = await zoom.evaluate(async (button) => {
    const camera = document.querySelector(".km-svg>g");
    let frames = 0;
    const watch = new MutationObserver(() => frames++);
    watch.observe(camera, { attributes: true, attributeFilter: ["transform"] });
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    watch.disconnect();
    return frames;
  });
  assert(reduced ? count === 1 : count > 1, "zoom frames: " + count);
  await km.getByTitle("缩小", { exact: true }).click();
  const input = km.getByPlaceholder(/搜索主题/);
  await input.fill("三次握手");
  await input.press("Enter");
  await eventually(
    () =>
      km.locator('[data-node][aria-label="三次握手"]').evaluate((node) => {
        const point = node.getScreenCTM(),
          b = node.ownerSVGElement.getBoundingClientRect();
        const rect = node.querySelector("rect").getBoundingClientRect();
        const visible = [rect.left + 8, rect.right - 8].every((x) =>
          node.contains(document.elementFromPoint(x, point.f)),
        );
        return (
          visible &&
          Math.abs(point.e - b.x - b.width / 2) < 2 &&
          Math.abs(point.f - b.y - b.height / 2) < 2
        );
      }),
    "search centered",
  );
  await page.screenshot({ path: path.join(root, "center.png") });
  console.log("PASS zoom, wheel interrupt, fit, search centered, camera mutations", count);
};
