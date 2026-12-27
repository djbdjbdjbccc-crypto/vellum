const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ page, btn, rich, root, vault, eventually }) => {
  const loc = (s) => page.locator(s).first();
  const press = (key) => page.keyboard.press(key);
  const gone = (l) => l.waitFor({ state: "hidden" });
  const tree = (name) => page.locator(".tree-label").filter({ hasText: name }).first();

  // Seed dedicated fixture notes for v0.1.12 polish checks
  const roundtrip = path.join(vault, "往返验收.md");
  const embedded = [
    "- 上级", "  - 下级", "    ```database-embed",
    "    path: 任务/_database.json", "    view: board", "    ```",
  ].join("\n");
  const example = ["````md", "```js", "- [ ] 代码里的例子", "```", "````"].join("\n");
  fs.writeFileSync(roundtrip, [embedded, example, "结尾"].join("\n\n") + "\n");
  fs.mkdirSync(path.join(vault, "归档项目"));
  fs.writeFileSync(path.join(vault, "归档项目", "项目草案.md"), "临时草稿内容\n");
  fs.writeFileSync(path.join(vault, "归档项目补充.md"), "保留收藏内容\n");
  fs.writeFileSync(
    path.join(vault, "待改名笔记.md"),
    "---\ntitle: 待改名笔记\n---\n\n# 待改名笔记\n\n- [ ] 完成发布前复核 📅 2026-12-25\n",
  );
  fs.writeFileSync(
    path.join(vault, "引用观察.md"),
    [
      "---",
      "title: 引用观察",
      "---",
      "",
      ...Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 段填充正文，用于将双链推近视口底部。`),
      "底部双链测试：[[待改名笔记]]",
      "",
    ].join("\n"),
  );

  await page.reload();
  await loc(".vellum-sidebar").waitFor();

  // Switch to dark theme to verify native dialogs in dark mode (zero browser prompt/confirm)
  await press("Alt+Shift+t");

  // 1. Alt+= / Alt+- font size clamping at 20px and 15px boundaries (no wrap-around)
  await tree("待改名笔记").click();
  await rich.getByText("完成发布前复核").waitFor();
  const fontSize = () => rich.evaluate((el) => getComputedStyle(el).fontSize);
  for (let i = 0; i < 5; i++) await press("Alt+Equal");
  assert.equal(await fontSize(), "20px");
  for (let i = 0; i < 6; i++) await press("Alt+Minus");
  assert.equal(await fontSize(), "15px");
  await press("Alt+Equal");
  assert.equal(await fontSize(), "16px");
  console.log("PASS font-size shortcut clamping at 15px and 20px");

  // 2. Native <dialog> Rename (with inline invalid-char validation + wikilink sync)
  await tree("待改名笔记").click({ button: "right" });
  await loc(".tree-menu").getByText("重命名").click();
  const actionDialog = loc("dialog.action-dialog");
  await actionDialog.waitFor();
  const nameInput = actionDialog.locator("input.vellum-input");
  await nameInput.fill("尚未提交");
  const box = await actionDialog.boundingBox();
  await page.mouse.click(box.x + 6, box.y + 36);
  assert.equal(await nameInput.inputValue(), "尚未提交", "padding is inside the dialog");
  const inputBox = await nameInput.boundingBox();
  await page.mouse.move(inputBox.x + 8, inputBox.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x - 10, box.y + 36, { steps: 6 });
  await page.mouse.up();
  assert.equal(await nameInput.inputValue(), "尚未提交", "dragging out keeps the dialog open");
  await page.mouse.click(box.x - 10, box.y + 36);
  await gone(actionDialog);
  await tree("待改名笔记").click({ button: "right" });
  await loc(".tree-menu").getByText("重命名").click();
  await nameInput.fill("非法/名称?");
  await nameInput.press("Enter");
  await actionDialog.locator('[role="alert"]').waitFor();
  await nameInput.fill("已改名笔记");
  await nameInput.press("Enter");
  await gone(actionDialog);
  await eventually(
    () =>
      fs.existsSync(path.join(vault, "已改名笔记.md")) &&
      fs.readFileSync(path.join(vault, "引用观察.md"), "utf8").includes("[[已改名笔记]]"),
    "native dialog rename + wikilink update",
  );
  console.log("PASS native dialog rename validation and wikilink sync");

  // 3. Hover preview viewport clamping near bottom/right edges
  await tree("引用观察").click();
  await rich.getByText("底部双链测试").waitFor();
  const wikiAnchor = rich.locator('a[data-wikilink="已改名笔记"]').first();
  await wikiAnchor.scrollIntoViewIfNeeded();
  await wikiAnchor.hover();
  const preview = loc(".vellum-hover-preview");
  await preview.waitFor();
  const bounds = await preview.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  assert.ok(bounds.left >= 0 && bounds.top >= 0, "hover preview top-left inside viewport");
  assert.ok(bounds.right <= bounds.vw && bounds.bottom <= bounds.vh, "hover preview bottom-right inside viewport");
  console.log("PASS wikilink hover preview viewport clamping");

  // 4. `/database` slash command picks real database & view via native <dialog> (even inside nested depth-2 list)
  await tree("已改名笔记").click();
  await rich.getByText("完成发布前复核").waitFor();
  await rich.press("Control+End");
  await press("Enter");
  await page.keyboard.insertText("- 外层列表");
  await press("Enter");
  await press("Tab");
  await page.keyboard.insertText("/database");
  await loc(".completion-list").getByText("嵌入多维数据库视图").click();
  await actionDialog.waitFor();
  await actionDialog.locator("select.vellum-input").selectOption("board");
  await actionDialog.locator('button[type="submit"]').click();
  await gone(actionDialog);
  await eventually(
    () =>
      fs.readFileSync(path.join(vault, "已改名笔记.md"), "utf8").includes("```database-embed") &&
      fs.readFileSync(path.join(vault, "已改名笔记.md"), "utf8").includes("view: board"),
    "real database embed inserted from nested list",
  );
  console.log("PASS /database picker inserted real database view from nested list");

  // 5. Global TasksView direct checkbox toggle write-back to Markdown (+ SVG check micro-polish)
  await page.getByTitle("全局任务").click();
  const taskCheckbox = page.getByRole("checkbox", { name: /完成任务：完成发布前复核/ });
  await taskCheckbox.waitFor();
  assert.equal(await taskCheckbox.locator("svg.vellum-task-check").count(), 1);
  await taskCheckbox.click();
  await eventually(
    () => fs.readFileSync(path.join(vault, "已改名笔记.md"), "utf8").includes("- [x] 完成发布前复核"),
    "global task checkbox wrote back - [x]",
  );
  await btn("全部任务").click();
  const checkedBox = page.getByRole("checkbox", { name: /标记为未完成：完成发布前复核/ });
  await checkedBox.waitFor();
  assert.equal(await checkedBox.getAttribute("aria-checked"), "true");
  assert.equal(await page.locator('.vellum-task-title[data-done="true"]').filter({ hasText: "完成发布前复核" }).count(), 1);
  console.log("PASS global TasksView SVG checkbox write-back");

  // 6. folder_note right-click menu offers inner folder/database/canvas creation
  await tree("架构设计").click({ button: "right" });
  const menu = loc(".tree-menu");
  await menu.waitFor();
  for (const item of ["新建子页面", "在此处新建文件夹", "在此处新建数据库", "在此处新建白板"]) {
    assert.equal(await menu.getByText(item, { exact: true }).count(), 1, "folder_note menu item " + item);
  }
  await press("Escape");
  await gone(menu);
  console.log("PASS folder_note right-click menu items");

  // 7. DatabaseView native <dialog> row creation + ValuesPicker Escape close
  await tree("研发路线图").click();
  await btn("新建记录").click();
  await actionDialog.waitFor();
  await actionDialog.locator("input.vellum-input").fill("打磨验收记录");
  await actionDialog.locator('button[type="submit"]').click();
  await gone(actionDialog);
  await eventually(
    () => fs.existsSync(path.join(vault, "研发路线图", "打磨验收记录.md")),
    "database row created via native dialog",
  );
  await loc(".vellum-side-peek").waitFor();
  await page.getByLabel("关闭预览").click();
  await gone(loc(".vellum-side-peek"));
  const multiEditBtn = page.locator('button[title^="编辑"][aria-expanded]').first();
  if ((await multiEditBtn.count()) > 0) {
    await multiEditBtn.click();
    assert.equal(await multiEditBtn.getAttribute("aria-expanded"), "true");
    await press("Escape");
    assert.equal(await multiEditBtn.getAttribute("aria-expanded"), "false");
  }
  const viewSettingsBtn = btn("视图设置");
  await viewSettingsBtn.click();
  assert.equal(await viewSettingsBtn.getAttribute("aria-expanded"), "true");
  const viewSettings = loc(".view-settings");
  await viewSettings.waitFor();
  await viewSettings.locator("input").first().focus();
  await press("Escape");
  assert.equal(await viewSettingsBtn.getAttribute("aria-expanded"), "false");
  console.log("PASS DatabaseView native dialog row creation and ViewSettings/ValuesPicker Escape close");

  // 8. CanvasView native <dialog> searchable note picker & group dialog
  await tree("产品架构白板").click();
  await btn("嵌入笔记").click();
  await actionDialog.waitFor();
  await actionDialog.locator("input.vellum-input").fill("已改名笔记");
  await actionDialog.locator('[role="option"]').first().click();
  await actionDialog.locator('button[type="submit"]').click();
  await gone(actionDialog);
  await eventually(
    () => fs.readFileSync(path.join(vault, "产品架构白板.canvas"), "utf8").includes("已改名笔记.md"),
    "canvas note card embedded via picker",
  );
  console.log("PASS CanvasView searchable note picker dialog");

  // 9. Native <dialog> Move to Trash + TrashModal restore & collision error toast
  await tree("已改名笔记").click({ button: "right" });
  await loc(".tree-menu").getByText("移至回收站").click();
  await actionDialog.waitFor();
  await actionDialog.getByRole("button", { name: "移至回收站", exact: true }).click();
  await gone(actionDialog);
  await eventually(() => !fs.existsSync(path.join(vault, "已改名笔记.md")), "moved to trash");

  // Create a conflicting file first to verify TrashModal error handling, then remove conflict and restore cleanly
  fs.writeFileSync(path.join(vault, "已改名笔记.md"), "临时占用冲突文件\n");
  await page.getByTitle("回收站", { exact: true }).click();
  const trashModal = page.getByRole("dialog", { name: "回收站" });
  await trashModal.waitFor();
  await trashModal.getByRole("button", { name: "恢复" }).first().click();
  await page.locator(".vellum-toast").filter({ hasText: /恢复失败/ }).first().waitFor();
  fs.unlinkSync(path.join(vault, "已改名笔记.md"));
  await trashModal.getByRole("button", { name: "恢复" }).first().click();
  await eventually(() => fs.existsSync(path.join(vault, "已改名笔记.md")), "restored from trash");
  await press("Escape");
  console.log("PASS native trash confirm, collision error toast, and clean restore", root);
  await gone(trashModal);

  for (const suffix of ["。", "。。"]) {
    await page.reload();
    await tree("往返验收").click();
    await rich.getByText("结尾").waitFor();
    await rich.press("Control+End");
    await page.keyboard.insertText("。");
    const body = () => fs.readFileSync(roundtrip, "utf8").replaceAll("\r\n", "\n");
    await eventually(() => body().includes("结尾" + suffix), "save after reload");
    assert.ok(body().includes(embedded), body());
    assert.ok(body().includes(example), body());
  }
  console.log("PASS nested database and long code fence survive two edit/reload cycles");

  await tree("归档项目补充").click();
  await rich.getByText("保留收藏内容").waitFor();
  await loc(".quick-bookmark").click();
  if (await btn("展开归档项目").count()) await btn("展开归档项目").click();
  await tree("项目草案").click();
  await rich.getByText("临时草稿内容").waitFor();
  await loc(".quick-bookmark").click();
  const bookmarks = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("vellum.bookmarks."));
    return JSON.parse(localStorage.getItem(key) || "[]");
  });
  assert.ok((await bookmarks()).includes("归档项目/项目草案.md"));
  await tree(/^归档项目$/).click({ button: "right" });
  await loc(".tree-menu").getByText("移至回收站").click();
  await actionDialog.getByRole("button", { name: "移至回收站", exact: true }).click();
  await gone(actionDialog);
  await eventually(async () => !(await bookmarks()).includes("归档项目/项目草案.md"), "prune subtree");
  await gone(page.locator(".vellum-sidebar").getByText("项目草案").first());
  await page.reload();
  await tree("归档项目补充").waitFor();
  assert.ok((await bookmarks()).includes("归档项目补充.md"));
  assert.equal(await page.locator(".vellum-sidebar").getByText("项目草案").count(), 0);
  console.log("PASS trash prunes descendant bookmarks and keeps sibling with same prefix");

  // 10. Folder restore collision protects both new conflicting folder and trashed folder, then restores cleanly
  fs.mkdirSync(path.join(vault, "归档项目"), { recursive: true });
  fs.writeFileSync(path.join(vault, "归档项目", "冲突新页.md"), "新建同名目录内容\n");
  await page.getByTitle("回收站", { exact: true }).click();
  await trashModal.waitFor();
  const folderRow = trashModal.locator("div").filter({ hasText: "归档项目" });
  await trashModal.getByRole("button", { name: "恢复" }).first().click();
  await page.locator(".vellum-toast").filter({ hasText: /恢复失败/ }).first().waitFor();
  assert.equal(
    fs.readFileSync(path.join(vault, "归档项目", "冲突新页.md"), "utf8"),
    "新建同名目录内容\n",
    "conflicting folder content must never be overwritten",
  );
  assert.equal(fs.existsSync(path.join(vault, "归档项目", "项目草案.md")), false);
  fs.rmSync(path.join(vault, "归档项目"), { recursive: true, force: true });
  await trashModal.getByRole("button", { name: "恢复" }).first().click();
  await eventually(
    () =>
      fs.existsSync(path.join(vault, "归档项目", "项目草案.md")) &&
      fs.readFileSync(path.join(vault, "归档项目", "项目草案.md"), "utf8").includes("临时草稿内容"),
    "folder and child note restored intact after conflict cleared",
  );
  await press("Escape");
  await gone(trashModal);
  void folderRow;
  console.log("PASS folder trash restore collision protection and intact subtree recovery");
};
