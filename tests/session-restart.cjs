// Exercise a real desktop process restart with one isolated vault and WebView profile.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const { once } = require("node:events");
const exe = require("./resolve-binaries.cjs").resolveCandidateBinary("desktop");
const root = fs.mkdtempSync(path.resolve("target","restart-"));
const vault = path.join(root,"vault");
fs.mkdirSync(vault);
fs.writeFileSync(path.join(vault,"欢迎.md"),"# 欢迎使用");
const file = path.join(vault,"设计记录.md");
const body = Array.from({length:140},(_,i)=>"项目计划 "+i).join("\n\n");
fs.writeFileSync(file,body);
let previous;
async function launch(restart) {
  const port = await require("./free-port.cjs")();
  const url = "http://127.0.0.1:" + port;
  const app = spawn(exe, [], {windowsHide:true, stdio:"ignore", env:{
    ...process.env, VELLUM_VAULT:vault, VELLUM_AI_CONFIG:path.join(root,"ai_config.json"),
    WEBVIEW2_USER_DATA_FOLDER:path.join(root,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --remote-debugging-address=127.0.0.1",
  }});
  let browser;
  try {
    for(let i=0;i<80;i++) {
      if(await fetch(url+"/json/version").then(r=>r.ok).catch(()=>false)) break;
      await wait(150);
    }
    browser = await chromium.connectOverCDP(url);
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? await context.waitForEvent("page");
    page.setDefaultTimeout(12000);
    await page.locator(".vellum-sidebar").waitFor();
    if(!restart) {
      await page.locator(".tree-label").filter({hasText:"设计记录"}).click();
      await page.getByRole("button",{name:"源码",exact:true}).first().click();
      const scroll = page.locator(".cm-scroller");
      await scroll.waitFor();
      await page.waitForFunction(()=>document.querySelector(".cm-scroller")?.scrollHeight>2000);
      await scroll.evaluate(el => new Promise(resolve => requestAnimationFrame(() =>
        requestAnimationFrame(() => { el.scrollTop = 720; resolve(); }))));

      await wait(1100);
      previous = await scroll.evaluate(el=>el.scrollTop);
      console.log("Before restart",previous);
      assert(previous > 500);
    } else {
      await page.locator(".vellum-tab.active").filter({hasText:"设计记录"}).waitFor();
      assert.equal(await page.locator(".vellum-tab").count(),2);
      await page.locator(".cm-scroller").waitFor();
      await page.waitForFunction(y=>Math.abs((document.querySelector(".cm-scroller")?.scrollTop??0)-y)<25, previous);
      console.log("After restart",await page.locator(".cm-scroller").evaluate(el=>el.scrollTop));
      assert.equal(fs.readFileSync(file,"utf8"),body);
      console.log("PASS desktop process restart restores two tabs, source mode and scroll without changing Markdown");
    }
  } finally {
    await browser?.close().catch(()=>{});
    if(app.exitCode===null) {
      const stopped = once(app,"exit");
      app.kill();
      await stopped;
    }
  }
}
(async()=>{ await launch(false); await wait(1000); await launch(true); })().catch(e=>{console.error(e);process.exitCode=1;});
