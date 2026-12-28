import {fileTab, loadLayout, reorder, restorable, saveLayout, travel, visit, type Closed, type Layout} from "../lib/workspaceSession";
import {flushPages, refreshPages} from "../lib/drafts";
import { create } from "zustand";
import { vellumApi } from "../lib/api";
import type { Locale } from "../lib/i18n";
import {
  CORE_PLUGINS,
  loadExternalPlugins,
  type RegisteredCommand,
} from "../lib/pluginRuntime";
import type {
  AiSettings,
  CssSnippet,
  NoteDocument,
  PluginManifest,
  TabKind,
  TagCount,
  ThemeFile,
  VaultInfo,
  VaultTreeNode,
  WorkspacePane,
  WorkspaceTab,
} from "../types/vellum";

export type RightInspectorTab =
  | "outline"
  | "backlinks"
  | "graph"
  | "properties"
  | "history"
  | "ai"
  | null;

export interface ToastItem {
  id: string;
  message: string;
  kind: "info" | "success" | "error";
}

interface WorkspaceState {
  ready: boolean;
  loading: boolean;
  error: string | null;
  vaultInfo: VaultInfo | null;
  tree: VaultTreeNode[];
  tags: TagCount[];
  bookmarks: string[];
  activeNoteDoc: NoteDocument | null;
  jump?: {path:string;root:string;line:number;text:string;pane:string};
  linkJump?: import("../lib/pageLinks").Destination & {path:string;root?:string;pane:string};
  revision: number;

  // Layout & Panes
  sidebarOpen: boolean;
  panes: WorkspacePane[];
  activePaneId: string;
  sidePeekPath: string | null;
  peekMode: "side" | "center";
  rightTab: RightInspectorTab;

  // Appearance & i18n
  theme: "light" | "dark";
  airy:boolean;
  setAiry:(airy:boolean)=>void;
  readingSize: number;
  setReadingSize: (size: number) => void;
  locale: Locale;

  // Plugins & AI
  corePlugins: Record<string, boolean>;
  externalPlugins: PluginManifest[];
  pluginCommands: RegisteredCommand[];
  snippets: CssSnippet[];
  customThemes: ThemeFile[];
  activeCustomThemeId: string | null;
  aiSettings: AiSettings | null;

  // Modals
  commandPaletteOpen: boolean;
  searchSeed?: string;
  creation?: import("../lib/pageActions").Creation;
  revealPath?: { path: string };
  newPageFocus?: string;
  converterOpen: boolean;
  converterDefaultTab: "export" | "import" | "batch";
  settingsOpen: boolean;
  settingsTab: "ai" | "mcp" | "plugins" | "appearance" | "general";
  trashOpen: boolean;

  toasts: ToastItem[];

  // Actions
  bootstrap: () => Promise<void>;
  refreshVault: (switched?: VaultInfo) => Promise<void>;
  setActiveNoteDoc: (doc: NoteDocument | null) => void;
  openItem: (
    kind: TabKind,
    path: string,
    title: string,
    icon?: string | null,
    inNewPane?: boolean,
    knowledge?: WorkspaceTab["knowledge"]
  ) => void;
  closed: Closed[];
  navigate: (direction: "back" | "forward", paneId?: string) => void;
  reopen: () => void;
  pinTab: (paneId: string, tabId: string) => void;
  moveTab: (paneId: string, from: string, to: string) => void;
  closeTab: (paneId: string, tabId: string, scope?: "one" | "others" | "right" | "pane") => Promise<void>;
  setActiveTab: (paneId: string, tabId: string) => void;
  setActivePane: (paneId: string) => void;
  splitCurrentPane: () => void;
  closePane: (paneId: string) => void;
  openSidePeek: (path: string | null, mode?: "side" | "center") => void;
  setRightTab: (tab: RightInspectorTab) => void;
  toggleSidebar: () => void;
  toggleBookmark: (path: string) => void;
  setTheme: (theme: "light" | "dark") => void;
  setLocale: (locale: Locale) => void;
  toggleCorePlugin: (id: string, enabled: boolean) => void;
  refreshPluginsAndCss: () => Promise<void>;
  setActiveCustomThemeId: (id: string | null) => void;
  setAiSettings: (s: AiSettings) => void;
  setCommandPaletteOpen: (open: boolean, seed?: string) => void;
  openConverter: (tab?: "export" | "import" | "batch") => void;
  setConverterOpen: (open: boolean) => void;
  openSettings: (tab?: "ai" | "mcp" | "plugins" | "appearance" | "general") => void;
  setSettingsOpen: (open: boolean) => void;
  setTrashOpen: (open: boolean) => void;
  notify: (message: string, kind?: "info" | "success" | "error") => void;
  bumpRevision: () => void;
}

