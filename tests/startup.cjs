// Windows checkout test. Requires free 3847 and 1420. Never touches a real client config.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync, spawnSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { copySample } = require("../scripts/copy-sample.cjs");
fs.mkdirSync("target", { recursive: true });
const root = fs.mkdtempSync(path.resolve("target", "启动 test-"));
process.env.VELLUM_AI_CONFIG = path.join(root, "ai_config.json");
const { binDir, packaged, mcp, server, desktopExe } = require("./resolve-binaries.cjs").resolveAllCandidateBinaries();
const vaults = ["甲库", "乙库"].map((s) => path.join(root, s));
const opts = { encoding: "utf8", windowsHide: true };
const shell = process.env.VELLUM_PWSH || "pwsh.exe";
function verifyClient(vault, other) {
  const env = { ...process.env, VELLUM_VAULT: vault };
  const run = (...args) => execFileSync(mcp, args, { ...opts, env }).trim();
  assert.equal(run("--print-vault"), vault);
  assert.equal(run("--print-vault", "--vault", other), other);
  const config = path.join(vault, "client.json");
  const old = '{"mcpServers":{"old":{"command":"unchanged"}}}';
  fs.writeFileSync(config, old);
  const install = (...args) => execFileSync(shell, ["-NoProfile", "-File", packaged ? path.join(binDir, "scripts/install-mcp.ps1") : "scripts/install-mcp.ps1",
    "-Binary", mcp, "-Client", "cursor", "-ConfigPath", config, ...args], { ...opts, env });
  install("-DryRun");
  assert.equal(fs.readFileSync(config, "utf8"), old);
  install();
  const settings = JSON.parse(fs.readFileSync(config, "utf8")).mcpServers;
  assert.equal(settings.old.command, "unchanged");
  assert.ok(settings.vellum.args.includes(vault));
  fs.copyFileSync(config + ".bak", config);
  assert.equal(fs.readFileSync(config, "utf8"), old);
}

