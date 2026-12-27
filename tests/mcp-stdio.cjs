// Drive one long-lived process against a temporary vault. No live IDE or user settings needed.
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const fs=require("node:fs");
const path=require("node:path");
const {createInterface}=require("node:readline");
fs.mkdirSync("target", { recursive: true });
const vault=fs.mkdtempSync(path.resolve("target","vellum-mcp-qa-"));
const file=path.join(vault,"项目.md");
fs.writeFileSync(file,"# 项目\n\nfirstdraft\n");
const binary=require("./resolve-binaries.cjs").resolveCandidateBinary("mcp",{allowPositional:true});
const child=spawn(binary,["--vault",vault],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
let id=0;
async function request(method,params={}){
 child.stdin.write(JSON.stringify({jsonrpc:"2.0",method,id:++id,params})+"\n");
 const {value}=await lines.next();
 const res=JSON.parse(value);
 assert.equal(res.id,id);
 assert(!res.error&&!res.result.isError,value);
 return res.result;
}
async function call(name,args){
 const r=await request("tools/call",{name,arguments:args});
 return JSON.parse(r.content[0].text);
}
async function main(){
 const init=await request("initialize",{protocolVersion:"2025-06-18",clientInfo:{name:"test",version:"1"},capabilities:{}});
 assert.equal(init.protocolVersion,"2025-06-18");
 child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
 const tools=await request("tools/list");
 assert.equal(tools.tools.filter(t=>t.annotations.readOnlyHint).length,9);
 console.log("PASS negotiation, notification, tools",tools.tools.length);
 assert.equal((await call("search_notes",{query:"firstdraft"})).length,1);
 fs.writeFileSync(file,"# 项目\n\nexternalrevision\n\n- [ ] 比对价格\n");
 assert.equal((await call("search_notes",{query:"externalrevision"})).length,1);
 assert.equal((await call("search_notes",{query:"firstdraft"})).length,0);
 assert.equal((await call("list_tasks",{only_open:true})).length,1);
 console.log("PASS same process detected external write and task");
 await call("patch_note",{path:"项目.md",old_text:"externalrevision",new_text:"accepted"});
 fs.writeFileSync(path.join(vault,"参考.md"),"[[项目]]");
 await call("rename_note",{path:"项目.md",new_name:"发布"});
 assert(fs.readFileSync(path.join(vault,"参考.md"),"utf8").includes("[[发布]]"));
 assert.equal((await call("search_notes",{query:"accepted"})).length,1);
 console.log("PASS patch, rename, cross-note rewrite and fresh search");
}
const timer=setTimeout(()=>{child.kill();throw Error("stdio timeout")},20000);
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{clearTimeout(timer);child.stdin.end()});
