// Run against an extracted portable package. Only touches a disposable vault and configs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync, spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { binDir, server, mcp, packaged } = require("./resolve-binaries.cjs").resolveAllCandidateBinaries();
const vault = fs.mkdtempSync(path.resolve("target", "MCP 甲库 Pat's #"));
const rpc = (method, id, params = {}) => ({ jsonrpc: "2.0", method, id, params });
const init = rpc("initialize", 1, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "qa", version: "1" } });
const query = rpc("tools/call", 2, { name: "search_notes", arguments: { query: "agentref" } });
const name = "本地项目.md";
const shell = process.env.VELLUM_PWSH || "pwsh";
const script = path.join(packaged ? binDir : process.cwd(), "scripts/install-mcp.ps1");
function run(command, args, env, input, expectFailure = false) {
  const p = spawnSync(command, args, { windowsHide: true, env, input, encoding: "utf8", timeout: 20000 });
  if (p.error) throw p.error;
  if (expectFailure) assert.notEqual(p.status, 0);
  else assert.equal(p.status, 0, p.stderr);
  return p.stdout;
}
function check(result) {
  assert.equal(JSON.parse(result.result.content[0].text)[0].path, name);
}
async function main() {
  const port = await require("./free-port.cjs")();
  const env = { ...process.env, VELLUM_PORT: String(port), VELLUM_VAULT: vault, VELLUM_AI_CONFIG: path.join(vault, "mock.json") };
  fs.writeFileSync(path.join(vault, name), "# agentref\n");
  const profiles = JSON.parse(run(mcp, ["--print-config", "--vault", vault], env));
  const urls = [];
  for (const id of ["deepseek-harness", "qoder", "workbuddy"]) {
    const profile = profiles.find(c => c.id === id);
    const yaml = id === "deepseek-harness";
    const field = (s, key) => JSON.parse(s.match(new RegExp("^    " + key + ": (.*)$", "m"))[1]);
    const local = yaml ? { command: field(profile.snippet, "command"), args: field(profile.snippet, "args") }
      : JSON.parse(profile.snippet).mcpServers.vellum;
    assert.equal(path.resolve(local.command), path.resolve(mcp));
    assert.deepEqual(local.args, ["--vault", vault]);
    const output = run(local.command, local.args, env, [init, rpc("notifications/initialized"), query].map(v => JSON.stringify(v)).join("\n") + "\n");
    check(output.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(v => v.id === 2));
    const url = yaml ? field(profile.http_snippet, "url") : JSON.parse(profile.http_snippet).mcpServers.vellum.url;
    assert.equal(url, "http://127.0.0.1:" + port + "/mcp");
    urls.push(url);
    const target = path.join(vault, id + ".json");
    const previous = '{"mcpServers":{"other":{"command":"unchanged"}}}';
    fs.writeFileSync(target, previous);
    const args = ["-NoProfile","-File",script,"-Binary",mcp,"-Vault",vault,"-Client",id,"-ConfigPath",target];
    const preview = run(shell, args.concat("-DryRun"), env);
    assert.ok(preview.replaceAll("\r","").includes(profile.snippet));
    assert.equal(fs.readFileSync(target, "utf8"), previous);
    run(shell, args, env, undefined, yaml);
    if (yaml) assert.equal(fs.readFileSync(target,"utf8"),previous);
    else {
      const installed = JSON.parse(fs.readFileSync(target, "utf8")).mcpServers;
      assert.deepEqual(installed.vellum, local);
      assert.equal(installed.other.command,"unchanged");
      assert.equal(fs.readFileSync(target+".bak","utf8"),previous);
    }
    console.log("PASS", id, "Stdio search, Unicode path and installer");
  }
  const child = spawn(server, [], { env, windowsHide: true, stdio: "ignore" });
  try {
    for (let i=0;i<100;i++) {
      assert.equal(child.exitCode, null);
      try { if ((await fetch(new URL("/api/vault/info", urls[0]))).ok) break; } catch {}
      await delay(100);
    }
    for (const url of urls) {
      const post = async body => fetch(url, { method:"POST", headers: { "Content-Type":"application/json", Accept:"application/json, text/event-stream" }, body:JSON.stringify(body) });
      assert.equal((await (await post(init)).json()).result.protocolVersion, "2025-06-18");
      check(await (await post(query)).json());
    }
    console.log("PASS all three generated HTTP endpoints, handshake and search");
  } finally { child.kill(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