function loadJsonLS<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const defaultCorePlugins: Record<string, boolean> = Object.fromEntries(
  CORE_PLUGINS.map((p) => [p.id, p.defaultEnabled])
);

export const bookmarksKey = (root: string) => `vellum.bookmarks.${root}`;
export const customThemeKey = (root: string) => `vellum.custom_theme.${root}`;

export function loadVaultBookmarks(root: string): string[] {
  if (!root || typeof window === "undefined") return [];
  try {
    const scoped = localStorage.getItem(bookmarksKey(root));
    if (scoped !== null) {
      const parsed = JSON.parse(scoped);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    }
    const legacy = localStorage.getItem("vellum_bookmarks");
    if (legacy !== null) {
      const parsed = JSON.parse(legacy);
      const list = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
      localStorage.setItem(bookmarksKey(root), JSON.stringify(list));
      localStorage.removeItem("vellum_bookmarks");
      return list;
    }
  } catch {}
  return [];
}

export function saveVaultBookmarks(root: string, bookmarks: string[]) {
  if (!root || typeof window === "undefined") return;
  try {
    localStorage.setItem(bookmarksKey(root), JSON.stringify(bookmarks));
  } catch {}
}

function loadVaultCustomTheme(root: string): string | null {
  if (!root || typeof window === "undefined") return null;
  try {
    const scoped = localStorage.getItem(customThemeKey(root));
    if (scoped !== null) return JSON.parse(scoped) as string | null;
    const legacy = localStorage.getItem("vellum_custom_theme");
    if (legacy !== null) {
      const id = JSON.parse(legacy) as string | null;
      localStorage.setItem(customThemeKey(root), JSON.stringify(id));
      localStorage.removeItem("vellum_custom_theme");
      return id;
    }
  } catch {}
  return null;
}

function saveVaultCustomTheme(root: string, id: string | null) {
  if (!root || typeof window === "undefined") return;
  try {
    localStorage.setItem(customThemeKey(root), JSON.stringify(id));
  } catch {}
}

function clearDynamicVaultCss() {
  if (typeof document === "undefined") return;
  const styleEl = document.getElementById("vellum-dynamic-css");
  if (styleEl) styleEl.textContent = "";
}

export const readingSizes = [15, 16, 18, 20];
const savedSize = loadJsonLS("vellum_reading_size", 16);
const initialTheme: "light" | "dark" =
  typeof window !== "undefined"
    ? loadJsonLS<"light" | "dark">(
        "vellum_theme",
        window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"
      )
    : "light";

function syncActiveNoteDoc(
  panes: WorkspacePane[],
  activePaneId: string,
  prev: NoteDocument | null,
): NoteDocument | null {
  const pane = panes.find((p) => p.id === activePaneId) || panes[0];
  const tab = pane?.tabs.find((t) => t.id === pane.activeTabId);
  if (!tab || tab.kind !== "note") return null;
  return prev?.path === tab.path ? prev : null;
}