async function verifyStandaloneWebAndPythonModes() {
  const { chromium } = require("playwright");
  const pkgDir = path.join(root, "standalone-pkg");
  const outsideCwd = path.join(root, "outside-empty-cwd");
  const pkgVault = path.join(root, "独立运行库");
  fs.mkdirSync(path.join(pkgDir, "tools"), { recursive: true });
  fs.mkdirSync(outsideCwd, { recursive: true });
  copySample(pkgVault);

  fs.copyFileSync(server, path.join(pkgDir, "vellum-server.exe"));
  const loaderDll = path.join(path.dirname(server), "WebView2Loader.dll");
  if (fs.existsSync(loaderDll)) {
    fs.copyFileSync(loaderDll, path.join(pkgDir, "WebView2Loader.dll"));
  }
  const resources = packaged ? binDir : path.resolve(__dirname, "..");
  fs.cpSync(path.join(resources, "dist"), path.join(pkgDir, "dist"), { recursive: true });
  fs.copyFileSync(
    path.join(resources, "tools", "vellum_py_bridge.py"),
    path.join(pkgDir, "tools", "vellum_py_bridge.py"),
  );

  const port = await require("./free-port.cjs")();
  const base = "http://127.0.0.1:" + port;
  const startServer = (extraEnv = {}) => {
    const childEnv = { ...process.env };
    if ("PATH" in extraEnv || "Path" in extraEnv) {
      for (const k of Object.keys(childEnv)) {
        if (k.toLowerCase() === "path") delete childEnv[k];
      }
    }
    Object.assign(childEnv, {
      VELLUM_PORT: String(port),
      VELLUM_VAULT: pkgVault,
      VELLUM_WEB_DIST: "",
      ...extraEnv,
    });
    return spawn(path.join(pkgDir, "vellum-server.exe"), [], {
      cwd: outsideCwd,
      windowsHide: true,
      stdio: "ignore",
      env: childEnv,
    });
  };

  const waitServer = async (child) => {
    for (let i = 0; i < 100; i++) {
      assert.equal(child.exitCode, null);
      if (await fetch(base + "/api/vault/info").then((r) => r.ok, () => false)) return;
      await delay(100);
    }
    throw new Error("Standalone server failed to start");
  };

  // A. Launch packaged server from outsideCwd WITH bundled dist + broken `py` launcher stub ahead of working Python
  const shimDir = path.join(root, "py-broken-shim");
  fs.mkdirSync(shimDir, { recursive: true });
  fs.writeFileSync(
    path.join(shimDir, "py.cmd"),
    "@echo off\r\necho No suitable Python runtime found 1>&2\r\nexit /b 103\r\n",
  );
  const realPyExe = process.env.PYTHON || path.resolve(".venv", "Scripts", "python.exe");
  const realPyDir = fs.existsSync(realPyExe) ? path.dirname(realPyExe) : "";
  const brokenLauncherPath = [shimDir, realPyDir, process.env.SystemRoot + "\\System32"]
    .filter(Boolean)
    .join(";");

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  let child;
  try {
    child = startServer({ PATH: brokenLauncherPath, VELLUM_PYTHON: "" });
    try {
    await waitServer(child);
    const pySt = await (await fetch(base + "/api/python/status")).json();
    assert.equal(pySt.available, true, "must skip broken py launcher and find working python");
    assert.equal(pySt.script_found, true);
    assert.ok(
      pySt.script_path.startsWith(pkgDir),
      "packaged server must load tools/vellum_py_bridge.py from its own directory: " + pySt.script_path,
    );

    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const homeResp = await page.goto(base + "/");
    assert.equal(await page.title(), "Vellum", "standalone web title");
    assert.equal(homeResp.status(), 200);
    assert.ok(homeResp.headers()["content-security-policy"]?.includes("default-src 'self'"));
    await page.locator(".vellum-sidebar").waitFor();

    // Load async pages (DatabaseView, GraphView, SettingsModal) + verify real Python status & health check
    await page.locator(".tree-label").filter({ hasText: "研发路线图" }).first().click();
    await page.getByRole("button", { name: "新建记录" }).waitFor();
    await page.keyboard.press("Control+Shift+KeyG");
    await page.locator("canvas").first().waitFor({ timeout: 10000 });
    await page.keyboard.press("Control+Comma");
    await page.locator(".vellum-modal").waitFor();
    await page.getByRole("button", { name: /知识库与索引/ }).click();
    await page.getByText(/Python 3\.\d+.*已就绪/).waitFor();
    await page.getByRole("button", { name: "一键体检" }).click();
    await page.getByText("健康评分").waitFor();
    await page.locator(".vellum-modal .vellum-icon-btn").first().click();
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });

    // Create & save a note from standalone Web UI, then restart server from outsideCwd and verify reopen
    await page.keyboard.press("Alt+n");
    const createDlg = page.locator("dialog.workspace-create");
    await createDlg.waitFor();
    await createDlg.getByLabel("名称").fill("异地目录启动验收");
    await createDlg.getByRole("button", { name: /创建笔记/ }).click();
    await createDlg.waitFor({ state: "hidden" });
    const editor = page.locator(".tiptap").first();
    await editor.click();
    await page.keyboard.insertText("跨目录启动并重启后内容持久保留");
    for (let i = 0; i < 60; i++) {
      const p = path.join(pkgVault, "异地目录启动验收.md");
      if (fs.existsSync(p) && fs.readFileSync(p, "utf8").includes("跨目录启动并重启后内容持久保留")) break;
      await delay(100);
    }
    assert.ok(
      fs.readFileSync(path.join(pkgVault, "异地目录启动验收.md"), "utf8").includes("跨目录启动并重启后内容持久保留"),
    );
    assert.deepEqual(pageErrors, []);
    await page.close();
  } finally {
    child.kill();
  }

  // B. Restart from outsideCwd WITH NO PYTHON (`PATH` has no Python, `VELLUM_PYTHON=none`):
  //    verify saved note reopens, Settings accurately shows degraded Python status, and native DOCX import still works!
  await delay(250);
  child = startServer({
    PATH: process.env.SystemRoot + "\\System32",
    VELLUM_PYTHON: "none",
  });
  try {
    await waitServer(child);
    const pyOff = await (await fetch(base + "/api/python/status")).json();
    assert.equal(pyOff.available, false);

    const page = await browser.newPage();
    await page.goto(base + "/");
    await page.locator(".tree-label").filter({ hasText: "异地目录启动验收" }).first().click();
    await page.locator(".tiptap").getByText("跨目录启动并重启后内容持久保留").waitFor();

    await page.keyboard.press("Control+Comma");
    await page.locator(".vellum-modal").waitFor();
    await page.getByRole("button", { name: /知识库与索引/ }).click();
    await page.getByText(/未检测到 Python 3 · 可选扩展未启用/).waitFor();
    assert.equal(await page.getByRole("button", { name: "一键体检" }).isDisabled(), true);
    await page.locator(".vellum-modal .vellum-icon-btn").first().click();
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });

    // Native DOCX import without Python
    if (fs.existsSync(realPyExe)) {
      const sampleDocx = path.join(root, "无Python原生导入.docx");
      execFileSync(
        realPyExe,
        [
          "-c",
          "from docx import Document; import sys; d=Document(); d.add_paragraph('native rust docx without python'); d.save(sys.argv[1])",
          sampleDocx,
        ],
        { windowsHide: true },
      );
      await page.getByTitle(/^一键格式转换/).first().click();
      await page.getByRole("button", { name: /^一键导入/ }).click();
      const upload = page.locator('input[type="file"][accept*=".docx"]').first();
      await upload.setInputFiles(sampleDocx);
      for (let i = 0; i < 50; i++) {
        const outMd = path.join(pkgVault, "Imports", "无Python原生导入.md");
        if (fs.existsSync(outMd) && fs.readFileSync(outMd, "utf8").includes("native rust docx without python")) break;
        await delay(100);
      }
      assert.ok(
        fs
          .readFileSync(path.join(pkgVault, "Imports", "无Python原生导入.md"), "utf8")
          .includes("native rust docx without python"),
      );
    }
    await page.close();
    console.log("PASS standalone web from external cwd: async views, save/reopen, broken py launcher fallback, and no-Python native DOCX");
    } finally {
      child.kill();
    }
  } finally {
    await browser.close();
  }

  // C. Remove bundled dist/ and verify clear 503 missing-resource guidance while /api & /mcp stay up
  await delay(250);
  fs.rmSync(path.join(pkgDir, "dist"), { recursive: true, force: true });
  child = startServer();
  try {
    await waitServer(child);
    const missingHome = await fetch(base + "/", { headers: { Accept: "text/html" } });
    assert.equal(missingHome.status, 503);
    const html = await missingHome.text();
    assert.ok(html.includes("dist/index.html"));
    const mcpPing = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(mcpPing.status, 200);
    console.log("PASS missing dist returns 503 guidance while /api and /mcp remain available");
  } finally {
    child.kill();
  }
}

