import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionKey, saveLayout, loadLayout, travel, updateHistory, reorder, visit } from "../src/lib/workspaceSession.ts";
const db = new Map();
globalThis.localStorage = { getItem: k => db.get(k), setItem: (k,v) => db.set(k,v) };
const tree = ["a","b","c"].map(name => ({path:name+".md", name, kind:"file", children:[]}));
tree.push({ path:"project", name:"project", kind:"folder", children:[
  { name:"board", path:"project/_database.json", kind:"database", children:[] },
  { name:"map", path:"project/map.canvas", kind:"canvas", children:[] }
] });
const tabs = tree.slice(0,3).map(n => ({id:n.name, kind:"note", path:n.path, title:"private-title"}));
const pane = { id:"pane-1", activeTabId:"a", tabs };
const layout = {panes:[pane], activePaneId:pane.id, closed:[]};
test("persist metadata only and isolate vaults", () => {
  saveLayout("alpha",{ ...layout, panes:[{ ...pane, tabs:[...tabs,{id:"tmp",kind:"knowledge",path:"private-source",knowledge:"private"}] }] });
  assert(!db.get(sessionKey("alpha")).includes("private"));
  assert.equal(loadLayout("beta",tree),undefined);
  assert.equal(loadLayout("alpha",tree).panes[0].tabs.length,3);
  saveLayout("beta",{...layout,panes:[{...pane,tabs:[],activeTabId:null}]});
  assert.equal(loadLayout("beta",tree).panes[0].tabs.length,0);
});
test("only current tree files can restore, kinds and titles come from disk", () => {
  const paths = ["../lost","project","a.md","a.md","project/map.canvas","project/_database.json"];
  db.set(sessionKey("mixed"),JSON.stringify({panes:[{id:"pane-2", tabs:paths.map(path=>({path,kind:"graph",pinned:true})),active:"lost"}]}));
  const p = loadLayout("mixed",tree).panes[0];
  assert.deepEqual(p.tabs.map(t=>t.kind),["note","canvas","database"]);
  assert.equal(p.tabs[0].title,"a");
  assert(p.tabs[0].pinned);
  assert.equal(p.activeTabId,p.tabs[0].id);
});
test("invalid caches and unavailable storage do not block startup", () => {
  for(const raw of ["{","null",'{"panes":[null]}','{"panes":[{"id":"pane-1","tabs":[{}]}]}']) {
    db.set(sessionKey("broken"),raw);
    assert.equal(loadLayout("broken",tree),undefined);
  }
  const saved = globalThis.localStorage;
  try {
    globalThis.localStorage = undefined;
    saveLayout("x", layout);
    assert.equal(loadLayout("x",tree),undefined);
  } finally { globalThis.localStorage = saved; }
});
test("back and forward are pane-local, bounded and branch on new visits", () => {
  let p = visit(visit(pane,"b"),"c");
  p = travel(p,"back",tree);
  assert.equal(p.activeTabId,"b");
  assert.equal(travel(p,"forward",tree).activeTabId,"c");
  assert.deepEqual(visit(p,"a").forward,[]);
  for(let i=0;i<120;i++) p=visit(p, i%2?"b":"a");
  assert.equal(p.back.length,50);
  assert.equal(pane.back,undefined);
});
test("rename and trash rewrite both stacks; reorder preserves the active tab", () => {
  const p = {...pane,back:["b.md","old"],forward:["old","deleted"]};
  const history = updateHistory(p, path=>path==="old"?"new":path==="deleted"?"":path);
  assert.deepEqual(history,{back:["b.md","new"],forward:["new"]});
  const next = reorder(p,"a","c");
  assert.deepEqual(next.tabs.map(t=>t.id),["b","c","a"]);
  assert.equal(next.activeTabId,"a");
});
