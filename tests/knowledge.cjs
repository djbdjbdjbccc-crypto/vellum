const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
module.exports = async function ({ page, btn, root, vault, eventually, desktop }) {
  console.log(root);
  const km = page.locator(".km");
  const action = (name) => km.getByRole("button", { name, exact: true }).first();
  const node = (name) =>
    km.locator("[data-node]").filter({ has: page.locator("title").getByText(name, { exact: true }) });
  const topic = (name) => km.locator('[data-node][aria-label="' + name + '"]');
  const doc = path.join(vault, "计算机网络.md");
  const original = fs.readFileSync(doc, "utf8");
  await page.getByText("计算机网络", { exact: true }).first().click();
  await btn("思维导图").click();
  await topic("TCP").waitFor();
  await page.screenshot({ path: path.join(root, "map.png") });
  const marker = km.locator('[data-controls][aria-label="折叠TCP"]');
  await marker.click();
  await topic("三次握手").waitFor({ state: "hidden" });
  await km.locator('[data-controls][aria-label="展开TCP"]').click();
  await topic("三次握手").waitFor();
  const box = await topic("UDP").boundingBox();
  await page.mouse.move(box.x + 32, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 69, box.y + 23, { steps: 8 });
  await page.mouse.up();
  const dir = path.join(vault, ".vellum", "knowledge");
  const data = () =>
    JSON.parse(
      fs.readFileSync(
        path.join(
          dir,
          fs.readdirSync(dir).find((s) => s.startsWith("kb-")),
        ),
      ),
    );
  await eventually(
    () => Object.values(data().edits).some((e) => e.positions?.logic?.x > 0),
    "drag offset",
  );
  await topic("TCP").dblclick();
  await km.getByLabel("显示名").fill("传输控制协议");
  await km.getByLabel("我的批注").fill("复查握手过程");
  await action("保存节点").click();
  await topic("传输控制协议").waitFor();
  await action("关闭节点详情").click();
  await km.getByLabel("导图布局").selectOption("tree");
  await km.getByLabel("导图布局").selectOption("radial");
  await km.getByLabel("导图布局").selectOption("logic");
  if (!desktop) {
    for (const ext of ["svg", "png", "md"]) {
      const dl = page.waitForEvent("download");
      if (ext === "md") await action("大纲").click();
      else await km.getByLabel("导出图像").selectOption(ext);
      const saved = await dl;
      const data = fs.readFileSync(await saved.path());
      if (ext === "png") assert.equal(data.subarray(1, 4).toString(), "PNG");
      else assert.ok(data.toString().includes("传输控制协议"));
    }
  }
  await action("知识网络").click();
  await km.locator("path[stroke-dasharray]").first().waitFor();
  await action("知识总览").click();
  const search = km.getByPlaceholder(/搜索主题/);
  await search.fill("复查握手");
  await km.locator(".km-result").click();
  await action("定位原文").click();
  await page.locator(".cm-editor").waitFor();
  await eventually(
    () =>
      page
        .locator(".cm-activeLine")
        .first()
        .innerText()
        .then((t) => t.includes("可靠传输")),
    "source jump",
  );
  assert.equal(fs.readFileSync(doc, "utf8"), original);
  fs.writeFileSync(doc, original.replace("可靠传输", "可靠有序传输"));
  await btn("思维导图").click();
  await topic("传输控制协议").click();
  await km
    .locator(".km-origin")
    .getByText(/可靠有序传输/)
    .waitFor();
  await btn("知识库").click();
  await action("组合笔记").click();
  await km.getByLabel("知识库名称").fill("网络期末");
  for (const name of ["计算机网络.md", "邮件协议.md"])
    await km.getByLabel(name, { exact: true }).check();
  await action("构建知识库").click();
  await action("知识网络").click();
  await km.locator("path[stroke-dasharray]").first().waitFor();
  await page.screenshot({ path: path.join(root, "network.png") });
  await page.reload();
  await btn("知识库").click();
  await action("网络期末").waitFor();
  await km.locator(".km-record").filter({ hasText: "计算机网络" }).getByText("思维导图").click();
  await topic("传输控制协议").waitFor();
  console.log(
    "PASS note map, source jump, exports (Web), scopes, layout, knowledge network, restart",
    desktop ? "desktop" : "web",
  );
};