async function verifyDesktop(vault, marker, port) {
  const { chromium } = require("playwright");
  const http = require("node:http");

  // Seed desktop vault with formula, Mermaid, PNG attachment, CSS snippet, and external plugin to test CSP (16-03)
  fs.mkdirSync(path.join(vault, "assets"), { recursive: true });
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=",
    "base64",
  );
  fs.writeFileSync(path.join(vault, "assets", "csp_dot.png"), tinyPng);
  fs.writeFileSync(
    path.join(vault, "桌面安全验收.md"),
    [
      "---",
      "title: 桌面安全验收",
      "---",
      "",
      "# 桌面安全验收",
      "",
      "公式与附件图片：",
      "",
      "$$",
      "E = mc^2",
      "$$",
      "",
      "![测试点](assets/csp_dot.png)",
      "",
      "```mermaid",
      "graph LR",
      "  A[笔记] --> B[双链]",
      "```",
      "",
    ].join("\n"),
  );
  const pluginDir = path.join(vault, ".vellum", "plugins", "csp-check-plugin");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, "manifest.json"),
    JSON.stringify({
      id: "csp-check-plugin",
      name: "CSP 桌面插件检验",
      version: "0.1.16",
      description: "Verify external plugin under desktop CSP",
      author: "Vellum QA",
      main: "main.js",
      enabled: true,
    }),
  );
  fs.writeFileSync(
    path.join(pluginDir, "main.js"),
    'module.exports = function(api) { api.registerCommand({ id: "ping", title: "执行桌面CSP插件自检", category: "QA", run: () => api.notify("桌面插件CSP通过", "success") }); };',
  );

  // Local loopback mock AI server for desktop IPC -> Rust reqwest verification
  const mockAi = http.createServer((req, res) => {
    if (req.url?.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "desktop-mock-v1" }] }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "桌面端本地模拟AI连接正常" } }],
      }),
    );
  });
  await new Promise((r) => mockAi.listen(0, "127.0.0.1", r));
  const aiPort = mockAi.address().port;

  const child = spawn(desktopExe, [], {
    ...opts, stdio: "ignore", env: {
      ...process.env, VELLUM_VAULT: vault,
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview-" + port),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1",
    },
  });
  let browser;
  try {
    const base = "http://127.0.0.1:" + port;
    for (let i = 0; i < 150; i++) {
      assert.equal(child.exitCode, null);
      if (await fetch(base + "/json/version").then(r => r.ok, () => false)) break;
      await delay(100);
    }
    browser = await chromium.connectOverCDP(base);
    const context = browser.contexts()[0];
    const page = context.pages()[0] || await context.waitForEvent("page");
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.locator(".vellum-sidebar").waitFor({ timeout: 15000 });
    assert.equal(await page.title(), "Vellum", "desktop webview title");

    await page.evaluate(() => {
      window.__vellumCspViolations = [];
      document.addEventListener("securitypolicyviolation", (e) => {
        window.__vellumCspViolations.push(e.violatedDirective + ":" + e.blockedURI);
      });
    });

    // Verify Tauri v2 HTTP Content-Security-Policy header is present and actively blocks external WebView fetch
    const cspCheck = await page.evaluate(async () => {
      const resp = await fetch(location.href);
      const header = resp.headers.get("content-security-policy") || "";
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") || "";
      const policy = header || meta;
      let blockedExternalFetch = false;
      try {
        await fetch("https://example.com/should-be-blocked-by-csp");
      } catch {
        blockedExternalFetch = true;
      }
      await new Promise((r) => setTimeout(r, 150));
      const violationsAfterBlockedTest = (window.__vellumCspViolations || []).length;
      window.__vellumCspViolations = [];
      return { policy, blockedExternalFetch, violationsAfterBlockedTest };
    });
    assert.ok(cspCheck.policy.includes("default-src 'self'"), "Tauri desktop CSP default-src must be enforced");
    assert.ok(
      cspCheck.policy.includes("connect-src 'self' ipc: http://ipc.localhost blob:"),
      "Tauri desktop CSP connect-src must allow IPC/blob while blocking external endpoints",
    );
    assert.ok(cspCheck.policy.includes("object-src 'none'"), "Tauri desktop CSP object-src must be none");
    assert.equal(cspCheck.blockedExternalFetch, true, "WebView2 external fetch must be blocked by CSP");
    assert.ok(cspCheck.violationsAfterBlockedTest >= 1, "CSP violation event must fire on blocked external fetch");

    // 1. IPC vault read
    await page.locator(".tree-label").filter({ hasText: "同名项目" }).first().click();
    await page.locator(".tiptap").getByText(marker).first().waitFor();

    // 2. Formula (KaTeX), Blob attachment image, and Mermaid diagram under CSP
    await page.locator(".tree-label").filter({ hasText: "桌面安全验收" }).first().click();
    await page.locator(".katex").first().waitFor();
    await page.locator('svg[id^="mmd_"]').first().waitFor({ timeout: 15000 });
    for (let i = 0; i < 40; i++) {
      const loaded = await page
        .locator(".vault-image img")
        .first()
        .evaluate((img) => img.complete && img.naturalWidth === 1)
        .catch(() => false);
      if (loaded) break;
      await delay(100);
    }
    assert.equal(
      await page.locator(".vault-image img").first().evaluate((img) => img.naturalWidth),
      1,
      "blob attachment image rendered under desktop CSP",
    );

    // 3. Theme toggle + external plugin command via Command Palette
    await page.keyboard.press("Alt+Shift+t");
    await page.keyboard.press("Control+k");
    const paletteInput = page.getByLabel("搜索笔记与命令");
    await paletteInput.waitFor();
    await paletteInput.fill("执行桌面CSP插件自检");
    await page.locator(".vellum-modal").getByText("执行桌面CSP插件自检").first().click();
    await page.locator(".vellum-toast").filter({ hasText: "桌面插件CSP通过" }).first().waitFor();

    // 4. Graph view + Settings CSS snippet + Mocked AI test connection over Tauri IPC
    await page.keyboard.press("Control+Shift+KeyG");
    await page.locator("canvas").first().waitFor({ timeout: 10000 });
    await page.keyboard.press("Control+Comma");
    await page.locator(".vellum-modal").waitFor();
    await page.getByRole("button", { name: /外观与 CSS 片段/ }).click();
    await page.getByPlaceholder(/新建 CSS 片段名称/).fill("csp-snippet");
    await page.getByPlaceholder(/\.vellum-editor-prose/).fill("body { --csp-snippet-ok: 1; }");
    await page.getByRole("button", { name: "保存并启用 CSS 片段" }).click();
    await page.locator(".vellum-toast").filter({ hasText: /CSS 代码片段已保存/ }).first().waitFor();
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--csp-snippet-ok").trim()),
      "1",
    );

    await page.locator(".vellum-modal").getByRole("button", { name: "AI 接口", exact: true }).click();
    await page.getByRole("button", { name: "添加 API" }).click();
    const aiInputs = page.locator(".vellum-modal input.vellum-input");
    await aiInputs.nth(0).fill("桌面模拟AI");
    await aiInputs.nth(1).fill(`http://127.0.0.1:${aiPort}/v1`);
    await aiInputs.nth(2).fill("synth-desktop-ipc-mock-1234");
    await page.getByRole("button", { name: /一键测试连通性与延迟/ }).click();
    await page.locator(".vellum-toast").filter({ hasText: /连接成功/ }).first().waitFor();

    const unexpectedViolations = await page.evaluate(() => window.__vellumCspViolations || []);
    assert.deepEqual(unexpectedViolations, [], "zero unexpected CSP violations across all desktop features");
    assert.deepEqual(pageErrors, []);
    console.log("PASS desktop read matching vault + CSP verified (formula, attachment, graph, theme, plugin, IPC, mock AI)", marker);
  } finally {
    await browser?.close();
    child.kill();
    mockAi.close();
  }
}

