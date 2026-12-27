// 17-03 & 17-04: Reproducible Vault Performance, First-Screen Chunk Audit & Process-Tree Memory Benchmark.
// Supports explicit binary selection (--bin-dir <dir>, --release, --preview) via tests/resolve-binaries.cjs.
// Measures Small (sample), +500, and +5000 same-origin synthetic vaults (7 raw runs + median each),
// plus desktop startup-to-input, 60s idle, and 20 consecutive vault switches (including WebView2 child processes).
// --memory-only --memory-rounds 5 exercises 100 switches with five natural idle samples.
// --idle-after-switches also observes the final vault at 60 seconds, without forced GC.
// --long-notes measures native indexing peaks on 1024 x 64 KiB of additional Markdown.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const { resolveAllCandidateBinaries } = require("./resolve-binaries.cjs");

const argv = process.argv.slice(2);
function readArg(flag) {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : null;
}

const outPath = readArg("--out");
const label = readArg("--label") || "candidate";
const skipFirstScreenGraphCheck = argv.includes("--skip-graph-split-check");
const { binDir, desktopExe, packaged, server: serverExe } = resolveAllCandidateBinaries(argv);
const longNotes = argv.includes("--long-notes");
const memoryOnly = argv.includes("--memory-only");
const rounds = Number(readArg("--memory-rounds") ?? "1");
assert(Number.isInteger(rounds) && rounds >= 1, "--memory-rounds must be a positive integer");

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1));
}

function round1(n) {
  return Number(n.toFixed(1));
}

function tryExec(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", windowsHide: true }).trim().split(/\r?\n/)[0];
  } catch {
    return "unavailable";
  }
}

function collectMachineEnvironment() {
  const cpus = os.cpus() || [];
  let webview2Ver = "unknown";
  if (process.platform === "win32") {
    webview2Ver = tryExec("powershell.exe", [
      "-NoProfile",
      "-Command",
      "(Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}','HKCU:\\Software\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty pv -First 1)",
    ]);
  }
  return {
    timestamp: new Date().toISOString(),
    label,
    binDir: path.basename(binDir),
    platform: `${os.platform()} ${os.arch()} (${os.release()})`,
    cpuModel: cpus[0]?.model?.trim() || "unknown",
    logicalCores: cpus.length,
    totalRamGiB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    nodeVersion: process.version,
    rustcVersion: tryExec("rustc", ["-V"]),
    cargoVersion: tryExec("cargo", ["-V"]),
    gccVersion: tryExec("gcc", ["--version"]),
    webview2RuntimeVersion: webview2Ver,
  };
}

function createSyntheticVault(baseTempDir, extraCount, markerNoteTitle = null) {
  const vaultDir = fs.mkdtempSync(path.join(baseTempDir, `vault-${extraCount}-`));
  fs.cpSync("sample-vault", vaultDir, {
    recursive: true,
    filter: (p) => !p.includes(".vellum") && !p.includes("exports"),
  });
  if (markerNoteTitle) {
    fs.writeFileSync(
      path.join(vaultDir, `${markerNoteTitle}.md`),
      `---\ntitle: ${markerNoteTitle}\n---\n\n# ${markerNoteTitle}\n\n切库内存基准定位笔记。\n`,
    );
  }
  const padding = longNotes ? "Review the rollout plan, local backups, owners and milestones.\n".repeat(1100).slice(0, 65536) : "";
  for (let i = 0; i < extraCount; i++) {
    const sub = extraCount >= 1000 ? path.join(vaultDir, `模块-${String(Math.floor(i / 250)).padStart(2, "0")}`) : vaultDir;
    if (sub !== vaultDir) fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(
      path.join(sub, `合成项目记录-${String(i).padStart(4, "0")}.md`),
      [
        "---",
        `title: 合成项目记录 ${i}`,
        `status: ${i % 3 === 0 ? "已完成" : i % 2 === 0 ? "进行中" : "待规划"}`,
        "tags: [性能基线, 架构评审]",
        "---",
        "",
        `# 合成项目记录 ${i}`,
        "",
        `第 ${i} 号合成工作项，关联 [[架构设计/index]] 与 [[欢迎使用 Vellum]]，用于同源检索与落盘压测。`,
        "",
        `- [ ] 跟进里程碑检验项 ${i}`,
        padding,
      ].join("\n"),
    );
  }
  return vaultDir;
}

