// Smoke-test a packaged loopback server without opening the desktop or any IDE.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {setTimeout:sleep}=require("node:timers/promises");
fs.mkdirSync("target", { recursive: true });
const vault=fs.mkdtempSync(path.resolve("target","vellum-http-qa-"));
fs.writeFileSync(path.join(vault,"工作项目.md"),"projectanchor\n");
async function verify(){
const port=await require("./free-port.cjs")();
const base="http://127.0.0.1:"+port;
const binary=require("./resolve-binaries.cjs").resolveCandidateBinary("server",{allowPositional:true});
const server=spawn(binary,[],{windowsHide:true,stdio:"ignore",env:{...process.env,VELLUM_PORT:String(port),VELLUM_VAULT:vault}});
const post=(body,headers={})=>fetch(base+"/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream",...headers},body:JSON.stringify({jsonrpc:"2.0",...body})});

 try {
 let ready=false;
 for(let i=0;i<80;i++){
    assert.equal(server.exitCode,null);
    try{
     const info=await (await fetch(base+"/api/vault/info")).json();
     assert(info.root_path.endsWith(path.basename(vault)));ready=true;break;
    }catch{await sleep(100)}
 }
 assert(ready);
 const init=await post({method:"initialize",id:1,params:{protocolVersion:"2025-03-26"}});
 assert.equal(init.headers.get("mcp-protocol-version"),"2025-03-26");
 assert.equal((await init.json()).result.protocolVersion,"2025-03-26");
 const notification=await post({method:"notifications/initialized"},{"MCP-Protocol-Version":"2025-03-26"});
 assert.equal(notification.status,202);assert.equal(await notification.text(),"");
 for(const method of ["GET","DELETE"])assert.equal((await fetch(base+"/mcp",{method})).status,405);
 assert.equal((await post({method:"ping",id:2},{Origin:"https://example.org"})).status,403);
 assert.equal((await post({method:"ping",id:3},{"MCP-Protocol-Version":"bad"})).status,400);
 const res=await post({method:"tools/call",id:4,params:{name:"search_notes",arguments:{query:"projectanchor"}}},{Origin:"http://localhost:1420"});
 assert.equal(JSON.parse((await res.json()).result.content[0].text)[0].path,"工作项目.md");
 console.log("PASS HTTP version, empty 202, GET and DELETE 405, external origin 403, invalid header 400, loopback search");
 } finally { server.kill(); }
}
verify().catch(err=>{console.error(err);process.exitCode=1});
