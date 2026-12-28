import type { VaultTreeNode, WorkspacePane, WorkspaceTab } from "../types/vellum";

export type Closed = { path: string; pane: string; index: number };
export type Layout = { panes: WorkspacePane[]; activePaneId: string; closed: Closed[] };
export const sessionKey = (root: string) => "vellum.session.v1:" + root;
const fileKinds = new Set(["note", "database", "canvas"]);
export const restorable = (t: WorkspaceTab) => fileKinds.has(t.kind);
const indices = new WeakMap<VaultTreeNode[], Map<string, VaultTreeNode>>();
function indexOf(tree: VaultTreeNode[]) {
  let index = indices.get(tree);
  if (!index) {
    index = new Map();
    const queue = tree.slice();
    while (queue.length) {
      const node = queue.pop()!;
      if (node.kind !== "folder") index.set(node.path, node);
      for (const child of node.children) queue.push(child);
    }
    indices.set(tree, index);
  }
  return index;
}

let serial = 0;
export function fileTab(tree: VaultTreeNode[], path: string): WorkspaceTab | undefined {
  const node = indexOf(tree).get(path);
  if (!node) return;
  const kind = node.kind === "canvas" ? "canvas"
    : node.kind === "database" || node.kind === "base" ? "database" : "note";
  return { kind, path, id: "restored-" + ++serial, title: node.name, icon: node.icon };
}

export function saveLayout(root: string, state: Layout) {
  if (!root) return;
  const panes = state.panes.map(p => {
    const active = currentFile(p);
    const files = p.tabs.filter(restorable);
    const tabs = files.slice(0, 100);
    if (active && !tabs.includes(active)) tabs[99] = active;
    return { id: p.id, active: active?.path, tabs: tabs.map(t => ({ path: t.path, pinned: !!t.pinned })) };
  });
  try {
    localStorage.setItem(sessionKey(root), JSON.stringify({
      panes, activePaneId: state.activePaneId, closed: state.closed.slice(-20),
      empty: state.panes.every(p => !p.tabs.length),
    }));
  } catch { /* Full or disabled storage must never prevent editing. */ }
}

export function loadLayout(root: string, tree: VaultTreeNode[]): Layout | undefined {
  try {
    const raw = localStorage.getItem(sessionKey(root));
    if (!raw || raw.length > 512000) return;
    const data = JSON.parse(raw);
    if (!Array.isArray(data?.panes)) return;
    const panes: WorkspacePane[] = [];
    for (const p of data.panes.slice(0, 3)) {
      if (typeof p?.id !== "string" || !/^pane-\d{1,18}$/.test(p.id) ||
          panes.some(v => v.id === p.id) || !Array.isArray(p.tabs)) continue;
      const tabs: WorkspaceTab[] = [];
      const seen = new Set<string>();
      for (const item of p.tabs.slice(0, 100)) {
        if (typeof item?.path !== "string" || seen.has(item.path)) continue;
        const t = fileTab(tree, item.path);
        if (!t) continue;
        seen.add(t.path);
        tabs.push({ ...t, pinned: item.pinned === true });
      }
      if (!tabs.length && !(data.empty === true && p.tabs.length === 0)) continue;
      panes.push({ id: p.id, tabs, activeTabId: (tabs.find(t => t.path === p.active) ?? tabs[0])?.id ?? null });
    }
    if (!panes.length) return;
    const closed: Closed[] = [];
    if (Array.isArray(data.closed)) for (const c of data.closed.slice(-20)) {
      if (typeof c?.path === "string" && indexOf(tree).has(c.path) && Number.isSafeInteger(c.index))
        closed.push({ path: c.path, pane: panes.find(p => p.id === c.pane)?.id ?? panes[0].id, index: Math.max(0, c.index) });
    }
    return { panes, closed, activePaneId: panes.find(p => p.id === data.activePaneId)?.id ?? panes[0].id };
  } catch { return; }
}

export function currentFile(p: WorkspacePane) {
  return p.tabs.find(t => t.id === p.activeTabId && restorable(t));
}

function push(history: string[] = [], tab?: WorkspaceTab) {
  if (!tab || history.at(-1) === tab.path) return history;
  return [...history.slice(-49), tab.path];
}

export function visit(p: WorkspacePane, nextId: string) {
  if (nextId === p.activeTabId) return p;
  return { ...p, back: push(p.back, currentFile(p)), forward: [], activeTabId: nextId };
}

export function travel(p: WorkspacePane, direction: "back" | "forward", tree: VaultTreeNode[]) {
  const opposite = direction === "back" ? "forward" : "back";
  const stack = [...(p[direction] ?? [])];
  while (stack.length) {
    const path = stack.pop()!;
    const open = p.tabs.find(t => t.path === path && restorable(t));
    const target = open ?? fileTab(tree, path);
    if (!target || target.id === p.activeTabId) continue;
    return { ...p, [direction]: stack, [opposite]: push(p[opposite], currentFile(p)),
      tabs: open ? p.tabs : [...p.tabs, target], activeTabId: target.id };
  }
  return { ...p, [direction]: [] };
}

export function updateHistory(p: WorkspacePane, map: (path: string) => string) {
  return { back: p.back?.map(map).filter(Boolean), forward: p.forward?.map(map).filter(Boolean) };
}

export function reorder(p: WorkspacePane, from: string, to: string) {
  const tabs = p.tabs.slice();
  const i = tabs.findIndex(t => t.id === from);
  const j = tabs.findIndex(t => t.id === to);
  if (i < 0 || j < 0 || i === j) return p;
  tabs.splice(j, 0, ...tabs.splice(i, 1));
  return { ...p, tabs };
}