/**
 * Sample Windows process tree memory (root PID + all descendant processes including msedgewebview2.exe).
 */
function sampleProcessTreeMemory(rootPid) {
  const psScript = `
    $rootId = [int]$env:VELLUM_ROOT_PID
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount
    $byParent = @{}
    foreach ($p in $all) {
      $pp = [int]$p.ParentProcessId
      if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.Generic.List[object] }
      $byParent[$pp].Add($p)
    }
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($rootId)
    $visited = New-Object System.Collections.Generic.HashSet[int]
    $tree = New-Object System.Collections.Generic.List[object]
    $byId = @{}
    foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }
    while ($queue.Count -gt 0) {
      $cur = $queue.Dequeue()
      if (-not $visited.Add($cur)) { continue }
      if ($byId.ContainsKey($cur)) { $tree.Add($byId[$cur]) }
      if ($byParent.ContainsKey($cur)) {
        foreach ($ch in $byParent[$cur]) { $queue.Enqueue([int]$ch.ProcessId) }
      }
    }
    $rustWs = 0L; $rustPriv = 0L; $wvWs = 0L; $wvPriv = 0L; $wvCount = 0
    foreach ($item in $tree) {
      if ($item.Name -match 'webview2|msedge') {
        $wvWs += [int64]$item.WorkingSetSize
        $wvPriv += [int64]$item.PrivatePageCount
        $wvCount++
      } else {
        $rustWs += [int64]$item.WorkingSetSize
        $rustPriv += [int64]$item.PrivatePageCount
      }
    }
    [ordered]@{
      processCount = $tree.Count
      webviewProcessCount = $wvCount
      rustWorkingSetMB = [math]::Round($rustWs / 1MB, 2)
      rustPrivateMB = [math]::Round($rustPriv / 1MB, 2)
      webview2WorkingSetMB = [math]::Round($wvWs / 1MB, 2)
      webview2PrivateMB = [math]::Round($wvPriv / 1MB, 2)
      totalWorkingSetMB = [math]::Round(($rustWs + $wvWs) / 1MB, 2)
      totalPrivateMB = [math]::Round(($rustPriv + $wvPriv) / 1MB, 2)
    } | ConvertTo-Json -Compress
  `;
  const raw = execFileSync("powershell.exe", ["-NoProfile", "-Command", psScript], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, VELLUM_ROOT_PID: String(rootPid) },
  }).trim();
  const value = JSON.parse(raw);
  assert(value.webviewProcessCount > 0 && value.rustPrivateMB > 0, "Incomplete desktop process tree");
  return value;
}