let refreshSequence = 0;
let pluginSequence = 0;

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  ready: false,
  loading: true,
  error: null,
  vaultInfo: null,
  tree: [],
  tags: [],
  bookmarks: [],
  activeNoteDoc: null,
  revision: 0,

  sidebarOpen: typeof window === "undefined" || !window.matchMedia("(max-width: 850px)").matches,
  closed: [],
  panes: [{ id: "pane-1", tabs: [], activeTabId: null }],
  activePaneId: "pane-1",
  sidePeekPath: null,
  peekMode: "side",
  rightTab: typeof window !== "undefined" && window.matchMedia("(max-width: 1100px)").matches ? null : "outline",

  theme: initialTheme,
  airy:loadJsonLS("vellum_airy",false),
  setAiry:(airy)=>{set({airy});try{localStorage.setItem("vellum_airy",JSON.stringify(airy))}catch{}},
  readingSize: readingSizes.includes(savedSize) ? savedSize : 16,
  setReadingSize: (readingSize) => {
    if (!readingSizes.includes(readingSize)) return;
    set({ readingSize });
    try {
      localStorage.setItem("vellum_reading_size", JSON.stringify(readingSize));
    } catch {
      get().notify("无法记住正文字号，本次调整仅在当前窗口生效", "info");
    }
  },
  locale: loadJsonLS<Locale>("vellum_locale", "zh"),

  corePlugins: {
    ...defaultCorePlugins,
    ...loadJsonLS<Record<string, boolean>>("vellum_core_plugins", {}),
  },
  externalPlugins: [],
  pluginCommands: [],
  snippets: [],
  customThemes: [],
  activeCustomThemeId: null,
  aiSettings: null,

  commandPaletteOpen: false,
  converterOpen: false,
  converterDefaultTab: "export",
  settingsOpen: false,
  settingsTab: "ai",
  trashOpen: false,
  toasts: [],

  bootstrap: async () => {
    document.documentElement.setAttribute("data-theme", get().theme);
    set({ loading: true, error: null });
    try {
      const [vaultInfo, tree, tags, aiSettings] = await Promise.all([
        vellumApi.vaultInfo(),
        vellumApi.getTree(),
        vellumApi.listTags(),
        vellumApi.getAiSettings(),
      ]);
      const bookmarks = loadVaultBookmarks(vaultInfo.root_path);
      const activeCustomThemeId = loadVaultCustomTheme(vaultInfo.root_path);
      set({
        ...initialLayout(vaultInfo.root_path, tree),
        vaultInfo,
        tree,
        tags,
        aiSettings,
        bookmarks,
        activeCustomThemeId,
        ready: true,
        loading: false,
      });
      await get().refreshPluginsAndCss();

      // Subscribe to live Rust `notify` file-change events (e.g. external MCP edits from Cursor/Claude Code)
      if (!(window as unknown as { __vellumSubscribed?: boolean }).__vellumSubscribed) {
        (window as unknown as { __vellumSubscribed?: boolean }).__vellumSubscribed = true;
        let debounce: number | null = null;
        vellumApi.subscribeVaultChanges((paths) => {
          refreshPages(get().vaultInfo?.root_path||"", paths);
          if (debounce) window.clearTimeout(debounce);
          debounce = window.setTimeout(() => {
            void get().refreshVault();
          }, 450);
        });
      }

    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  refreshVault: async (switched) => {
    const ticket = ++refreshSequence;
    try {
      const [vaultInfo, tree, tags] = await Promise.all([
        switched ?? vellumApi.vaultInfo(),
        vellumApi.getTree(),
        vellumApi.listTags(),
      ]);
      if (ticket !== refreshSequence) return;
      if (get().vaultInfo?.root_path !== vaultInfo.root_path) {
        clearDynamicVaultCss();
        set({
          ...initialLayout(vaultInfo.root_path, tree),
          linkJump: undefined,
          activeNoteDoc: null,
          sidePeekPath: null,
          creation: undefined,
          revealPath: undefined,
          newPageFocus: undefined,
          jump: undefined,
          searchSeed: "",
          commandPaletteOpen: false,
          converterOpen: false,
          trashOpen: false,
          bookmarks: loadVaultBookmarks(vaultInfo.root_path),
          activeCustomThemeId: loadVaultCustomTheme(vaultInfo.root_path),
          externalPlugins: [],
          pluginCommands: [],
          snippets: [],
          customThemes: [],
          vaultInfo,
          tree,
          tags,
        });
        // The tree, tags and vault info above already belong to the new vault.
        // Keep the global AI configuration and existing change subscription.
        await get().refreshPluginsAndCss();
        return;
      }
      set((s) => ({ vaultInfo, tree, tags, revision: s.revision + 1 }));
    } catch (err) {
      if (ticket !== refreshSequence) return;
      if (switched) throw err;
      get().notify(`刷新 Vault 失败: ${err instanceof Error ? err.message : err}`, "error");
    }
  },

  setActiveNoteDoc: (doc) => { if (get().activeNoteDoc !== doc) set({ activeNoteDoc: doc }); },

  openItem: (kind, path, title, icon, inNewPane = false, knowledge) => {
    set((state) => {
      let panes = state.panes.map((p) => ({ ...p, tabs: [...p.tabs] }));
      let targetPaneId = state.activePaneId;

      if (inNewPane && panes.length < 3) {
        const newId = `pane-${Date.now()}`;
        panes.push({ id: newId, tabs: [], activeTabId: null });
        targetPaneId = newId;
      }

      const pane = panes.find((p) => p.id === targetPaneId) || panes[0];
      const existing = pane.tabs.find((t) => t.kind === kind && t.path === path);
      if (existing) {
        Object.assign(pane, visit(pane, existing.id));
        if (knowledge) pane.tabs=pane.tabs.map(t=>t===existing?{...t,knowledge,title}:t);
      } else {
        const newTab: WorkspaceTab = {
          knowledge,
          id: `${kind}:${path}:${Date.now()}`,
          kind,
          path,
          title,
          icon,
        };
        pane.tabs.push(newTab);
        Object.assign(pane, visit(pane, newTab.id));
      }
      return {
        panes,
        activePaneId: pane.id,
        activeNoteDoc: syncActiveNoteDoc(panes, pane.id, state.activeNoteDoc),
        ...(window.matchMedia("(max-width: 850px)").matches ? { sidebarOpen: false } : {}),
        ...(window.matchMedia("(max-width: 1100px)").matches ? { rightTab: null } : {}),
      };
    });
  },

  navigate: (direction, id) => set(s => {
    const activePaneId = id ?? s.activePaneId;
    const panes = s.panes.map(p => p.id === activePaneId ? travel(p, direction, s.tree) : p);
    return { panes, activePaneId, activeNoteDoc: syncActiveNoteDoc(panes, activePaneId, s.activeNoteDoc) };
  }),

  reopen: () => set(s => {
    const closed = s.closed.slice();
    while (closed.length) {
      const entry = closed.pop()!;
      const tab = fileTab(s.tree, entry.path);
      if (!tab) continue;
      const pane = s.panes.find(p => p.id === entry.pane) ?? s.panes.find(p => p.id === s.activePaneId)!;
      const existing = pane.tabs.find(t => t.path === entry.path);
      if (existing) continue;
      const tabs = pane.tabs.slice();
      tabs.splice(entry.index, 0, tab);
      const panes = s.panes.map(p => p === pane ? { ...visit(p, tab.id), tabs } : p);
      return { closed, panes, activePaneId: pane.id, activeNoteDoc: syncActiveNoteDoc(panes, pane.id, s.activeNoteDoc) };
    }
    return { closed };
  }),

  pinTab: (id, tab) => set(s => ({
    panes: s.panes.map(p => p.id !== id ? p : { ...p,
      tabs: p.tabs.map(t => t.id === tab ? { ...t, pinned: !t.pinned } : t) }),
  })),

  moveTab: (id, from, to) => set(s => ({
    panes: s.panes.map(p => p.id === id ? reorder(p, from, to) : p),
  })),

  closeTab: async (paneId, tabId, scope = "one") => {
    const before = get();
    const pane = before.panes.find(p => p.id === paneId);
    if (!pane || (scope === "pane" && before.panes.length === 1)) return;
    const index = pane.tabs.findIndex(t => t.id === tabId);
    if (index < 0 && scope !== "pane") return;
    const removed = pane.tabs.filter((t, i) => scope === "pane" || (!t.pinned &&
      (scope === "one" ? i === index : scope === "right" ? i > index : i !== index)));
    if (!removed.length && scope !== "pane") {
      if (scope === "one") before.notify("请先取消固定标签页");
      return;
    }
    const root = before.vaultInfo?.root_path || "";
    try {
      await flushPages(root, false, new Set(removed.filter(t => t.kind === "note").map(t => t.path)));
    } catch (err) {
      if (get().vaultInfo?.root_path === root) get().notify(String(err), "error");
      return;
    }
    set(s => {
      // Saving a title replaces pane/tab objects. Compare identity and path, not object references.
      const latest = s.panes.find(p => p.id === paneId);
      if (s.vaultInfo?.root_path !== root || !latest ||
          (scope === "pane" && (s.panes.length <= 1 || latest.tabs.length !== pane.tabs.length))) return s;
      const ids = new Set(removed.map(t => t.id));
      if (removed.some(t => !latest.tabs.some(u => u.id === t.id && u.path === t.path && u.pinned === t.pinned))) return s;
      const tabs = latest.tabs.filter(t => !ids.has(t.id));
      const old = latest.tabs.findIndex(t => t.id === latest.activeTabId);
      const activeTabId = tabs.find(t => t.id === latest.activeTabId)?.id ??
        tabs[Math.max(0, Math.min(old, tabs.length - 1))]?.id ?? null;
      const panes = tabs.length || s.panes.length === 1
        ? s.panes.map(p => p === latest ? { ...p, tabs, activeTabId } : p)
        : s.panes.filter(p => p !== latest);
      const activePaneId = panes.some(p => p.id === s.activePaneId) ? s.activePaneId : panes[0].id;
      const closed = [...s.closed, ...removed.filter(restorable).map(t => ({
        path: t.path, pane: paneId, index: pane.tabs.indexOf(t),
      }))].slice(-20);
      return { panes, closed, activePaneId, activeNoteDoc: syncActiveNoteDoc(panes, activePaneId, s.activeNoteDoc) };
    });
  },

  setActiveTab: (paneId, tabId) => {
    set((state) => {
      const panes = state.panes.map((p) => (p.id === paneId ? visit(p, tabId) : p));
      return {
        activePaneId: paneId,
        panes,
        activeNoteDoc: syncActiveNoteDoc(panes, paneId, state.activeNoteDoc),
      };
    });
  },

  setActivePane: (paneId) => {
    const s = get();
    if (s.activePaneId !== paneId) {
      set({
        activePaneId: paneId,
        activeNoteDoc: syncActiveNoteDoc(s.panes, paneId, s.activeNoteDoc),
      });
    }
  },

  splitCurrentPane: () => {
    const state = get();
    if (state.panes.length >= 3) {
      state.notify("最多同时支持 3 栏分屏", "info");
      return;
    }
    const curr = state.panes.find((p) => p.id === state.activePaneId) || state.panes[0];
    const currTab = curr.tabs.find((t) => t.id === curr.activeTabId);
    const newId = `pane-${Date.now()}`;
    const clonedTab: WorkspaceTab | null = currTab
      ? { ...currTab, id: `${currTab.kind}:${currTab.path}:${Date.now()}` }
      : null;

    set({
      panes: [
        ...state.panes,
        {
          id: newId,
          tabs: clonedTab ? [clonedTab] : [],
          activeTabId: clonedTab ? clonedTab.id : null,
        },
      ],
      activePaneId: newId,
    });
  },

  closePane: (paneId) => { void get().closeTab(paneId, "", "pane"); },

  openSidePeek: (path, mode = "side") => set({ sidePeekPath: path, peekMode: mode }),

  setRightTab: (tab) =>
    set((s) => ({
      rightTab: s.rightTab === tab || (tab === "ai" && !s.corePlugins.ai_copilot) ? null : tab,
    })),

  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),

  toggleBookmark: (path) => {
    set((s) => {
      const next = s.bookmarks.includes(path)
        ? s.bookmarks.filter((b) => b !== path)
        : [...s.bookmarks, path];
      saveVaultBookmarks(s.vaultInfo?.root_path || "", next);
      return { bookmarks: next };
    });
  },

  setTheme: (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("vellum_theme", JSON.stringify(theme));
    set({ theme });
  },

  setLocale: (locale) => {
    localStorage.setItem("vellum_locale", JSON.stringify(locale));
    set({ locale });
  },

  toggleCorePlugin: (id, enabled) => {
    set((s) => {
      const next = { ...s.corePlugins, [id]: enabled };
      localStorage.setItem("vellum_core_plugins", JSON.stringify(next));
      if (id === "ai_copilot" && !enabled && s.rightTab === "ai") {
        return { corePlugins: next, rightTab: null };
      }
      if (id === "study_hub" && !enabled) {
        let panes = s.panes.map((p) => {
          const tabs = p.tabs.filter((t) => t.kind !== "study");
          const activeTabId = tabs.some((t) => t.id === p.activeTabId)
            ? p.activeTabId
            : (tabs[tabs.length - 1]?.id ?? null);
          return { ...p, tabs, activeTabId };
        });
        if (panes.length > 1) {
          panes = panes.filter((p) => p.tabs.length > 0);
          if (panes.length === 0) panes = [{ id: "pane-1", tabs: [], activeTabId: null }];
        }
        const activePaneId = panes.some((p) => p.id === s.activePaneId) ? s.activePaneId : panes[0].id;
        return {
          corePlugins: next,
          panes,
          activePaneId,
          activeNoteDoc: syncActiveNoteDoc(panes, activePaneId, s.activeNoteDoc),
        };
      }
      return { corePlugins: next };
    });
  },

  refreshPluginsAndCss: async () => {
    const ticket = ++pluginSequence;
    const root = get().vaultInfo?.root_path;
    try {
      const [externalPlugins, snippets, customThemes] = await Promise.all([
        vellumApi.listPlugins(),
        vellumApi.listSnippets(),
        vellumApi.listThemes(),
      ]);
      if (ticket !== pluginSequence || get().vaultInfo?.root_path !== root) return;
      const { commands, errors } = loadExternalPlugins(externalPlugins, {
        notify: get().notify,
        getActiveNote: () => get().activeNoteDoc,
        openNote: (path) =>
          get().openItem("note", path, path.split("/").pop()?.replace(/\.md$/, "") || path),
      });
      if (errors.length > 0) {
        get().notify(`部分插件加载异常: ${errors[0]}`, "error");
      }

      // Inject enabled CSS snippets & active custom theme into <head>
      const styleId = "vellum-dynamic-css";
      let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = styleId;
        document.head.appendChild(styleEl);
      }
      const activeThemeCss =
        customThemes.find((t) => t.id === get().activeCustomThemeId)?.css || "";
      const snippetsCss = snippets
        .filter((s) => s.enabled)
        .map((s) => `/* snippet: ${s.name} */\n${s.content}`)
        .join("\n\n");
      styleEl.textContent = `${activeThemeCss}\n\n${snippetsCss}`;

      set({ externalPlugins, pluginCommands: commands, snippets, customThemes });
    } catch {
      // ignore if vault has no plugins yet
    }
  },

  setActiveCustomThemeId: (id) => {
    saveVaultCustomTheme(get().vaultInfo?.root_path || "", id);
    set({ activeCustomThemeId: id });
    void get().refreshPluginsAndCss();
  },

  setAiSettings: (aiSettings) => set({ aiSettings }),
  setCommandPaletteOpen: (commandPaletteOpen, searchSeed = "") => set({ commandPaletteOpen,searchSeed }),
  openConverter: (tab = "export") => set({ converterOpen: true, converterDefaultTab: tab }),
  setConverterOpen: (converterOpen) => set({ converterOpen }),
  openSettings: (tab = "ai") => set({ settingsOpen: true, settingsTab: tab }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setTrashOpen: (trashOpen) => set({ trashOpen }),

  notify: (message, kind = "info") => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.filter(t=>t.message!==message).slice(-2), { id, message, kind }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, kind==="success"?2200:3600);
  },

  bumpRevision: () => set((s) => ({ revision: s.revision + 1 })),
}));

