type Position = { top?: number; from?: number; to?: number };
type Page = { path: string; pane: string; sourceMode?: boolean; rich?: Position; source?: Position };
const key = (root: string) => "vellum.positions.v1:" + root;
const id = (pane: string, path: string) => JSON.stringify([pane, path]);
const pages = new Map<string, Page>();
let currentRoot = "";
let timer: number | undefined;

function flush() {
  if (timer === undefined) return;
  window.clearTimeout(timer);
  timer = undefined;
  try { localStorage.setItem(key(currentRoot), JSON.stringify([...pages.values()])); } catch {}
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
}

function clean(value: Position | undefined) {
  const num = (n?: number) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  return { top: num(value?.top), from: num(value?.from), to: num(value?.to) };
}

function load(root: string) {
  if (currentRoot === root) return;
  flush();
  pages.clear();
  currentRoot = root;
  try {
    const raw = localStorage.getItem(key(root));
    if (!raw || raw.length > 512000) return;
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) return;
    for (const p of entries.slice(-200)) {
      if (typeof p?.path !== "string" || typeof p.pane !== "string") continue;
      pages.set(id(p.pane, p.path), { path: p.path, pane: p.pane, sourceMode: p.sourceMode === true,
        rich: clean(p.rich), source: clean(p.source) });
    }
  } catch {}
}

function schedule() {
  if (timer === undefined) timer = window.setTimeout(flush, 350);
}

export function readingPosition(root: string, pane: string, path: string) {
  load(root);
  const k = id(pane, path);
  const page: Page = pages.get(k) ?? { pane, path };
  function remember() {
    if (!root || root !== currentRoot || (pages.has(k) && pages.get(k) !== page)) return;
    pages.delete(k);
    pages.set(k, page);
    if (pages.size > 200) pages.delete(pages.keys().next().value!);
    schedule();
  }
  return {
    page,
    choose(source: boolean) {
      if (!!page.sourceMode === source) return;
      page.sourceMode = source;
      remember();
    },
    record(mode: "rich" | "source", value: Position) {
      page[mode] = { ...page[mode], ...value };
      remember();
    },
  };
}

export function movePositions(root: string, map: (path: string) => string) {
  load(root);
  const entries = [...pages.values()];
  pages.clear();
  for (const p of entries) {
    const path = map(p.path);
    if (path) pages.set(id(p.pane, path), path === p.path ? p : { ...p, path });
  }
  schedule();
}