async function waitCdpReady(port, child) {
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 1200; i++) {
    if (child.exitCode !== null) {
      throw new Error(`Desktop process exited early with code ${child.exitCode}`);
    }
    if (await fetch(`${base}/json/version`).then((r) => r.ok, () => false)) {
      return base;
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for desktop WebView2 CDP on port ${port}`);
}

/**
 * Measure 1 cold desktop launch (with empty .vellum derived index & fresh WebView2 profile)
 * -> editor ready & accepts keyboard character input.
 */
async function measureSingleDesktopStartupToInput(baseTempDir, sourceVaultDir, runIdx) {
  const runDir = fs.mkdtempSync(path.join(baseTempDir, `cold-${runIdx}-`));
  const welcomePath = path.join(sourceVaultDir, "欢迎使用 Vellum.md");
  const welcomeOrig = fs.readFileSync(welcomePath);
  fs.rmSync(path.join(sourceVaultDir, ".vellum"), { recursive: true, force: true });
  const wvDir = path.join(runDir, "wv2");
  const cdpPort = await require("./free-port.cjs")();
  const aiCfg = path.join(runDir, "ai_config.json");

  const t0 = performance.now();
  const child = spawn(desktopExe, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      VELLUM_VAULT: sourceVaultDir,
      VELLUM_AI_CONFIG: aiCfg,
      WEBVIEW2_USER_DATA_FOLDER: wvDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-debugging-address=127.0.0.1`,
    },
  });
  let browser;
  try {
    const cdpBase = await waitCdpReady(cdpPort, child);
    browser = await chromium.connectOverCDP(cdpBase);
    const ctx = browser.contexts()[0];
    const page = ctx.pages()[0] || (await ctx.waitForEvent("page"));
    await page.locator(".vellum-sidebar").waitFor({ timeout: 45000 });
    const editor = page.locator(".tiptap").first();
    await editor.waitFor({ timeout: 25000 });
    await editor.click();
    const probeToken = `输入就绪${runIdx}`;
    await page.keyboard.insertText(probeToken);
    await editor.getByText(probeToken).first().waitFor({ timeout: 10000 });
    return round1(performance.now() - t0);
  } finally {
    try { await browser?.close(); } catch {}
    child.kill();
    await delay(200);
    fs.writeFileSync(welcomePath, welcomeOrig);
    fs.rmSync(path.join(sourceVaultDir, ".vellum"), { recursive: true, force: true });
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Measure HTTP API open, FTS5 search, disk save, and database table/board (7 runs each) + cold server index startup.
 */
async function measureServerOperations(baseTempDir, sourceVaultDir) {
  const runDir = fs.mkdtempSync(path.join(baseTempDir, "srv-"));
  const welcomePath = path.join(sourceVaultDir, "欢迎使用 Vellum.md");
  const welcomeOrig = fs.readFileSync(welcomePath);
  fs.rmSync(path.join(sourceVaultDir, ".vellum"), { recursive: true, force: true });
  const port = await require("./free-port.cjs")();
  const origin = `http://127.0.0.1:${port}`;
  const aiCfg = path.join(runDir, "ai_config.json");

  const tStart = performance.now();
  const proc = spawn(serverExe, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      VELLUM_PORT: String(port),
      VELLUM_VAULT: sourceVaultDir,
      VELLUM_AI_CONFIG: aiCfg,
    },
  });

  try {
    let info = null;
    for (let i = 0; i < 1200 && proc.exitCode === null; i++) {
      try {
        const r = await fetch(`${origin}/api/vault/info`);
        if (r.ok) {
          info = await r.json();
          break;
        }
      } catch {}
      await delay(50);
    }
    if (!info) throw new Error("vellum-server failed to become ready");
    const serverIndexStartupMs = round1(performance.now() - tStart);

    const sessResp = await fetch(`${origin}/api/session`, { headers: { Origin: origin } });
    const { token } = await sessResp.json();
    const headers = {
      Origin: origin,
      "X-Vellum-Token": token || "",
      "Content-Type": "application/json",
    };

    const getJson = async (p) => {
      const r = await fetch(origin + p, { headers });
      if (!r.ok) throw new Error(`GET ${p} failed: ${r.status}`);
      return r.json();
    };

    if (longNotes) {
      assert.equal(info.note_count, 1034);
      const t0 = performance.now();
      const tree = await getJson("/api/vault/tree");
      const treeMs = round1(performance.now() - t0);
      assert(JSON.stringify(tree).includes("合成项目记录 1023"));
      const [peakWorkingSetMiB, peakPrivateMiB] = execFileSync("powershell.exe", [
        "-NoProfile", "-Command",
        "$p = Get-Process -Id $env:VELLUM_ROOT_PID -ErrorAction Stop; $p.PeakWorkingSet64; $p.PeakPagedMemorySize64",
      ], { encoding: "utf8", windowsHide: true, env: { ...process.env, VELLUM_ROOT_PID: String(proc.pid) } })
        .trim().split(/\s+/).map(n => round1(Number(n) / 1024 ** 2));
      assert(peakWorkingSetMiB > 0 && peakPrivateMiB > 0);
      return { noteCount: info.note_count, serverIndexStartupMs, treeMs, peakWorkingSetMiB, peakPrivateMiB };
    }
    const openRaw = [];
    const searchRaw = [];
    const saveRaw = [];
    const tableRaw = [];
    const boardRaw = [];

    for (let i = 0; i < 7; i++) {
      let t = performance.now();
      await getJson("/api/notes/read?path=" + encodeURIComponent("欢迎使用 Vellum.md"));
      openRaw.push(round1(performance.now() - t));

      const q = info.note_count > 50 ? "合成项目记录" : "架构设计";
      t = performance.now();
      const hits = await getJson(`/api/search?q=${encodeURIComponent(q)}&limit=20`);
      assert.ok(Array.isArray(hits) && hits.length > 0);
      searchRaw.push(round1(performance.now() - t));

      t = performance.now();
      await getJson("/api/db/query?path=" + encodeURIComponent("研发路线图/_database.json") + "&view=table");
      tableRaw.push(round1(performance.now() - t));

      t = performance.now();
      await getJson("/api/db/query?path=" + encodeURIComponent("研发路线图/_database.json") + "&view=board");
      boardRaw.push(round1(performance.now() - t));
    }

    // 7 sequential real disk saves with optimistic concurrency base_raw + FTS5 update
    let currentDoc = await getJson("/api/notes/read?path=" + encodeURIComponent("欢迎使用 Vellum.md"));
    for (let i = 0; i < 7; i++) {
      const nextBody = `${currentDoc.body.trimEnd()}\n\n压测保存记录-${i}\n`;
      const t = performance.now();
      const saveResp = await fetch(`${origin}/api/notes/save`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          path: "欢迎使用 Vellum.md",
          body: nextBody,
          properties: currentDoc.properties,
          base_raw: currentDoc.raw,
          vault_root: info.root_path,
        }),
      });
      if (!saveResp.ok) throw new Error(`Save failed: ${saveResp.status}`);
      currentDoc = await saveResp.json();
      saveRaw.push(round1(performance.now() - t));
    }

    return {
      noteCount: info.note_count,
      serverIndexStartupMs,
      openMs: { raw: openRaw, median: median(openRaw) },
      searchMs: { raw: searchRaw, median: median(searchRaw) },
      saveMs: { raw: saveRaw, median: median(saveRaw) },
      tableMs: { raw: tableRaw, median: median(tableRaw) },
      boardMs: { raw: boardRaw, median: median(boardRaw) },
    };
  } finally {
    proc.kill();
    await delay(200);
    fs.writeFileSync(welcomePath, welcomeOrig);
    fs.rmSync(path.join(sourceVaultDir, ".vellum"), { recursive: true, force: true });
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * 17-03 & 17-04: Verify first-screen loaded chunks (raw + gzip bytes, GraphView lazy loading, empty state, vault switch)
 * AND measure full desktop process-tree memory (Vellum.exe + WebView2) at Ready, Idle 60s, and across 20 Vault Switches!
 */
async function measureFirstScreenAndDesktopMemory(baseTempDir, vault500Template) {
  const runDir = fs.mkdtempSync(path.join(baseTempDir, "mem-"));
  const vaultA = path.join(runDir, "vaultA-500");
  fs.cpSync(vault500Template, vaultA, { recursive: true });
  fs.writeFileSync(path.join(vaultA, "内存基准甲库标记.md"), "# 内存基准甲库标记\n");
  const vaultB = createSyntheticVault(runDir, 0, "内存基准乙库标记");

  const wvDir = path.join(runDir, "wv2");
  const cdpPort = await require("./free-port.cjs")();
  const aiCfg = path.join(runDir, "ai_config.json");

  // Also inspect static dist/assets chunk sizes for exact gzip accounting
  const distDir = packaged || fs.existsSync(path.join(binDir, "dist", "assets"))
    ? path.join(binDir, "dist", "assets")
    : path.resolve("dist", "assets");
  assert(fs.existsSync(distDir), "Missing candidate frontend assets");
  const assetStats = new Map();
  if (fs.existsSync(distDir)) {
    for (const f of fs.readdirSync(distDir)) {
      const full = path.join(distDir, f);
      if (fs.statSync(full).isFile()) {
        const buf = fs.readFileSync(full);
        assetStats.set(f, {
          bytes: buf.length,
          gzipBytes: zlib.gzipSync(buf).length,
        });
      }
    }
  }

  const child = spawn(desktopExe, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      VELLUM_VAULT: vaultA,
      VELLUM_AI_CONFIG: aiCfg,
      WEBVIEW2_USER_DATA_FOLDER: wvDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-debugging-address=127.0.0.1`,
    },
  });

  let browser;
  try {
    const cdpBase = await waitCdpReady(cdpPort, child);
    browser = await chromium.connectOverCDP(cdpBase);
    const ctx = browser.contexts()[0];
    const page = ctx.pages()[0] || (await ctx.waitForEvent("page"));
    await page.locator(".vellum-sidebar").waitFor({ timeout: 20000 });
    await delay(600); // allow lazy post-mount _motion-features chunk to settle

    // 1. Inspect PerformanceResourceTiming entries loaded on initial first screen
    const loadedResources = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((r) => r.name)
        .filter((u) => u.includes("/assets/")),
    );
    const firstScreenModules = [];
    let firstScreenTotalBytes = 0;
    let firstScreenTotalGzipBytes = 0;
    for (const url of [...new Set(loadedResources)]) {
      const fileName = decodeURIComponent(url.split("/assets/")[1] || "").split("?")[0];
      const st = assetStats.get(fileName) || { bytes: 0, gzipBytes: 0 };
      firstScreenModules.push({ file: fileName, bytes: st.bytes, gzipBytes: st.gzipBytes });
      firstScreenTotalBytes += st.bytes;
      firstScreenTotalGzipBytes += st.gzipBytes;
    }
    const graphLoadedOnFirstScreen = firstScreenModules.some((m) => /^GraphView-/i.test(m.file));
    if (!skipFirstScreenGraphCheck) {
      assert.equal(
        graphLoadedOnFirstScreen,
        false,
        `GraphView must NOT load on first screen! Found: ${JSON.stringify(firstScreenModules)}`,
      );
    }

    // 2. Sample Ready memory & Idle 60s memory BEFORE opening extra modals
    const memReady = sampleProcessTreeMemory(child.pid);
    await delay(60000);
    const memIdle60s = sampleProcessTreeMemory(child.pid);

    // 3. Verify Local Graph on-demand lazy load, 0-link empty state, linked state, and vault switch (17-03)
    await page.locator(".tree-label").filter({ hasText: "内存基准甲库标记" }).first().click();
    await page.locator(".tiptap").getByText("内存基准甲库标记").first().waitFor();
    if (!(await page.locator(".vellum-inspector").isVisible())) {
      await page.keyboard.press("Control+Shift+Backslash");
      await page.locator(".vellum-inspector").waitFor();
    }
    await page.locator('.vellum-inspector-tabs button[aria-label="图谱"]').click();
    await page.locator(".local-graph-info").getByText("还没有关联，选中正文可添加页面链接。").waitFor({ timeout: 10000 });
    await page.locator(".vellum-inspector canvas").first().waitFor({ timeout: 10000 });

    await page.locator(".tree-label").filter({ hasText: "欢迎使用 Vellum" }).first().click();
    await page.locator(".local-graph-info").getByText("点击节点打开笔记，拖动可整理位置").waitFor({ timeout: 10000 });

    const afterGraphResources = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((r) => r.name)
        .filter((u) => u.includes("/assets/")),
    );
    const graphChunkEntry = [...assetStats.entries()].find(([k]) => /^GraphView-.*\.js$/i.test(k));
    const graphLoadedAfterClick = afterGraphResources.some((u) => /\/assets\/GraphView-/i.test(u));
    if (!skipFirstScreenGraphCheck) {
      assert.equal(graphLoadedAfterClick, true, "GraphView chunk must load on demand when local graph opens");
    }

    // 4. Perform 20 consecutive vault switches (A -> B -> A ... x20) and sample process-tree memory!
    await page.keyboard.press("Control+Comma");
    await page.locator(".vellum-modal").waitFor();
    await page.getByRole("button", { name: /知识库与索引/ }).click();

    const cdp = await ctx.newCDPSession(page);
    const sample = async () => ({
      dom: await cdp.send("Memory.getDOMCounters"),
      heap: await cdp.send("Runtime.getHeapUsage"),
      ...sampleProcessTreeMemory(child.pid),
    });
    const beforeSwitch = await sample();
    const cycles = [];
    for (let round = 1; round <= rounds; round++) {
      const switches20 = [];
      for (let step = 1; step <= 20; step++) {
        const toB = step % 2 === 1;
        const targetVault = toB ? vaultB : vaultA;
        const marker = toB ? "内存基准乙库标记" : "内存基准甲库标记";
        const start = performance.now();
        await page.locator(".vellum-modal input.vellum-input").first().fill(targetVault);
        await page.getByRole("button", { name: "切换 Vault" }).click();
        await page.locator(".vellum-sidebar").getByText(marker).first().waitFor({ timeout: 20000 });
        const switchMs = round1(performance.now() - start);
        if (step === 1 || step % 5 === 0) {
          await delay(250);
          switches20.push({
            switchNumber: (round - 1) * 20 + step,
            switchMs,
            activeVault: toB ? "small-12" : "synthetic-512",
            ...await sample(),
          });
        }
      }
      // Observe natural reclamation with the same vault active. Do not force GC.
      await delay(15000);
      const settled = await sample();
      cycles.push({ switches20, settled });
      console.log("Memory after", round * 20, "switches (private MiB, immediate / 15s idle):",
        switches20.at(-1).totalPrivateMB, settled.totalPrivateMB);
    }
    let afterSwitchIdle60s;
    if (argv.includes("--idle-after-switches")) {
      await delay(45000);
      afterSwitchIdle60s = await sample();
      console.log("Final vault after 60s idle (private MiB):", afterSwitchIdle60s.totalPrivateMB);
    }
    await page.locator(".vellum-modal .vellum-icon-btn").first().click();
    await page.locator(".vellum-modal").waitFor({ state: "hidden" });

    // Verify local graph rendered cleanly on the switched vault and hides cleanly when all tabs close
    await page.locator(".vellum-inspector canvas").first().waitFor({ timeout: 10000 });
    while ((await page.locator(".vellum-tabbar .vellum-tab-close").count()) > 0) {
      await page.locator(".vellum-tabbar .vellum-tab-close").first().click({ force: true });
    }
    await page.locator(".vellum-inspector").waitFor({ state: "hidden" });

    return {
      firstScreen: {
        moduleCount: firstScreenModules.length,
        totalBytes: firstScreenTotalBytes,
        totalGzipBytes: firstScreenTotalGzipBytes,
        graphLoadedOnFirstScreen,
        graphLoadedOnDemand: graphLoadedAfterClick,
        graphChunk: graphChunkEntry
          ? { file: graphChunkEntry[0], ...graphChunkEntry[1] }
          : null,
        modules: firstScreenModules,
      },
      processTreeMemory: {
        ready: memReady,
        idle60s: memIdle60s,
        beforeSwitch,
        ...cycles[0],
        additionalRounds: cycles.slice(1),
        afterSwitchIdle60s,
      },
    };
  } finally {
    try { await browser?.close(); } catch {}
    child.kill();
    await delay(200);
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
  }
}

(async () => {
  fs.mkdirSync("target", { recursive: true });
  const benchRoot = fs.mkdtempSync(path.resolve("target", "vellum-bench-"));
  try {
    const envInfo = collectMachineEnvironment();
    console.log("Benchmark environment:", JSON.stringify(envInfo));

    if (longNotes) {
      const tpl = createSyntheticVault(benchRoot, 1024);
      const nativeIndex = await measureServerOperations(benchRoot, tpl);
      console.log("PASS long-note index & tree:", nativeIndex);
      if (outPath) {
        fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
        fs.writeFileSync(path.resolve(outPath), JSON.stringify({environment: envInfo, nativeIndex}, null, 2) + "\n");
      }
      return;
    }
    const vaultsByExtra = {};
    const sizeResults = [];

    for (const extra of memoryOnly ? [500] : [0, 500, 5000]) {
      const tpl = createSyntheticVault(benchRoot, extra);
      vaultsByExtra[extra] = tpl;
      if (memoryOnly) continue;

      const startupRaw = [];
      for (let r = 0; r < 7; r++) {
        startupRaw.push(await measureSingleDesktopStartupToInput(benchRoot, tpl, `${extra}-${r}`));
      }

      const srvOps = await measureServerOperations(benchRoot, tpl);
      const entry = {
        extraSyntheticNotes: extra,
        totalNotes: srvOps.noteCount,
        desktopStartupToInputMs: {
          raw: startupRaw,
          median: median(startupRaw),
        },
        serverColdIndexStartupMs: srvOps.serverIndexStartupMs,
        openMs: srvOps.openMs,
        searchMs: srvOps.searchMs,
        saveMs: srvOps.saveMs,
        tableMs: srvOps.tableMs,
        boardMs: srvOps.boardMs,
      };
      sizeResults.push(entry);
      console.log(`PASS vault benchmark (+${extra} synthetic, total=${srvOps.noteCount}):`, JSON.stringify({
        startupMedianMs: entry.desktopStartupToInputMs.median,
        openMedianMs: entry.openMs.median,
        searchMedianMs: entry.searchMs.median,
        saveMedianMs: entry.saveMs.median,
        tableMedianMs: entry.tableMs.median,
        boardMedianMs: entry.boardMs.median,
      }));
    }

    const uiAndMem = await measureFirstScreenAndDesktopMemory(benchRoot, vaultsByExtra[500]);
    console.log("PASS first-screen chunks & process-tree memory (ready / idle 60s / 20 switches):", JSON.stringify({
      firstScreenGzipKB: round1(uiAndMem.firstScreen.totalGzipBytes / 1024),
      graphChunkGzipKB: uiAndMem.firstScreen.graphChunk ? round1(uiAndMem.firstScreen.graphChunk.gzipBytes / 1024) : null,
      readyTreeWS_MB: uiAndMem.processTreeMemory.ready.totalWorkingSetMB,
      idle60sTreeWS_MB: uiAndMem.processTreeMemory.idle60s.totalWorkingSetMB,
      switch20TreeWS_MB: uiAndMem.processTreeMemory.switches20.at(-1)?.totalWorkingSetMB,
    }));

    const fullReport = {
      environment: envInfo,
      vaultBenchmarks: sizeResults,
      firstScreen: uiAndMem.firstScreen,
      processTreeMemory: uiAndMem.processTreeMemory,
    };

    if (outPath) {
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(path.resolve(outPath), JSON.stringify(fullReport, null, 2) + "\n");
    }
  } finally {
    await delay(200);
    try { fs.rmSync(benchRoot, { recursive: true, force: true }); } catch {}
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
