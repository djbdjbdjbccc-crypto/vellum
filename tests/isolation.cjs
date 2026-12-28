const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ page, btn, rich, root, vault, eventually, url, desktop }) => {
  const loc = (s) => page.locator(s).first();
  const tree = (name) => page.locator(".tree-label").filter({ hasText: name }).first();

  // 1. Live HTTP security lockdown checks against running local server
  if (!desktop && url) {
    const port = new URL(url).port;
    const ext = await fetch(url + "/api/vault/info", {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(ext.status, 403);
    assert.equal(ext.headers.get("access-control-allow-origin"), null);
    assert.equal(ext.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ext.headers.get("x-frame-options"), "DENY");
    assert.equal(ext.headers.get("referrer-policy"), "no-referrer");

    const otherPort = await fetch(url + "/api/vault/info", {
      headers: { Origin: "http://localhost:9999" },
    });
    assert.equal(otherPort.status, 403);

    const crossSite = await fetch(url + "/api/vault/info", {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSite.status, 403);

    const badRef = await fetch(url + "/api/vault/info", {
      headers: { Referer: "https://evil.example/page" },
    });
    assert.equal(badRef.status, 403);

    const badCt = await fetch(url + "/api/notes/create", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ folder: null, title: "BadCT" }),
    });
    assert.equal(badCt.status, 415);

    const browserNoToken = await fetch(url + "/api/notes/create", {
      method: "POST",
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ folder: null, title: "NoTok" }),
    });
    assert.equal(browserNoToken.status, 403);

    // Cross-port browser request to /mcp blocked
    const mcpCrossPort = await fetch(url + "/mcp", {
      method: "POST",
      headers: {
        Origin: "http://localhost:9999",
        "Sec-Fetch-Site": "same-site",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(mcpCrossPort.status, 403);

    // Export path sandbox check via HTTP API
    const outsidePath = path.join(root, "outside-export.md");
    const badExport = await fetch(url + "/api/convert/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        note_path: "欢迎使用 Vellum.md",
        format: "md",
        output_path: outsidePath,
        resolve_wikilinks: true,
        dark_theme: false,
      }),
    });
    assert.equal(badExport.status, 400);
    assert.equal(fs.existsSync(outsidePath), false);

    // External host .json source_path import blocked via HTTP API
    const hostJson = path.join(root, "host-secret.json");
    fs.writeFileSync(hostJson, JSON.stringify({ api_key: "sk-secret-do-not-import" }));
    const badImport = await fetch(url + "/api/convert/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_path: hostJson,
        csv_as_database: false,
      }),
    });
    assert.equal(badImport.status, 400);

    console.log("PASS live HTTP CORS/Origin/Sec-Fetch-Site/Referer/CT/token/mcp-cross-port/export-import-sandbox");
  }

  // 2. Multi-Vault frontend isolation (bookmarks, vault CSS, health report, tabs)
  const vaultB = path.join(root, "vault-b");
  fs.mkdirSync(vaultB, { recursive: true });
  fs.writeFileSync(
    path.join(vaultB, "独立库B笔记.md"),
    "---\ntitle: 独立库B笔记\n---\n\n# 独立库B笔记\n\n这是第二个独立知识库的内容。\n",
  );
  fs.writeFileSync(
    path.join(vault, "库A专属笔记.md"),
    "---\ntitle: 库A专属笔记\n---\n\n# 库A专属笔记\n\n仅属于知识库 A。\n",
  );

  await page.reload();
  await loc(".vellum-sidebar").waitFor();

  // Bookmark note in Vault A + verify star aria-pressed & Location copy feedback
  await tree("库A专属笔记").click();
  await rich.getByText("仅属于知识库 A").waitFor();
  const starBtn = loc(".quick-bookmark");
  await starBtn.click();
  assert.equal(await starBtn.getAttribute("aria-pressed"), "true");
  await page.locator(".vellum-sidebar").getByText("库A专属笔记").first().waitFor();

  const lsAuditA = await page.evaluate(() => ({
    legacyBookmarks: localStorage.getItem("vellum_bookmarks"),
    scopedKeys: Object.keys(localStorage).filter((k) => k.startsWith("vellum.bookmarks.")),
  }));
  assert.equal(lsAuditA.legacyBookmarks, null, "legacy global vellum_bookmarks must not be written");
  assert.equal(lsAuditA.scopedKeys.length, 1, "bookmarks scoped under vault root key");

  // Open Location popover and verify copy-to-check feedback state
  await page.getByLabel("文件位置").click();
  const locCard = loc(".location-card");
  await locCard.waitFor();
  if (await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)) {
    assert.ok(await locCard.evaluate((el) =>
      getComputedStyle(el).transitionDuration.split(",").every((v) => parseFloat(v) === 0) &&
      !el.getAnimations().some((a) => ["opacity", "transform"].includes(a.transitionProperty))
    ), "location portal must respect reduced motion");
  }
  const copyRelBtn = locCard.getByRole("button", { name: "复制库内路径" });
  await copyRelBtn.click();
  await eventually(
    async () => (await locCard.locator('button[data-copied="true"]').count()) === 1,
    "location copy button shows copied check state",
  );
  await page.keyboard.press("Escape");

  // Switch from Vault A -> Vault B via Ctrl+, (Settings -> General)
  await page.keyboard.press("Control+Comma");
  await page.locator(".vellum-modal").waitFor();
  const pending = [];
  const healthUrl = "**/api/vault/health";
  const reply = async (route, target) => {
    const finished = page.waitForEvent("requestfinished", (r) => r === route.request());
    await route.fulfill({ json: {
      engine: "test", health_score: 76, broken_links: [], orphan_notes: [],
      summary: { total_notes: 1, total_databases: 0, total_words: 123,
        broken_links_count: 0, orphan_notes_count: 0 },
      top_hubs: [{ target, inbound_links: 12 }], duplicate_titles: [], unused_assets: [],
    } });
    await finished;
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  if (!desktop) {
    await page.route(healthUrl, (route) => { pending.push(route); });
    await btn("一键体检").click();
    await eventually(() => pending.length === 1, "hold vault A health response");
  }
  const vaultInput = page.locator(".vellum-modal input.vellum-input").first();
  await vaultInput.fill(vaultB);
  await btn("切换 Vault").click();

  // Wait for Vault B tree & note to load, then close Settings modal
  await tree("独立库B笔记").waitFor();
  if (!desktop) {
    await btn("一键体检").click();
    await eventually(() => pending.length === 2, "start vault B health request while A is pending");
    await reply(pending[0], "旧库健康报告");
    assert.equal(await page.getByText("旧库健康报告").count(), 0);
    assert.ok(await btn("体检中...").isDisabled(), "old reply must not reset B's loading state");
    await reply(pending[1], "新库健康报告");
    await page.getByText("新库健康报告").waitFor();

    // Now hold a failing health request in Vault B, switch B -> A -> verify delayed 500 error from old vault never pops a toast!
    await btn("一键体检").click();
    await eventually(() => pending.length === 3, "hold vault B failing health request");
  }
  await page.locator(".vellum-modal .vellum-icon-btn").first().click();
  await page.locator(".vellum-modal").waitFor({ state: "hidden" });
  await tree("独立库B笔记").click();
  await rich.getByText("这是第二个独立知识库的内容").waitFor();

  // Vault A bookmarks & notes MUST NOT appear in Vault B!
  assert.equal(
    await page.locator(".vellum-sidebar").getByText("库A专属笔记").count(),
    0,
    "Vault A note/bookmark leaked into Vault B sidebar",
  );
  assert.equal(await loc(".quick-bookmark").getAttribute("aria-pressed"), "false");

  // Bookmark Vault B's note, then switch BACK to Vault A (A -> B -> A) and verify strict two-way isolation
  await loc(".quick-bookmark").click();
  assert.equal(await loc(".quick-bookmark").getAttribute("aria-pressed"), "true");

  await page.keyboard.press("Control+Comma");
  await page.locator(".vellum-modal").waitFor();
  await page.locator(".vellum-modal input.vellum-input").first().fill(vault);
  await btn("切换 Vault").click();

  await tree("库A专属笔记").waitFor();
  if (!desktop && pending[2]) {
    const failFinished = page.waitForEvent("requestfinished", (r) => r === pending[2].request());
    await pending[2].fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "旧库异步失败不可弹窗" }),
    });
    await failFinished;
    await page.evaluate(() => new Promise((r) => setTimeout(r, 120)));
    assert.equal(
      await page.locator(".vellum-toast").filter({ hasText: /旧库异步失败不可弹窗/ }).count(),
      0,
      "late async failure from previous vault must not trigger error toast",
    );
    await page.unroute(healthUrl);
    console.log("PASS delayed health result, late async failure suppression, and A->B->A isolation");
  }
  await page.locator(".vellum-modal .vellum-icon-btn").first().click();
  await page.locator(".vellum-modal").waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(".vellum-sidebar").getByText("独立库B笔记").count(),
    0,
    "Vault B bookmark leaked back into Vault A",
  );
  await tree("库A专属笔记").click();
  await rich.getByText("仅属于知识库 A").waitFor();
  assert.equal(
    await loc(".quick-bookmark").getAttribute("aria-pressed"),
    "true",
    "Vault A bookmark preserved after roundtrip switch",
  );

  const stored = await page.evaluate(() => Object.keys(localStorage)
    .filter(k => k.startsWith("vellum.session.v1:")).map(k => localStorage.getItem(k)));
  assert.equal(stored.length,2);
  assert(stored.some(s => s.includes("库A专属笔记") && !s.includes("独立库B笔记")));
  assert(stored.some(s => !s.includes("库A专属笔记") && s.includes("独立库B笔记")));

  // 3. AI stream manual stop + vault-switch stream abort using local loopback mock server (zero real keys/network)
  const http = require("node:http");
  let activeMockStreams = 0;
  let abortedByClient = 0;
  // A provider burst deliberately exceeds the HTTP relay's 64-event channel.
  const burst = Array.from({ length: 1500 }, (_, i) => String.fromCharCode(65 + i % 26));
  const openResponses = new Set();
  const routes = [
    ["openai_compatible", "/v1/chat/completions", "/v1/models"],
    ["anthropic", "/v1/messages", "/v1/models"],
    ["gemini", "/v1beta/models/{model}:generateContent", "/v1beta/models"],
    ["ollama", "/api/chat", "/api/tags"],
    ["openai_responses", "/v1/responses", "/v1/models"],
  ];
  const mockAi = http.createServer(async (req, res) => {
    if (req.url.startsWith("/protocol/")) {
      const protocol = req.url.split("/")[2];
      const [, chat, models] = routes.find(([name]) => name === protocol);
      const prefix = "/protocol/" + protocol;
      const model = "mock-" + protocol;
      const keyHeader = { anthropic: "x-api-key", gemini: "x-goog-api-key" }[protocol];
      const key = "synthetic-protocol-key";
      const ok = (json) => res.end(JSON.stringify(json));
      const fail = () => { res.writeHead(400); res.end("unexpected protocol request"); };
      if (req.headers["x-title"] !== "Vellum") return fail();
      if (protocol !== "ollama" && (keyHeader ? req.headers[keyHeader] !== key :
          req.headers.authorization !== "Bearer " + key)) return fail();
      if (req.method === "GET" && req.url === prefix + models) {
        if (protocol === "gemini") return ok({ models: [{ name: "models/" + model }] });
        if (protocol === "ollama") return ok({ models: [{ name: model }] });
        return ok({ data: [{ id: model }] });
      }
      if (req.method !== "POST" || req.url !== prefix + chat.replace("{model}", model)) return fail();
      let raw = "";
      req.setEncoding("utf8");
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      if (protocol === "gemini" && body.contents?.[0]?.parts?.[0]?.text) {
        return ok({ candidates: [{ content: { parts: [{ text: "OK" }] } }] });
      }
      if (body.model !== model) return fail();
      if (protocol === "openai_responses") {
        if (!body.input?.length || body.store !== false || body.messages) return fail();
        if (!body.stream) return ok({ status: "completed", output: [
          { type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "OK" }] },
        ] });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const bytes = Buffer.from(
          'data: {"type":"response.output_text.delta","delta":"中文分片正确"}\r\n\r\n' +
          burst.map((delta) => 'data: ' + JSON.stringify({ type: "response.output_text.delta", delta }) + "\n\n").join("") +
          'data: {"type":"response.completed"}',
        );
        const split = bytes.indexOf("中") + 1;
        res.write(bytes.subarray(0, split));
        setTimeout(() => res.end(bytes.subarray(split)), 30);
        return;
      }
      if (!body.messages?.length) return fail();
      if (protocol === "anthropic") return ok({ content: [{ type: "text", text: "OK" }] });
      if (protocol === "ollama") return ok({ message: { content: "OK" } });
      return ok({ choices: [{ message: { content: "OK" } }] });
    }
    if (req.url?.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-local-model" }] }));
      return;
    }
    if (req.url?.includes("/chat/completions")) {
      activeMockStreams += 1;
      openResponses.add(res);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "第一段受控流式输出" } }] })}\n\n`,
      );
      res.on("close", () => {
        openResponses.delete(res);
        abortedByClient += 1;
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mockAi.listen(0, "127.0.0.1", resolve));
  const mockPort = mockAi.address().port;

  try {
    // Hold the settings response so the stale store snapshot cannot become an editable form.
    let pendingSettings;
    if (!desktop) {
      await page.route("**/api/ai/settings", (route) => { pendingSettings = route; }, { times: 1 });
    }
    const modal = page.locator(".vellum-modal");
    await page.keyboard.press("Control+Comma");
    await modal.waitFor();
    await modal.getByRole("button", { name: "AI 接口", exact: true }).click();
    if (!desktop) {
      await eventually(() => pendingSettings, "AI settings pending");
      await modal.getByText("正在读取 API 配置…").waitFor();
      assert.equal(await btn("添加 API").count(), 0);
      await pendingSettings.continue();
    }
    await btn("添加 API").click();
    const aiInputs = modal.locator("input.vellum-input");
    assert.equal(await aiInputs.nth(0).inputValue(), "新建 API");
    await aiInputs.nth(0).fill("Responses 模拟接口");
    await aiInputs.nth(2).fill("synthetic-protocol-key");
    await modal.getByPlaceholder("X-Title: Vellum").fill("X-Title: Vellum");
    for (const [name, chat, models] of routes) {
      await modal.getByRole("combobox", { name: "接口协议" }).selectOption(name);
      await modal.getByText("POST " + chat, { exact: true }).waitFor();
      await modal.getByText("GET " + models, { exact: true }).waitFor();
      await aiInputs.nth(1).fill("http://127.0.0.1:" + mockPort + "/protocol/" + name + chat.replace("{model}", "old"));
      assert.equal(await aiInputs.nth(0).inputValue(), "Responses 模拟接口");
      await btn("一键拉取模型列表").click();
      await eventually(async () => await modal.locator("input[list]").inputValue() === "mock-" + name, "models " + name);
      await btn("一键测试连通性与延迟").click();
      await modal.getByText(new RegExp("连通成功.*mock-" + name + ".*OK")).waitFor();
    }
    console.log("PASS five protocols: paths, draft headers, model lists and chat");
    await btn("添加 API").click();
    await aiInputs.nth(0).fill("本地回环模拟网关");
    await aiInputs.nth(1).fill(`http://127.0.0.1:${mockPort}/v1`);
    await aiInputs.nth(2).fill("synth-local-mock-token-9001");
    await btn("保存全部配置").click();
    await page.locator(".vellum-toast").filter({ hasText: /已安全保存/ }).first().waitFor();
    await page.locator(".vellum-modal .vellum-icon-btn").first().click();
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });

    // Open RightInspector AI panel (works on both desktop 1440px and --narrow 390px)
    if (!(await page.locator(".vellum-inspector").isVisible())) {
      await page.keyboard.press("Control+Shift+Backslash");
      await page.locator(".vellum-inspector").waitFor();
    }
    await page.locator('.vellum-inspector-tabs button[aria-label="AI"]').click();
    const profileSelect = page.locator(".vellum-inspector select.vellum-input").first();
    await profileSelect.waitFor();
    const relayOpt = await profileSelect
      .locator("option")
      .evaluateAll((opts) => opts.find((o) => o.textContent?.includes("本地回环模拟网关"))?.getAttribute("value"));
    assert.ok(relayOpt, "mock relay profile option present");
    const askInput = page.getByPlaceholder("向你的知识库提问...");
    await page.locator(".vellum-inspector").getByText("支持自定义 API", { exact: true }).waitFor();
    await profileSelect.selectOption({ label: "Responses 模拟接口 (mock-openai_responses)" });
    await askInput.fill("测试中文流式响应");
    await askInput.press("Enter");
    await page.locator(".vellum-inspector").getByText(/中文分片正确/).first().waitFor();
    await page.getByRole("button", { name: "停止生成" }).waitFor({ state: "hidden" });
    const rendered = await page.locator(".vellum-inspector").getByText(/中文分片正确/).first().textContent();
    assert.ok(rendered.includes("中文分片正确" + burst.join("")), "all provider deltas must arrive in order");
    console.log("PASS saved Responses profile, UTF-8 split and all 1500 streamed tokens");
    await profileSelect.selectOption(relayOpt);
    await askInput.fill("请执行流式停止验证");
    await askInput.press("Enter");

    await page.locator(".vellum-inspector").getByText(/第一段受控流式输出/).first().waitFor();
    const stopBtn = page.getByRole("button", { name: "停止生成" });
    await stopBtn.waitFor();
    await stopBtn.click();
    await page.locator(".vellum-inspector").getByText(/已停止生成/).first().waitFor();
    assert.equal(await stopBtn.count(), 0, "stop button hidden after stopping");
    assert.ok(activeMockStreams >= 1);
    await eventually(() => abortedByClient === 1 && !openResponses.size, "manual stop disconnects provider");

    // Disabling a module closes an already-active panel, suppresses late
    // output, and removes the command until the user opts in again.
    const toggleAI = async (enabled) => {
      await page.keyboard.press("Control+Comma");
      const settings = page.locator(".vellum-modal");
      await settings.getByRole("button", { name: /核心与第三方插件/ }).click();
      const toggle = settings.getByText(/^AI 助手（/).locator("xpath=../..").locator("input");
      await toggle.setChecked(enabled);
      await settings.locator(".vellum-icon-btn").first().click();
      await settings.waitFor({ state: "hidden" });
    };
    const searchAI = async () => {
      await page.keyboard.press("Control+k");
      await page.getByLabel("搜索笔记与命令").fill("AI 助手");
      return page.locator(".vellum-modal").getByText(/打开 AI 助手/);
    };
    await askInput.fill("关闭插件后不显示旧问答");
    await askInput.press("Enter");
    await stopBtn.waitFor();
    await eventually(() => activeMockStreams >= 2, "mock received AI question before disabling");
    await toggleAI(false);
    await eventually(() => abortedByClient === 2 && !openResponses.size, "disable AI disconnects provider");
    await askInput.waitFor({ state: "hidden" });
    const disabledCommand = await searchAI();
    await page.locator(".vellum-modal").getByText("未找到匹配的笔记或命令").waitFor();
    assert.equal(await disabledCommand.count(), 0);
    await page.keyboard.press("Escape");
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });
    await toggleAI(true);
    await (await searchAI()).click();
    // The command palette animates out while the inspector is already usable.
    await page.locator(".vellum-modal").waitFor({ state: "detached" });
    await askInput.waitFor();
    await profileSelect.selectOption(relayOpt);
    assert.equal(await page.locator(".vellum-inspector").getByText(/关闭插件后不显示旧问答|第一段受控流式输出/).count(), 0);
    assert.equal(await stopBtn.count(), 0);
    console.log("PASS disable AI mid-stream, Ctrl+K removal and clean re-enable");

    // Start another stream in Vault A, then switch A -> B -> A while streaming.
    await askInput.fill("切换知识库流式隔离测试");
    await askInput.press("Enter");
    await page.getByRole("button", { name: "停止生成" }).waitFor();
    await eventually(() => activeMockStreams === 3, "mock received AI question before switching");

    await page.keyboard.press("Control+Comma");
    await page.locator(".vellum-modal").waitFor();
    await page.getByRole("button", { name: /知识库与索引/ }).click();
    await page.locator(".vellum-modal input.vellum-input").first().fill(vaultB);
    await btn("切换 Vault").click();
    await tree("独立库B笔记").waitFor();
    await page.locator(".vellum-modal .vellum-icon-btn").first().click();
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });

    // Try to deliver a late chunk if teardown is still pending. Leave the
    // response open so only a client-side disconnect can satisfy the check.
    for (const response of openResponses) {
      if (!response.destroyed) {
        response.write('data: {"choices":[{"delta":{"content":"旧库残余流不得出现"}}]}\n\n');
      }
    }
    await eventually(() => abortedByClient === 3 && !openResponses.size, "switching vault disconnects provider");
    // Vault B chat must stay completely empty.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 120)));
    assert.equal(await page.locator(".vellum-inspector").getByText(/旧库残余流不得出现/).count(), 0);
    assert.equal(await page.locator(".vellum-inspector").getByText(/第一段受控流式输出/).count(), 0);

    // Switch back to Vault A (A -> B -> A)
    await page.keyboard.press("Control+Comma");
    await page.locator(".vellum-modal").waitFor();
    await page.getByRole("button", { name: /知识库与索引/ }).click();
    await page.locator(".vellum-modal input.vellum-input").first().fill(vault);
    await btn("切换 Vault").click();
    await tree("库A专属笔记").waitFor();
    await page.locator(".vellum-modal .vellum-icon-btn").first().click();
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });
    const closeInspector = page.locator('.vellum-inspector-tabs button[aria-label="关闭侧栏"]');
    if (await closeInspector.isVisible()) {
      await closeInspector.click();
    }
    assert.equal(abortedByClient, 3);
    console.log("PASS AI stream manual stop and vault-switch stream abort isolation");
  } finally {
    for (const r of openResponses) {
      try { r.end(); } catch {}
    }
    mockAi.close();
  }

  // 4. Write failure -> app reload/restart -> cached localStorage draft preserved and recovered to disk
  if (!desktop) {
    await tree("库A专属笔记").click();
    await rich.getByText("仅属于知识库 A").waitFor();
    const saveEndpoint = "**/api/notes/save";
    const failSave = (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "模拟写盘失败" }),
      });
    await page.route(saveEndpoint, failSave);
    await rich.press("Control+End");
    await page.keyboard.insertText("重启前未落盘草稿验证");
    await btn("重试保存").waitFor();
    assert.equal(
      fs.readFileSync(path.join(vault, "库A专属笔记.md"), "utf8").includes("重启前未落盘草稿验证"),
      false,
      "failed save did not write to disk yet",
    );

    await page.keyboard.press("Alt+w");
    await page.locator(".vellum-toast").filter({hasText:"请先处理未保存的页面"}).first().waitFor();
    await btn("重试保存").waitFor();
    // Simulate closing/reloading app after failed save, then disk recovers
    await page.unroute(saveEndpoint, failSave);
    await page.reload();
    await tree("库A专属笔记").click();
    await btn("对比版本").waitFor();
    await btn("对比版本").click();
    assert.ok(
      (await page.locator(".compare-draft textarea").last().inputValue()).includes("重启前未落盘草稿验证"),
      "localStorage draft survived reload after failed write",
    );
    await btn("保存右侧内容").click();
    await eventually(
      () => fs.readFileSync(path.join(vault, "库A专属笔记.md"), "utf8").includes("重启前未落盘草稿验证"),
      "recovered draft saved to disk after reload",
    );
    console.log("PASS failed save -> reload -> draft preserved and recovered cleanly");
  }

  console.log("PASS multi-vault frontend isolation (bookmarks, tabs, state reset, roundtrip)");
};
