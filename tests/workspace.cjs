// Run after npm run build and cargo build --bins. Requires Playwright and Edge.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const desktop = process.argv.includes("--desktop");
const narrow = process.argv.includes("--narrow");
const reduce = process.argv.includes("--reduce");
const realCourse = process.argv.includes("--real-course");
const realCourseTempBase = (() => {
  const repoRoot = path.resolve(__dirname, "..");
  const drive = path.parse(repoRoot).root;
  const candidates = [];
  if (process.env.VELLUM_BUILD_ROOT && process.env.VELLUM_BUILD_ROOT.trim()) {
    candidates.push(path.join(path.resolve(process.env.VELLUM_BUILD_ROOT.trim()), "tmp"));
  }
  if (process.platform === "win32" && drive) {
    candidates.push(path.join(drive, "vellum-build", "tmp"));
  }
  candidates.push(path.join(repoRoot, "target", ".vellum-tmp"));
  candidates.push(require("node:os").tmpdir());
  for (const base of candidates) {
    try {
      fs.mkdirSync(base, { recursive: true });
      fs.accessSync(base, fs.constants.W_OK);
      return base;
    } catch {}
  }
  return require("node:os").tmpdir();
})();
const testParent = realCourse ? realCourseTempBase : path.resolve("target");
fs.mkdirSync(testParent, { recursive: true });
const root = fs.mkdtempSync(path.join(testParent,"vellum-qa-"));
process.env.VELLUM_AI_CONFIG = path.join(root, "ai_config.json");
const vault = path.join(root, "vault");
const navigation=process.argv.includes("--navigation");
if(navigation)fs.mkdirSync(vault);
else
fs.cpSync("sample-vault", vault, {
  recursive: true,
  filter: (p) => !p.includes(".vellum") && !p.includes("exports"),
});
const file = path.join(vault, "欢迎使用 Vellum.md");
const sample = [
  "---",
  "id: fixture",
  "title: 测试页面",
  "status: 进行中",
  "---",
  "",
  "# 验收",
  "",
  "- [ ] ",
  "  - [x] 子任务",
  "",
  "<!-- vellum:columns -->",
  "",
  "左边",
  "",
  "<!-- vellum:next -->",
  "",
  "右边",
  "",
  "<!-- vellum:end -->",
  "",
  "<details>",
  "<summary>展开查看</summary>",
  "",
  "内容",
  "",
  "</details>",
  "",
  "| 页面 | 说明 |",
  "| --- | --- |",
  "| [[目标|名称]] | a\\|b |",
  "",
  "最后一段",
  "",
].join("\n");
if(!navigation)fs.writeFileSync(file, process.argv.includes("--find") ?
  "---\nid: fixture\ntitle: 测试页面\nstatus: 项目\n---\n\n# 项目周报\n\n**项目**进展，Vellum vellum。\n\n- [ ] 项目验收\n\n路径 a.b 与 axb\n\n" +
  Array.from({length:60}, (_, i) => "说明第" + i + "行").join("\n\n") + "\n\n项目完成\n" :
  process.argv.includes("--blocks") ? [
  "---","title: 项目会议纪要","---","",
  "## 交付计划","","确认发布窗口","","收集设计反馈","","更新项目文档","",
  "<!-- vellum:columns -->","","### 本周","","- [x] 完成原型","","<!-- vellum:next -->","","### 下周","","- [ ] 评审方案","","<!-- vellum:end -->","",
  "| 里程碑 | 负责人 |","| --- | --- |","| 初稿 | 林工 |","","会议附件",""
].join("\n") : sample);
if(!navigation)fs.writeFileSync(
  path.join(vault, "项目面板.md"),
  [
    "# 项目面板",
    "",
    "\x60\x60\x60database-embed",
    "path: 研发路线图/_database.json",
    "view: board",
    "\x60\x60\x60",
    "",
    "$$",
    "x^2",
    "$$",
    "",
    "```mermaid",
    "flowchart LR",
    "A --> B",
    "```",
    "",
  ].join("\n"),
);
const read = () => fs.readFileSync(file, "utf8");
if (process.argv.includes("--links")) require("./links.cjs").setup(vault,file);
if (process.argv.includes("--database")) require("./database.cjs").setup(vault);
if (process.argv.includes("--knowledge") || process.argv.includes("--motion")) {
  fs.writeFileSync(path.join(vault,"计算机网络.md"),[
    "---","title: 计算机网络","---","","# 计算机网络","## 传输层",
    "- TCP：可靠传输 #期末","  - 三次握手","  - 流量控制","- UDP：无连接",
    "## 网络层","- IP 协议","- 路由选择","## 应用层","- 域名解析 #期末","- [[邮件协议]]",
  ].join("\r\n"));
  fs.writeFileSync(path.join(vault,"邮件协议.md"),"## 应用层\n- SMTP：发送邮件 #期末");
}
if(process.argv.includes("--session")){
  for(const name of ["项目纪要", "交付清单", "评审记录"])
    fs.writeFileSync(path.join(vault, name+".md"),"# "+name+"\n\n"+Array.from({length:120},(_,i)=>"进度说明"+i).join("\n\n"));
}
if(process.argv.includes("--comfort")){
  fs.writeFileSync(path.join(vault,"项目讨论.md"),"# 版本目标\n\n"+Array.from({length:95},(_,i)=>"## 第"+i+"节\n\n确认发布计划与交付范围，**负责人**负责跟进。").join("\n\n"));
}
async function eventually(test, desc) {
  for (let i = 0; i < 70; i++) {
    try {
      if (await test()) return;
    } catch {}
    await delay(150);
  }
  throw Error("Timeout: " + desc);
}
async function run() {
  const port = await require("./free-port.cjs")(),
  url = "http://127.0.0.1:" + port;
  let browser, page;
  const errors = [];
  const binary = require("./resolve-binaries.cjs").resolveCandidateBinary(desktop ? "desktop" : "server");
  const child = spawn(binary, [], {
    windowsHide: true,
    env: {
      ...process.env,
      VELLUM_VAULT: vault,
      VELLUM_PORT: String(port),
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1",
    },
  });
  child.stderr.on("data", (s) => console.log(String(s).slice(-400)));
  child.stdout.resume();
  try {
    if (desktop) {
      await eventually(
        async () => child.exitCode === null && (await fetch(url + "/json/version")).ok,
        "webview",
      );
      browser = await chromium.connectOverCDP(url);
      await eventually(() => browser.contexts()[0]?.pages().length, "desktop window");
      page = browser.contexts()[0].pages()[0];
      if (narrow || reduce) {
        const cdp = await page.context().newCDPSession(page);
        if (narrow) await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 900, height: 900, deviceScaleFactor: 1, mobile: false,
        });
        if (reduce) await cdp.send("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-reduced-motion", value: "reduce" }],
        });
      }
    } else {
      await eventually(
        async () =>
          child.exitCode === null &&
          (await (await fetch(url + "/api/vault/info")).json()).root_path.endsWith(
            path.basename(root) + "\\vault",
          ),
        "isolated server",
      );
      browser = await chromium.launch({ channel: "msedge", headless: true });
      page = await browser.newPage({
        viewport: { width: narrow ? 900 : 1500, height: 900 },
        reducedMotion: reduce ? "reduce" : "no-preference",
      });
    }
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.setDefaultTimeout(6000);
    if (!desktop) await page.goto(url);
    // WebView2 may first expose about:blank over CDP. A fixture that reloads
    // that page can cancel the app's real navigation before the UI is ready.
    await page.locator(".vellum-sidebar").waitFor({ timeout: 15000 });
    assert.equal(await page.title(), "Vellum");
    if (narrow || reduce) {
      const actual = await page.evaluate(() => ({
        width: innerWidth,
        reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      }));
      if (narrow) assert.equal(actual.width, 900);
      if (reduce) assert.equal(actual.reduced, true);
      console.log("PASS viewport and motion preferences", desktop ? "desktop" : "web", actual);
    }
    const title = page.getByPlaceholder("无标题页面").first();
    const rich = page.locator(".tiptap").first();
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    if(process.argv.includes("--after-study")){
      await btn("学习中心").click();
      await page.locator(".study").waitFor();
      await page.locator(".vellum-tab.active .vellum-tab-close").click();
      await page.locator(".study").waitFor({state:"detached"});
      console.log("PASS closed study before workspace task",root);
    }
    if(process.argv.includes("--session")){
      await require("./session.cjs")({page,btn,rich,root,vault,eventually,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes("--find")){
      await require("./page-find.cjs")({page,btn,rich,root,title,file,eventually,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes("--import")){
      await require("./import.cjs")({page,root,vault,eventually,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes("--polish")){
      await require("./polish.cjs")({page,btn,rich,root,vault,eventually,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes("--isolation")){
      await require("./isolation.cjs")({page,btn,rich,root,vault,eventually,url,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes("--comfort")){
      await require("./comfort.cjs")({page,btn,rich,root,vault,eventually,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(process.argv.includes("--motion")){
      await require("./motion.cjs")({page,btn,rich,read,root,eventually,desktop});
      assert.deepEqual(errors,[]);
      return;
    }
    if(navigation){
      await require("./navigation.cjs")({page,btn,rich,title,vault,root,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--links")) {
      await require("./links.cjs").run({page,btn,rich,title,read,vault,root,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--database")) {
      await require("./database.cjs").run({ page, btn, vault, root, eventually, desktop });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--blocks")) {
      await require("./blocks.cjs")({page,btn,rich,title,read,file,vault,root,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--writing")) {
      await require("./writing.cjs")({page,btn,rich,title,read,file,root,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    if(realCourse){
      await require("./real-course.cjs")({page,btn,root,vault,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--knowledge")) {
      await require("./knowledge.cjs")({page,btn,root,vault,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--study")) {
      await require("./study.cjs")({page,btn,root,vault,eventually,desktop});
      assert.deepEqual(errors, []);
      return;
    }
    await page.getByText("测试页面", { exact: true }).first().click();
    await eventually(async () => (await title.inputValue()) === "测试页面", "open note");
    assert.equal(await title.inputValue(), "测试页面");
    await rich.locator("[data-columns]").waitFor();
    assert.equal(await rich.locator("[data-column]").count(), 2);
    await rich.locator("summary").click();
    await rich.getByText("内容", { exact: true }).waitFor();
    await title.fill("新的标题");
    await rich.press("Control+End");
    await page.keyboard.insertText("，快速输入正文");
    await btn("源码").click();
    await page.locator(".cm-editor").waitFor();
    const saved = read();

    for (const part of [
      "新的标题",
      "快速输入正文",
      "展开查看",
      "子任务",
      "[[目标\\|名称]]",
      "a\\|b",
      "vellum:columns",
      "vellum:next",
      "vellum:end",
    ])
      assert.ok(saved.includes(part), part);
    await btn("富块").click();
    await rich.waitFor();
    console.log("PASS title, body, task, toggle, table, columns, source switch");
    await rich.press("Control+End");
    await page.keyboard.insertText("，新的文本");
    fs.writeFileSync(file, read().replace("status: 进行中", "status: 已完成"));
    await eventually(
      () => read().includes("新的文本") && read().includes("status: 已完成"),
      "independent edits",
    );
    await rich.press("Control+End");
    await page.keyboard.insertText("，本地修改");
    fs.writeFileSync(file, read().replace("新的文本", "外部修改"));
    await btn("对比版本").click();
    assert.ok(read().includes("外部修改") && !read().includes("本地修改"));
    await btn("保留磁盘版本").click();
    await eventually(async () => (await rich.innerText()).includes("外部修改"), "choose disk");
    console.log("PASS external merge and conflict resolution");
    await page.getByTitle("向右分屏对比编辑").first().click();
    await eventually(async () => (await page.locator(".tiptap").count()) === 2, "split");
    await title.fill("双栏同步");
    await eventually(
      async () => (await page.getByPlaceholder("无标题页面").last().inputValue()) === "双栏同步",
      "shared draft",
    );
    await page.getByTitle("关闭此分屏").last().click();
    await eventually(() => read().includes("双栏同步"), "saved after closing split");
    await eventually(async () => await page.locator(".vellum-pane").count() === 1, "close split while title is saving");
    await rich.locator("h1").first().click({ button: "right" });
    await btn("创建副本 Ctrl+D").click();
    await eventually(async () => (await rich.locator("h1").count()) === 2, "duplicate");
    await rich.press("Control+z");
    await eventually(async () => (await rich.locator("h1").count()) === 1, "undo");
    await rich.press("Control+y");
    await eventually(async () => (await rich.locator("h1").count()) === 2, "redo");
    await rich.press("Control+z");
    console.log("PASS shared draft, block menu, duplicate and undo/redo");
    await rich.locator("h1").first().hover();
    await page
      .locator(".block-grip>button")
      .first()
      .dragTo(rich.getByText("右边", { exact: true }), { targetPosition: { x: 12, y: 3 } });
    await eventually(
      async () => (await rich.locator("[data-column] h1").count()) === 1,
      "drag heading into column",
    );
    await rich.press("Control+z");
    await eventually(async () => (await rich.locator(":scope > h1").count()) === 1, "undo drag");
    await rich.press("Control+End");
    await page.keyboard.insertText("，重启恢复草稿");
    await page.reload();
    await page.getByText("双栏同步", { exact: true }).first().click();
    await btn("对比版本").click();
    assert.ok((await page.locator(".compare-draft textarea").last().inputValue()).includes("重启恢复草稿"));
    await btn("保存右侧内容").click();
    await eventually(() => read().includes("重启恢复草稿"), "recovered");
    console.log("PASS drag into columns, undo, reload and recover draft");
    await page.getByText("研发路线图", { exact: true }).first().click();
    await btn("进度看板").click();
    await btn("视图设置").click();
    await btn("＋ 筛选").click();
    await page.getByLabel("筛选字段").selectOption("status");
    await page.getByPlaceholder("筛选值").fill("进行中");
    await btn("保存视图").click();
    const db = path.join(vault, "研发路线图", "_database.json");
    await eventually(
      () => JSON.parse(fs.readFileSync(db)).views.find((v) => v.id === "board").filters.length === 1,
      "filter",
    );
    await page.reload();
    await page.getByText("研发路线图", { exact: true }).first().click();
    await btn("进度看板").click();
    await page
      .getByText(/目录库 · 1 条/)
      .first()
      .waitFor();
    await page.getByText("项目面板", { exact: true }).first().click();
    await page
      .locator(".vellum-editor-wrap")
      .getByText(/目录库 · 1 条/)
      .first()
      .waitFor();
    await page.locator(".katex").first().waitFor();
    await page.locator("svg[id^=mmd_]").first().waitFor({timeout:12000});
    await page
      .getByTitle(/切换[深浅]色主题/)
      .first()
      .click();
    await page.locator('[data-group="进行中"] [draggable="true"]').first().click();
    console.log("PASS embedded filtered board, math and theme");
    const peekTitle = page.getByPlaceholder("无标题页面").nth(1);
    await peekTitle.waitFor();
    await peekTitle.fill("看板测试");
    await page.locator(".tiptap").nth(1).press("Control+End");
    await page.keyboard.insertText("来自侧栏");
    await eventually(
      () =>
        fs
          .readFileSync(path.join(vault, "研发路线图", "纯 Rust 多维数据库与公式引擎.md"), "utf8")
          .includes("来自侧栏"),
      "peek edit",
    );
    await page.getByTitle("切换为居中弹窗 (Center Peek)").click();
    await page
      .getByText(/Center Peek · /)
      .first()
      .waitFor();
    await page.reload();
    await page.getByText("研发路线图", { exact: true }).first().click();
    await btn("进度看板").click();
    // Begin the drag before scrolling to reveal columns outside the viewport.
    const card = page.locator('[data-group="进行中"] [draggable="true"]').first();
    await card.hover();
    await page.mouse.down();
    const box = await card.boundingBox();
    await page.mouse.move(box.x + 15, box.y + 12, { steps: 6 });
    const target = page.locator('[data-group=""]').first();
    await target.scrollIntoViewIfNeeded();
    const end = await target.boundingBox();
    await page.mouse.move(end.x + 25, end.y + 16, { steps: 8 });
    await page.mouse.move(end.x + 30, end.y + 17);
    await page.mouse.up();
    await eventually(
      () =>
        !fs
          .readFileSync(path.join(vault, "研发路线图", "纯 Rust 多维数据库与公式引擎.md"), "utf8")
          .includes("status:"),
      "clear board status",
    );
    console.log("PASS peek switch and empty group");
    await page.getByText("项目面板", { exact: true }).first().click();
    await btn("插入").click();
    await page.getByTitle("新建子页面", { exact: true }).first().click();
    await page.locator(".workspace-create").getByLabel("名称").fill("会议记录");
    await btn("创建子页面").click();
    const childFile = path.join(vault, "项目面板", "会议记录.md");
    await eventually(() => fs.existsSync(childFile), "child created");
    await eventually(async () => (await title.inputValue()) === "会议记录", "child active");
    await btn("插入").click();
    await page.getByTitle("插入笔记模板").first().click();
    await page
      .getByRole("button", { name: /会议纪要模板/ })
      .first()
      .click();
    await eventually(() => fs.readFileSync(childFile, "utf8").includes("议程与讨论"), "template stored");
    assert.ok(fs.existsSync(path.join(vault, "项目面板", "index.md")));
    console.log("PASS child creation, parent conversion and meeting template");
    if (!desktop) {
      const second = path.join(root, "second");
      fs.mkdirSync(second);
      const same = path.join(second, path.basename(file));
      fs.writeFileSync(same, read());
      const origin = await (await fetch(url + "/api/vault/info")).json();
      assert.ok(origin.root_path.endsWith(path.basename(root) + "\\vault"));
      const post = (route, data) =>
        fetch(url + "/api/" + route, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
      assert.ok((await post("vault/switch", { path: second })).ok);
      const result = await post("notes/save", {
        path: path.basename(file),
        base_raw: read(),
        body: "stale",
        vault_root: origin.root_path,
      });
      assert.equal(result.ok, false);
      assert.equal(fs.readFileSync(same, "utf8"), read());
      console.log("PASS stale writes rejected after vault switch");
    }
    assert.deepEqual(errors, []);
    console.log("PASS view persisted across reload, filter, peek edit", desktop ? "desktop" : "web");
  } catch (err) {
    console.log(
      root,
      await page
        ?.locator("body")
        .innerText({ timeout: 1500 })
        .then((s) => s.slice(-650))
        .catch(() => null),
    );
    await page?.screenshot({ path: path.join(root, "failure.png"), timeout: 2500 }).catch(() => {});
    throw err;
  } finally {
    await browser?.close();
    child.kill();
    if(realCourse && path.resolve(path.dirname(root))===path.resolve(testParent) &&
       /^vellum-qa-[a-zA-Z0-9]{6}$/.test(path.basename(root))){
      fs.rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:300});
    }
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