function findFirstOpenable(
  nodes: VaultTreeNode[]
): { kind: TabKind; path: string; name: string; icon?: string | null } | null {
  // Prefer welcome note if present
  for (const n of nodes) {
    if (n.kind === "file" && n.name.includes("欢迎")) {
      return { kind: "note", path: n.path, name: n.name, icon: n.icon };
    }
  }
  for (const n of nodes) {
    if (n.kind === "file" || n.kind === "folder_note") {
      return { kind: "note", path: n.path, name: n.name, icon: n.icon };
    }
    if (n.kind === "database" || n.kind === "base") {
      return { kind: "database", path: n.path, name: n.name, icon: n.icon };
    }
    if (n.children.length > 0) {
      const inner = findFirstOpenable(n.children);
      if (inner) return inner;
    }
  }
  return null;
}

function initialLayout(root: string, tree: VaultTreeNode[]): Layout {
  const layout = loadLayout(root, tree);
  if (layout) return layout;
  const first = findFirstOpenable(tree);
  const tab: WorkspaceTab | undefined = first ? { ...first, title: first.name, id: "welcome" } : undefined;
  return { panes: [{ id: "pane-1", tabs: tab ? [tab] : [], activeTabId: tab?.id ?? null }],
    activePaneId: "pane-1", closed: [] };
}

useWorkspaceStore.subscribe((s, prev) => {
  if (s.ready && s.vaultInfo && (s.panes !== prev.panes || s.activePaneId !== prev.activePaneId || s.closed !== prev.closed))
    saveLayout(s.vaultInfo.root_path, s);
});
