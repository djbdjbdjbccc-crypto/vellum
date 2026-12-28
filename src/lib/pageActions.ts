import { movePositions } from "./readingPositions";
import { updateHistory } from "./workspaceSession";
import { remember } from "./locations";
import type { VaultTreeNode } from "../types/vellum";
import { vellumApi } from "./api";
import { dropSessions, flushPages } from "./drafts";
import { saveVaultBookmarks, useWorkspaceStore } from "../stores/useWorkspaceStore";

export function settleEdits() {
  return flushPages(useWorkspaceStore.getState().vaultInfo?.root_path || "");
}

export function remapPages(map: Record<string, string>, renamed?: string, title?: string) {
  const root = useWorkspaceStore.getState().vaultInfo?.root_path || "";
  const oldPaths = Object.entries(map)
    .filter(([from, to]) => from !== to)
    .map(([from]) => from);
  dropSessions(root, oldPaths);
  remember(root, undefined, map);
  const path = (p: string) => map[p] ?? p;
  movePositions(root, path);
  useWorkspaceStore.setState((state) => {
    const bookmarks = state.bookmarks.map(path);
    saveVaultBookmarks(root, bookmarks);
    return {
      bookmarks,
      closed: state.closed.map(c => ({ ...c, path: path(c.path) })),
      sidePeekPath: state.sidePeekPath ? path(state.sidePeekPath) : null,
      panes: state.panes.map((p) => ({
        ...p,
        ...updateHistory(p, path),
        tabs: p.tabs.map((t) => ({
          ...t,
          path: path(t.path),
          title: path(t.path) === renamed && title ? title : t.title,
        })),
      })),
    };
  });
}

export type Creation = {
  kind?: "note" | "folder" | "database" | "canvas" | "guide";
  folder?: string;
  parent?: string;
};

export function startCreate(creation: Creation = {}) {
  useWorkspaceStore.setState({ creation, commandPaletteOpen: false });
}
export function createChild(parent: string) {
  startCreate({ parent });
}
export function reveal(path: string) {
  useWorkspaceStore.setState({ sidebarOpen: true, revealPath: { path } });
}
export async function makeNote(parent: string | undefined, folder: string, title: string, body: string) {
  const { tree } = useWorkspaceStore.getState();
  const page = parent && findTrail(tree, parent).at(-1);
  if (parent && !page) throw Error("父页面已移动，请重新选择");
  if (parent) await settleEdits();
  const existingFolder = page && page.kind === "folder_note" ? page.folder_path : undefined;
  const doc = await vellumApi.createNote(existingFolder || parent || folder || null, title, body);
  if (parent && !existingFolder && !parent.endsWith("/index.md")) {
    remapPages({ [parent]: parent.slice(0, -3) + "/index.md" });
  }
  return doc;
}

export function findTrail(tree: VaultTreeNode[], path: string): VaultTreeNode[] {
  for (const item of tree) {
    if (item.path === path) return [item];
    if (!item.children.length) continue;
    const trail = findTrail(item.children, path);
    if (trail.length) return [item, ...trail];
  }
  return [];
}