async function roundtrip(port, vault, marker) {
  const env = { ...process.env, VELLUM_PORT: String(port), VELLUM_VAULT: vault, VELLUM_ALLOW_DEV_ORIGIN: "1" };
  const child = spawn(server, [], { env, windowsHide: true, stdio: "ignore" });
  let vite;
  try {
    const base = "http://127.0.0.1:" + port;
    for (let i = 0; i < 100; i++) {
      assert.equal(child.exitCode, null);
      if (await fetch(base + "/api/vault/info").then(r => r.ok, () => false)) break;
      await delay(100);
    }
    const info = await (await fetch(base + "/api/vault/info")).json();
    assert.ok(info.root_path.endsWith(vault));
    const busy = spawnSync(shell, ["-NoProfile", "-File", "scripts/start-vellum.ps1",
      "-Mode", "web", "-Port", String(port), "-Vault", vault, "-SkipBuild", "-Check"], opts);
    assert.notEqual(busy.status, 0);
    assert.match(busy.stderr, /unavailable/);
    process.env.VELLUM_PORT = String(port);
    // This check only exercises the Vite HTTP proxy. A background dependency
    // scan would race closing the server on a clean checkout.
    vite = await (await import("vite")).createServer({
      server: { host: "127.0.0.1", open: false },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await vite.listen();
    const origin = "http://127.0.0.1:1420";
    const { token } = await (await fetch(origin + "/api/session")).json();
    assert.ok(token);
    async function api(endpoint, payload) {
      const res = await fetch(origin + "/api/notes/" + endpoint, {
        method: payload ? "POST" : "GET",
        body: payload && JSON.stringify(payload),
        headers: { Origin: origin, "X-Vellum-Token": token, "content-type": "application/json" },
      });
      const value = await res.json();
      assert.equal(res.status, 200, value.error);
      return value;
    }
    const note = await api("create", { title: "同名项目", body: "initial" });
    await api("save", { path: note.path, body: marker, base_raw: note.raw, vault_root: info.root_path });
    assert.equal((await api("read?path=" + encodeURIComponent(note.path))).body.trim(), marker);
    assert.ok(fs.readFileSync(path.join(vault, note.path), "utf8").includes(marker));
    console.log("PASS Vite →", port, "create / save / read, port collision");
  } finally {
    if (vite) await vite.close();
    child.kill();
  }
  const result = execFileSync(mcp, [], { ...opts, env, input: JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "search_notes", arguments: { query: marker } },
  }) + "\n" });
  assert.equal(JSON.parse(JSON.parse(result).result.content[0].text).length, 1);
  if (process.argv.includes("--desktop")) await verifyDesktop(vault, marker, await require("./free-port.cjs")());
}

(async () => {
  copySample(path.join(root, "demo"));
  assert.ok(!fs.existsSync(path.join(root, "demo", ".vellum")));
  for (const vault of vaults) fs.mkdirSync(vault);
  for (let i = 0; i < 2; i++) {
    verifyClient(vaults[i], vaults[1 - i]);
    await roundtrip(i ? await require("./free-port.cjs")() : 3847, vaults[i], i ? "bravonote" : "alphanote");
  }
  await verifyStandaloneWebAndPythonModes();
  console.log("PASS explicit vault precedence, MCP preview, backup restoration and isolated same-name notes");
})().catch(err => { console.error(err); process.exitCode = 1; });
