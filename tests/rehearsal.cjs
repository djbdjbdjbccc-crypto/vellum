#!/usr/bin/env node
// Pre-Open-Source Release Rehearsal Suite
// Exercises Path B ordinary-user walkthrough, disk raw Markdown/YAML/_database.json verification,
// offline / zero-account / zero-AI / zero-Python degradation, Study Hub optional module disablement,
// keyboard / 900px narrow viewport / prefers-reduced-motion checks, external editor live sync +
// concurrent two-column conflict merge, and v0.1.15 synthetic vault upgrade -> backup/restore -> rollback.

const { chromium } = require("playwright");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { resolveAllCandidateBinaries } = require("./resolve-binaries.cjs");

const args = process.argv.slice(2);
const version = "v" + require("../package.json").version;
function readArg(flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return null;
  if (idx + 1 >= args.length) throw new Error(`Missing value after ${flag}`);
  return args[idx + 1];
}

const candidateBins = resolveAllCandidateBinaries(args);
const oldBinDirArg = readArg("--old-bin-dir") || path.resolve(__dirname, "..", "target", "Vellum-0.1.15-preview");
const oldDesktopExe = fs.existsSync(path.join(oldBinDirArg, "Vellum.exe"))
  ? path.join(oldBinDirArg, "Vellum.exe")
  : path.join(oldBinDirArg, "vellum-desktop.exe");
if (!fs.existsSync(oldDesktopExe)) {
  throw new Error(`Historical v0.1.15 rollback binary not found: ${oldDesktopExe}`);
}

const repoRoot = path.resolve(__dirname, "..");
const repoDriveRoot = path.parse(repoRoot).root;
const externalTempBase = (() => {
  const candidates = [];
  if (process.env.VELLUM_BUILD_ROOT?.trim()) {
    candidates.push(path.join(path.resolve(process.env.VELLUM_BUILD_ROOT.trim()), "tmp"));
  }
  if (process.platform === "win32" && repoDriveRoot) {
    candidates.push(path.join(repoDriveRoot, "vellum-build", "tmp"));
  }
  candidates.push(path.join(repoRoot, "target", ".vellum-tmp"));
  candidates.push(os.tmpdir());
  for (const base of candidates) {
    try {
      fs.mkdirSync(base, { recursive: true });
      fs.accessSync(base, fs.constants.W_OK);
      return base;
    } catch {}
  }
  return os.tmpdir();
})();
const rehearsalRoot = fs.mkdtempSync(path.join(externalTempBase, "Vellum 用户彩排 " + version + "-"));
const isolatedAiConfig = path.join(rehearsalRoot, "isolated_ai_config.json");

function stripPythonFromEnv(baseEnv) {
  const out = {};
  let pathKey = "PATH";
  for (const [k, v] of Object.entries(baseEnv)) {
    if (k.toUpperCase() === "PATH") {
      pathKey = k;
      const filtered = String(v || "")
        .split(path.delimiter)
        .filter((seg) => !/python|\.venv|uv[\\/]python/i.test(seg))
        .join(path.delimiter);
      out[k] = filtered;
    } else if (!/^PYTHON/i.test(k)) {
      out[k] = v;
    }
  }
  if (!(pathKey in out)) out.PATH = "";
  out.VELLUM_PYTHON = "none";
  out.VELLUM_AI_CONFIG = isolatedAiConfig;
  return out;
}

async function eventually(fn, desc, attempts = 80, stepMs = 150) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await delay(stepMs);
  }
  throw new Error(`Timeout waiting for ${desc}${lastErr ? ` (${lastErr.message || lastErr})` : ""}`);
}

async function killProcess(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {}
  await eventually(() => child.exitCode !== null, "process exit", 30, 100).catch(() => {});
}

async function launchDesktop(exePath, vaultDir, workDir, extraEnv = {}) {
  const cdpPort = await require("./free-port.cjs")();
  const cdpUrl = `http://127.0.0.1:${cdpPort}`;
  const wvDir = fs.mkdtempSync(path.join(rehearsalRoot, "wv-"));
  const child = spawn(exePath, [], {
    cwd: workDir,
    windowsHide: true,
    env: {
      ...extraEnv,
      VELLUM_VAULT: vaultDir,
      VELLUM_AI_CONFIG: isolatedAiConfig,
      WEBVIEW2_USER_DATA_FOLDER: wvDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-debugging-address=127.0.0.1`,
    },
  });
  child.stdout?.resume();
  child.stderr?.resume();

  await eventually(
    async () => child.exitCode === null && (await fetch(`${cdpUrl}/json/version`)).ok,
    `desktop WebView2 CDP (${path.basename(exePath)})`,
  );
  const browser = await chromium.connectOverCDP(cdpUrl);
  await eventually(() => browser.contexts()[0]?.pages().length > 0, "desktop page attached");
  const page = browser.contexts()[0].pages()[0];
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.setDefaultTimeout(8000);
  return { child, browser, page, pageErrors };
}

async function pillar1DesktopUserWalkthrough() {
  const userVault = path.join(rehearsalRoot, "我的项目空间 2026");
  fs.mkdirSync(userVault, { recursive: true });
  const extWorkDir = path.join(rehearsalRoot, "桌面启动目录 空白");
  fs.mkdirSync(extWorkDir, { recursive: true });

  const noPyEnv = stripPythonFromEnv(process.env);
  const { child, browser, page, pageErrors } = await launchDesktop(
    candidateBins.desktopExe,
    userVault,
    extWorkDir,
    noPyEnv,
  );

  try {
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    const titleInput = page.getByPlaceholder("无标题页面").first();
    const rich = page.locator(".tiptap").first();
    const readDisk = (rel) => fs.readFileSync(path.join(userVault, rel), "utf8");

    // 1. Empty vault onboarding visible without account / AI / Python / network
    await page.getByText("写下第一篇笔记").waitFor();
    assert.equal(await page.getByRole("button", { name: "学习中心", exact: true }).count(), 1);

    // 2. Open Settings via UI gear button -> disable Study Hub optional module & verify real no-Python degradation
    await page.getByTitle("设置").click();
    const settingsModal = page.locator(".vellum-modal").first();
    await settingsModal.getByText("工作空间设置").waitFor();

    await settingsModal.getByRole("button", { name: /核心与第三方插件/ }).click();
    const studyToggle = settingsModal
      .getByText("学习中心（课程整理与速复习）", { exact: true })
      .locator("xpath=../..")
      .locator('input[type="checkbox"]');
    assert.equal(await studyToggle.count(), 1);
    assert.equal(await studyToggle.isChecked(), true);
    await studyToggle.uncheck();
    assert.equal(await studyToggle.isChecked(), false);
    const aiToggle = settingsModal.getByText(/^AI 助手（/).locator("xpath=../..").locator("input");
    await aiToggle.uncheck();
    assert.equal(await aiToggle.isChecked(), false);

    await settingsModal.getByRole("button", { name: /知识库与索引/ }).click();
    await settingsModal.getByText(/未检测到 Python 3 · 可选扩展未启用/).waitFor();
    await settingsModal.locator(".vellum-icon-btn").first().click();
    await eventually(
      async () => (await page.getByRole("button", { name: "学习中心", exact: true }).count()) === 0,
      "Study Hub entry hidden after toggle off",
    );
    await settingsModal.waitFor({ state: "hidden" });
    await page.keyboard.press("Control+k");
    const palette = page.locator(".vellum-modal").filter({ has: page.getByLabel("搜索笔记与命令") });
    await palette.getByLabel("搜索笔记与命令").fill("AI 助手");
    await palette.getByText("未找到匹配的笔记或命令").waitFor();
    assert.equal(await palette.getByText(/打开 AI 助手/).count(), 0);
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden" });
    assert.equal(await page.locator('[data-panel="ai"]').count(), 0);
    console.log("PASS disabled AI command is absent from Ctrl+K");
    console.log("PASS [Pillar 1.1] Study Hub disabled cleanly & no-Python status reported accurately");

    // 3. Create target scheme page "架构方案" via UI
    const createDialog = page.locator("dialog.workspace-create");
    await btn("新建").click();
    await createDialog.waitFor();
    await createDialog.getByLabel("名称", { exact: true }).fill("架构方案");
    await createDialog.getByRole("button", { name: "创建笔记", exact: true }).click();
    await createDialog.waitFor({ state: "hidden" });
    await eventually(async () => (await titleInput.inputValue()) === "架构方案", "架构方案 active");
    await eventually(() => rich.evaluate((el) => el === document.activeElement), "架构方案 editor focus");
    await page.keyboard.insertText("采用本地 Markdown 原文加 SQLite FTS5 派生索引架构。");
    await eventually(
      () =>
        fs.existsSync(path.join(userVault, "架构方案.md")) &&
        readDisk("架构方案.md").includes("SQLite FTS5 派生索引架构"),
      "架构方案.md written to disk",
    );

    // 4. Create "产品发布计划" from "项目计划" template -> write meeting minutes & todo -> insert block & Undo (Ctrl+Z) -> wikilink [[架构方案]]
    await btn("新建").click();
    await createDialog.waitFor();
    await createDialog.getByLabel("名称", { exact: true }).fill("产品发布计划");
    await createDialog.getByRole("button", { name: "项目计划", exact: true }).click();
    await createDialog.getByRole("button", { name: "创建笔记", exact: true }).click();
    await createDialog.waitFor({ state: "hidden" });
    await eventually(async () => (await titleInput.inputValue()) === "产品发布计划", "产品发布计划 active");
    await rich.getByText("里程碑").waitFor();

    await rich.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("/");
    const slashMenu = page.getByRole("listbox", { name: "插入候选" });
    await slashMenu.waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("评审纪要");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("确认 Windows x64 便携包离线直启体验，关联技术设计：");
    await page.keyboard.insertText("[[架构方案");
    const linkOption = page.locator('.completion-list [aria-selected="true"]');
    await linkOption.waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("/todo");
    await slashMenu.getByText("待办任务清单 (To-do)").waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("完成发布包 SHA-256 校验清单");

    await eventually(() => {
      const raw = readDisk("产品发布计划.md");
      return (
        raw.includes("## 评审纪要") &&
        raw.includes("[[架构方案]]") &&
        raw.includes("- [ ] 完成发布包 SHA-256 校验清单")
      );
    }, "产品发布计划.md initial minutes & todo flushed to disk");

    // Wait >500ms ProseMirror history newGroupDelay so Undo targets only the newly inserted paragraph
    await delay(650);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("临时误输入待撤销段落");
    await rich.getByText("临时误输入待撤销段落").waitFor();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Control+z");
      if (!(await rich.innerText()).includes("临时误输入待撤销段落")) break;
    }
    assert.ok(!(await rich.innerText()).includes("临时误输入待撤销段落"), "Ctrl+Z undid mistyped paragraph");

    await eventually(() => {
      const raw = readDisk("产品发布计划.md");
      return (
        raw.includes("## 评审纪要") &&
        raw.includes("[[架构方案]]") &&
        raw.includes("- [ ] 完成发布包 SHA-256 校验清单") &&
        !raw.includes("临时误输入待撤销段落")
      );
    }, "产品发布计划.md raw Markdown verified on disk after Undo");
    console.log("PASS [Pillar 1.2] Template creation, slash block insert, Ctrl+Z undo, and [[架构方案]] verified on disk");

    // 5. Navigate via [[架构方案]] wikilink -> verify Backlinks & on-demand lazy-loaded Local Graph
    await rich.locator('a[data-wikilink="架构方案"]').first().click();
    await eventually(async () => (await titleInput.inputValue()) === "架构方案", "jumped to 架构方案");
    await btn("查看关联").click();
    const connections = page.locator(".page-connections");
    await connections.locator("strong").filter({ hasText: "产品发布计划" }).first().waitFor();
    await btn("查看关联图").click();
    await page.locator(".local-graph-info").waitFor();
    const graphChunkLoaded = await page.evaluate(() =>
      performance.getEntriesByType("resource").some((r) => /GraphView-.*\.js/i.test(r.name)),
    );
    assert.equal(graphChunkLoaded, true, "GraphView lazy chunk loaded on demand");
    console.log("PASS [Pillar 1.3] Bidirectional link navigation, backlinks, and on-demand Local Graph verified");

    // 6. Create Kanban Database "产品推进看板", add card in "进行中", drag to "已完成", verify disk YAML frontmatter
    await btn("新建").click();
    await createDialog.waitFor();
    await createDialog.getByRole("button", { name: "数据库", exact: true }).click();
    await createDialog.getByLabel("名称", { exact: true }).fill("产品推进看板");
    await createDialog.getByRole("button", { name: "创建数据库", exact: true }).click();
    await createDialog.waitFor({ state: "hidden" });
    await page.locator("h2").filter({ hasText: "产品推进看板" }).waitFor();
    assert.ok(fs.existsSync(path.join(userVault, "产品推进看板", "_database.json")));

    await btn("看板视图").click();
    const inProgressCol = page.locator('[data-group="进行中"]');
    const doneCol = page.locator('[data-group="已完成"]');
    await inProgressCol.waitFor();
    await inProgressCol.getByRole("button", { name: /添加卡片/ }).click();
    const actionDialog = page.locator("dialog.action-dialog").first();
    await actionDialog.waitFor();
    await actionDialog.locator("input.vellum-input").fill("桌面端彩排走查");
    await actionDialog.locator('button[type="submit"]').click();
    await actionDialog.waitFor({ state: "hidden" });

    const sidePeek = page.locator(".vellum-side-peek");
    await sidePeek.waitFor();
    await sidePeek.locator(".tiptap").click();
    await page.keyboard.insertText("关联主计划：[[产品发布计划]]");
    await eventually(
      () =>
        fs.existsSync(path.join(userVault, "产品推进看板", "桌面端彩排走查.md")) &&
        readDisk("产品推进看板/桌面端彩排走查.md").includes("status: 进行中") &&
        readDisk("产品推进看板/桌面端彩排走查.md").includes("[[产品发布计划]]"),
      "Kanban card written as local Markdown with YAML status: 进行中",
    );
    await page.getByLabel("关闭预览").click();
    await sidePeek.waitFor({ state: "hidden" });

    await inProgressCol.locator('[draggable="true"]').first().dragTo(doneCol);
    await eventually(
      () => readDisk("产品推进看板/桌面端彩排走查.md").includes("status: 已完成"),
      "Kanban drag updated YAML frontmatter to status: 已完成 on disk",
    );
    console.log("PASS [Pillar 1.4] Kanban board card creation, Side Peek wikilink, and drag status update verified on disk");

    // 7. Global Tasks view: check off "- [ ] 完成发布包 SHA-256 校验清单" and verify disk write-back
    await page.getByTitle("全局任务").click();
    const taskBox = page.getByRole("checkbox", { name: /完成任务：完成发布包 SHA-256 校验清单/ });
    await taskBox.waitFor();
    await taskBox.click();
    await eventually(
      () => readDisk("产品发布计划.md").includes("- [x] 完成发布包 SHA-256 校验清单"),
      "Global Tasks checkbox toggled - [x] on disk",
    );
    console.log("PASS [Pillar 1.5] Global Tasks checkbox write-back verified on disk");

    // 8. External editor live modification + concurrent conflict two-column protection
    await page.locator(".tree-label").filter({ hasText: "产品发布计划" }).first().click();
    await eventually(async () => (await titleInput.inputValue()) === "产品发布计划", "reopened 产品发布计划");
    await page.locator(".writing-status[data-state=saved]").first().waitFor();

    const planDiskPath = path.join(userVault, "产品发布计划.md");
    fs.writeFileSync(
      planDiskPath,
      readDisk("产品发布计划.md").trimEnd() + "\n\n## 外部编辑器补充\n\n由外部编辑器写入磁盘并自动同步。\n",
    );
    await eventually(
      async () => (await rich.innerText()).includes("由外部编辑器写入磁盘并自动同步。"),
      "external editor disk write live-reloaded in Vellum UI",
    );

    // Trigger genuine concurrent conflict: write to disk BEFORE Vellum's 400ms debounce save flushes
    const diskBeforeConflict = readDisk("产品发布计划.md");
    await rich.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("Vellum本地并发草稿段落");
    fs.writeFileSync(
      planDiskPath,
      diskBeforeConflict.replace(
        "由外部编辑器写入磁盘并自动同步。",
        "外部编辑器同时修改同一文件段落。",
      ),
    );

    await btn("对比版本").waitFor();
    await btn("对比版本").click();
    const compareSection = page.locator("section.compare-draft");
    await compareSection.waitFor();
    const diskTextarea = compareSection.locator("textarea").first();
    const localTextarea = compareSection.locator("textarea").last();
    await eventually(
      async () => (await diskTextarea.inputValue()).includes("外部编辑器同时修改同一文件段落。"),
      "conflict left column shows external disk version",
    );
    assert.ok(
      (await localTextarea.inputValue()).includes("Vellum本地并发草稿段落"),
      "conflict right column preserves local unsaved draft",
    );

    const mergedContent =
      (await diskTextarea.inputValue()).trimEnd() + "\n\nVellum本地并发草稿段落\n";
    await localTextarea.fill(mergedContent);
    await btn("保存右侧内容").click();
    await compareSection.waitFor({ state: "hidden" });
    await eventually(() => {
      const finalRaw = readDisk("产品发布计划.md");
      return (
        finalRaw.includes("外部编辑器同时修改同一文件段落。") &&
        finalRaw.includes("Vellum本地并发草稿段落")
      );
    }, "merged conflict saved both external and local edits to disk");
    console.log("PASS [Pillar 1.6] External editor live sync & concurrent two-column conflict resolution verified on disk");

    assert.deepEqual(pageErrors, [], "Zero uncaught page errors in Pillar 1");
    assert.equal(fs.existsSync(isolatedAiConfig), false, "No unrequested AI config written");
  } finally {
    try {
      await browser?.close();
    } catch {}
    await killProcess(child);
  }
}

async function pillar2NarrowKeyboardReducedMotionAndPython() {
  const vault = path.join(rehearsalRoot, "我的项目空间 2026");
  const port = await require("./free-port.cjs")();
  const baseUrl = `http://127.0.0.1:${port}`;
  const pyExe = process.env.PYTHON || "";

  // Launch standalone vellum-server.exe from externalTempBase (outside package & repo!)
  const server = spawn(candidateBins.server, [], {
    cwd: externalTempBase,
    windowsHide: true,
    env: {
      ...process.env,
      VELLUM_VAULT: vault,
      VELLUM_PORT: String(port),
      VELLUM_AI_CONFIG: isolatedAiConfig,
      ...(pyExe ? { VELLUM_PYTHON: pyExe } : {}),
    },
  });
  server.stdout?.resume();
  server.stderr?.resume();

  let browser;
  try {
    await eventually(
      async () => server.exitCode === null && (await fetch(`${baseUrl}/api/vault/info`)).ok,
      "standalone vellum-server.exe from external cwd",
    );

    browser = await chromium.launch({ channel: "msedge", headless: true });
    const page = await browser.newPage({
      viewport: { width: 900, height: 860 },
      reducedMotion: "reduce",
    });
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.setDefaultTimeout(8000);

    await page.goto(baseUrl);
    await page.locator(".vellum-rail").waitFor();
    await page.locator(".vellum-rail").click({ position: { x: 8, y: 8 } });

    // Disable Study Hub in this fresh browser profile via keyboard + Settings
    await page.keyboard.press("Control+Comma");
    const modal = page.locator(".vellum-modal").first();
    await modal.getByRole("button", { name: /核心与第三方插件/ }).click();
    const studyToggle = modal
      .getByText("学习中心（课程整理与速复习）", { exact: true })
      .locator("xpath=../..")
      .locator('input[type="checkbox"]');
    assert.equal(await studyToggle.count(), 1);
    await studyToggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await studyToggle.isChecked(), false);
    const aiToggle = modal.getByText(/^AI 助手（/).locator("xpath=../..").locator("input");
    await aiToggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await aiToggle.isChecked(), false);

    if (pyExe && fs.existsSync(pyExe)) {
      await modal.getByRole("button", { name: /知识库与索引/ }).click();
      await modal.getByText(/Python 3\.\d+.*已就绪/).waitFor();
      await modal.getByRole("button", { name: /一键体检/ }).click();
      await modal.getByText("健康评分", { exact: true }).waitFor();
      console.log("PASS [Pillar 2.1] Independent Python environment detected & vault health doctor executed");
    }

    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    assert.equal(await page.getByRole("button", { name: "学习中心", exact: true }).count(), 0);

    // Keyboard navigation: Ctrl+K Command Palette -> uniquely search "评审纪要" -> Enter opens 产品发布计划 -> Ctrl+/ Shortcuts sheet -> Escape
    await page.keyboard.press("Control+k");
    const searchInput = page.getByLabel("搜索笔记与命令");
    await searchInput.waitFor();
    await searchInput.fill("评审纪要");
    await page.locator(".vellum-modal").getByText("产品发布计划", { exact: true }).first().waitFor();
    await delay(150);
    await searchInput.press("Enter");
    await eventually(
      async () => (await page.getByPlaceholder("无标题页面").first().inputValue()) === "产品发布计划",
      "keyboard command palette opened 产品发布计划",
    );

    await page.keyboard.press("Control+Slash");
    const shortcutSheet = page.locator("dialog.shortcut-sheet");
    await shortcutSheet.waitFor();
    await page.keyboard.press("Escape");
    await shortcutSheet.waitFor({ state: "hidden" });

    // Check 900px narrow viewport layout & prefers-reduced-motion: reduce
    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    assert.equal(noHorizontalOverflow, true, "No horizontal overflow at 900px narrow viewport");

    await page.getByRole("button", { name: "格式", exact: true }).first().click();
    const zeroTransition = await page
      .locator(".tool-dropdown")
      .first()
      .evaluate((el) => getComputedStyle(el).transitionDuration === "0s");
    assert.equal(zeroTransition, true, "prefers-reduced-motion disables dropdown transition");
    await page.keyboard.press("Escape");

    assert.deepEqual(pageErrors, [], "Zero uncaught page errors in Pillar 2");
    console.log("PASS [Pillar 2.2] 900px narrow viewport, keyboard navigation, and reduced-motion verified after closing Study Hub");
  } finally {
    try {
      await browser?.close();
    } catch {}
    await killProcess(server);
  }
}

async function pillar3UpgradeBackupRestoreAndRollback() {
  const legacyVault = path.join(rehearsalRoot, "旧版兼容合成库 v0.1.15");
  fs.mkdirSync(path.join(legacyVault, "assets"), { recursive: true });
  fs.mkdirSync(path.join(legacyVault, "交付项目"), { recursive: true });
  fs.mkdirSync(path.join(legacyVault, "开发任务"), { recursive: true });
  fs.mkdirSync(path.join(legacyVault, ".vellum", "snippets"), { recursive: true });
  fs.mkdirSync(path.join(legacyVault, ".vellum", "history"), { recursive: true });

  // Seed v0.1.15-compatible synthetic vault: Markdown, paragraph wikilink, SVG attachment, relational DBs, Canvas, CSS snippet
  fs.writeFileSync(
    path.join(legacyVault, "assets", "diagram.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#4f46e5"/></svg>',
  );
  fs.writeFileSync(
    path.join(legacyVault, "技术底座.md"),
    "---\ntitle: 技术底座\n---\n\n## 存储契约\n\n所有笔记正文直接落盘为 UTF-8 Markdown。 ^v-contract01\n",
  );
  fs.writeFileSync(
    path.join(legacyVault, "欢迎使用.md"),
    [
      "---",
      "title: 欢迎使用",
      "---",
      "",
      "关联设计：[[技术底座]] 与段落引用 [[技术底座#^v-contract01|存储契约原文]]",
      "",
      "![架构示意图](assets/diagram.svg)",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(legacyVault, "架构白板.canvas"),
    JSON.stringify(
      {
        nodes: [
          {
            id: "node-1",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 110,
            text: "### 升级与回退白板节点",
          },
        ],
        edges: [],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(legacyVault, "交付项目", "_database.json"),
    JSON.stringify(
      {
        id: "交付项目",
        name: "交付项目",
        columns: [
          { id: "title", name: "标题", col_type: "title" },
          {
            id: "tasks",
            name: "关联任务",
            col_type: "relation",
            relation_target: "开发任务/_database.json",
            relation_reverse_column: "project",
          },
          {
            id: "total_hours",
            name: "总工时",
            col_type: "rollup",
            rollup_relation: "tasks",
            rollup_property: "hours",
            rollup_aggregation: "sum",
          },
          {
            id: "budget",
            name: "预算评估",
            col_type: "formula",
            formula: 'prop("总工时") * 100',
          },
        ],
        views: [{ id: "table", name: "全部项目", view_type: "table" }],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(legacyVault, "开发任务", "_database.json"),
    JSON.stringify(
      {
        id: "开发任务",
        name: "开发任务",
        columns: [
          { id: "title", name: "标题", col_type: "title" },
          { id: "hours", name: "工时", col_type: "number" },
          {
            id: "project",
            name: "所属项目",
            col_type: "relation",
            relation_target: "交付项目/_database.json",
            relation_reverse_column: "tasks",
          },
        ],
        views: [{ id: "table", name: "全部任务", view_type: "table" }],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(legacyVault, "交付项目", "p1.md"),
    "---\ntitle: 开源发布筹备\ntasks:\n  - 开发任务/t1.md\n  - 开发任务/t2.md\n---\n\n项目主页正文\n",
  );
  fs.writeFileSync(
    path.join(legacyVault, "开发任务", "t1.md"),
    "---\ntitle: 构建流水线\nhours: 2\nproject:\n  - 交付项目/p1.md\n---\n\n任务一\n",
  );
  fs.writeFileSync(
    path.join(legacyVault, "开发任务", "t2.md"),
    "---\ntitle: 备份恢复演练\nhours: 3\nproject:\n  - 交付项目/p1.md\n---\n\n任务二\n",
  );
  fs.writeFileSync(
    path.join(legacyVault, ".vellum", "snippets", "editorial.css"),
    "/* synthetic snippet */\n.tiptap { letter-spacing: 0.005em; }\n",
  );

  // Step 3A: Open in the candidate Release Desktop, verify relations/rollup/formula/canvas/links, add a new note
  const candidate = await launchDesktop(
    candidateBins.desktopExe,
    legacyVault,
    rehearsalRoot,
    stripPythonFromEnv(process.env),
  );
  try {
    const { page } = candidate;
    await page.locator(".tree-label").filter({ hasText: "交付项目" }).first().click();
    await page.locator("h2").filter({ hasText: "交付项目" }).waitFor();
    await eventually(
      async () => (await page.locator('td[data-field="total_hours"]').first().innerText()) === "5",
      `${version} rollup sum = 5`,
    );
    await eventually(
      async () => (await page.locator('td[data-field="budget"]').first().innerText()) === "500",
      `${version} formula budget = 500`,
    );

    await page.locator(".tree-label").filter({ hasText: "架构白板" }).first().click();
    await page.getByText("升级与回退白板节点").waitFor();

    // Add a new note in the candidate to verify round-trip rollback readability in v0.1.15
    await page.getByRole("button", { name: "新建", exact: true }).first().click();
    const createDialog = page.locator("dialog.workspace-create");
    await createDialog.waitFor();
    await createDialog.getByLabel("名称", { exact: true }).fill("升级后新增记录");
    await createDialog.getByRole("button", { name: "创建笔记", exact: true }).click();
    await createDialog.waitFor({ state: "hidden" });
    await eventually(
      async () => (await page.getByPlaceholder("无标题页面").first().inputValue()) === "升级后新增记录",
      "升级后新增记录 active",
    );
    await page.locator(".tiptap").first().click();
    await page.keyboard.insertText(`在 ${version} 编辑并双链回 [[欢迎使用]]。`);
    await eventually(
      () =>
        fs.existsSync(path.join(legacyVault, "升级后新增记录.md")) &&
        fs.readFileSync(path.join(legacyVault, "升级后新增记录.md"), "utf8").includes("[[欢迎使用]]"),
      "升级后新增记录.md flushed to disk",
    );
    assert.deepEqual(candidate.pageErrors, [], `Zero page errors during ${version} upgrade check`);
    console.log(`PASS [Pillar 3.1] v0.1.15 synthetic vault upgraded & edited cleanly in ${version}`);
  } finally {
    try {
      await candidate.browser?.close();
    } catch {}
    await killProcess(candidate.child);
  }

  // Step 3B: Metadata backup & restore to a second directory, removing derived SQLite index per docs/data-and-backup.md
  const restoredVault = path.join(rehearsalRoot, "备份恢复后回退库");
  fs.cpSync(legacyVault, restoredVault, { recursive: true });
  for (const derived of ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm"]) {
    const p = path.join(restoredVault, ".vellum", derived);
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  assert.ok(fs.existsSync(path.join(restoredVault, ".vellum", "snippets", "editorial.css")));
  assert.ok(fs.existsSync(path.join(restoredVault, "assets", "diagram.svg")));

  // Step 3C: Open restored backup in historical v0.1.15 Desktop binary (`target/Vellum-0.1.15-preview/Vellum.exe`)
  const s15 = await launchDesktop(
    oldDesktopExe,
    restoredVault,
    rehearsalRoot,
    stripPythonFromEnv(process.env),
  );
  try {
    const { page } = s15;
    await eventually(
      () => fs.existsSync(path.join(restoredVault, ".vellum", "index.sqlite")),
      "v0.1.15 rebuilt derived SQLite index on restored vault",
    );
    await page.locator(".tree-label").filter({ hasText: "升级后新增记录" }).first().click();
    await page.locator(".tiptap").first().getByText(`在 ${version} 编辑并双链回`).waitFor();

    await page.locator(".tree-label").filter({ hasText: "交付项目" }).first().click();
    await page.locator("h2").filter({ hasText: "交付项目" }).waitFor();
    await eventually(
      async () => (await page.locator('td[data-field="budget"]').first().innerText()) === "500",
      "v0.1.15 rollback preserved database relations, rollup, and formula = 500",
    );

    await page.locator(".tree-label").filter({ hasText: "架构白板" }).first().click();
    await page.getByText("升级与回退白板节点").waitFor();

    assert.deepEqual(s15.pageErrors, [], "Zero page errors during v0.1.15 rollback verification");
    console.log("PASS [Pillar 3.2] Backup/restore & rollback to historical v0.1.15 Vellum.exe verified losslessly");
  } finally {
    try {
      await s15.browser?.close();
    } catch {}
    await killProcess(s15.child);
  }
}

(async () => {
  console.log(`==> Running ${version} Release Rehearsal Suite`);
  console.log("    Candidate Desktop:", candidateBins.desktopExe);
  console.log("    Candidate Server :", candidateBins.server);
  console.log("    Rollback v0.1.15 :", oldDesktopExe);
  console.log("    Rehearsal Temp   :", rehearsalRoot);
  try {
    await pillar1DesktopUserWalkthrough();
    await pillar2NarrowKeyboardReducedMotionAndPython();
    await pillar3UpgradeBackupRestoreAndRollback();
    console.log(`PASS ALL ${version} RELEASE REHEARSAL CHECKS SUCCEEDED`);
  } finally {
    await delay(300);
    try {
      fs.rmSync(rehearsalRoot, { recursive: true, force: true });
    } catch {}
  }
})().catch((err) => {
  console.error("REHEARSAL FAILED:", err);
  process.exit(1);
});
