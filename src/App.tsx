import { shortcut, showShortcuts, composing } from "./lib/shortcuts";
import { Shortcuts } from "./components/workspace/Shortcuts";
import { ActionDialogHost } from "./components/workspace/ActionDialog";
import { startCreate } from "./lib/pageActions";
import { readingSizes } from "./stores/useWorkspaceStore";
import { SurfacePresence, PeekSurface, Shade, Toast } from "./components/motion/SurfacePresence";
import { TextShimmer } from "./components/motion/TextShimmer";
import { WorkspaceStart, CreateDialog } from "./components/workspace/WorkspaceStart";
import "./styles/navigation.css";
import React, { useEffect } from "react";
import {
  Calendar,
  CheckSquare,
  Columns2,
  Database,
  ExternalLink,
  FileText,
  Frame,
  History,
  Languages,
  ListTree,
  Link2,
  Maximize2,
  Moon,
  Network,
  PanelLeft,
  Repeat,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { vellumApi } from "./lib/api";
import { t } from "./lib/i18n";
import { useWorkspaceStore } from "./stores/useWorkspaceStore";
import { DualModeEditor } from "./components/editor/DualModeEditor";
import { RightInspector } from "./components/sidebar/RightInspector";
import "./styles/pageLinks.css";
import { Sidebar } from "./components/sidebar/Sidebar";
import { CommandPalette } from "./components/workspace/CommandPalette";
import type { WorkspaceTab } from "./types/vellum";

const CanvasView = React.lazy(() =>
  import("./components/canvas/CanvasView").then((m) => ({ default: m.CanvasView })),
);
const ConverterModal = React.lazy(() =>
  import("./components/converter/ConverterModal").then((m) => ({ default: m.ConverterModal })),
);
const DatabaseView = React.lazy(() =>
  import("./components/database/DatabaseView").then((m) => ({ default: m.DatabaseView })),
);
const GraphView = React.lazy(() =>
  import("./components/graph/GraphView").then((m) => ({ default: m.GraphView })),
);
const SettingsModal = React.lazy(() =>
  import("./components/settings/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
const TasksView = React.lazy(() =>
  import("./components/workspace/TasksView").then((m) => ({ default: m.TasksView })),
);
const TrashModal = React.lazy(() =>
  import("./components/workspace/TrashModal").then((m) => ({ default: m.TrashModal })),
);

const brandIcon = new URL("../src-tauri/icons/icon.png", import.meta.url).href;

function Brand() {
  return <img src={brandIcon} alt="Vellum" width="30" height="30" draggable={false} />;
}

const StudyHub = React.lazy(() => import("./components/study/StudyHub"));
const Knowledge = React.lazy(() => import("./components/knowledge/Knowledge"));

export const App: React.FC = () => {
  const {
    ready,
    settingsOpen,
    converterOpen,
    trashOpen,
    loading,
    error,
    bootstrap,
    sidebarOpen,
    toggleSidebar,
    panes,
    activePaneId,
    setActivePane,
    setActiveTab,
    closeTab,
    splitCurrentPane,
    closePane,
    sidePeekPath,
    peekMode,
    openSidePeek,
    rightTab,
    setRightTab,
    theme,
    setTheme,
    locale,
    setLocale,
    corePlugins,
    openItem,
    setCommandPaletteOpen,
    openConverter,
    openSettings,
    setTrashOpen,
    refreshVault,
    notify,
    toasts,
  } = useWorkspaceStore();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const creation = useWorkspaceStore((s) => s.creation);
  const workspaceRoot = useWorkspaceStore((s) => s.vaultInfo?.root_path);
  const currentPane = panes.find((p) => p.id === activePaneId);
  const currentTab = currentPane?.tabs.find((t) => t.id === currentPane.activeTabId);
  const hideInspector =
    currentTab?.kind !== "note" && ["outline", "backlinks", "graph"].includes(rightTab || "");
  const [focusId, setFocusId] = React.useState<string>();
  const writing = !!focusId && currentTab?.id === focusId;
  useEffect(() => {
    setFocusId(undefined);
    document
      .querySelector(".vellum-pane[data-active=true] .vellum-tab.active")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [currentTab?.id]);
  useEffect(() => {
    const narrow = matchMedia("(max-width: 1100px)");
    const phone = matchMedia("(max-width: 850px)");
    const sync = () =>
      useWorkspaceStore.setState({
        sidebarOpen: !phone.matches,
        rightTab: narrow.matches ? null : "outline",
      });
    narrow.addEventListener("change", sync);
    phone.addEventListener("change", sync);
    return () => {
      narrow.removeEventListener("change", sync);
      phone.removeEventListener("change", sync);
    };
  }, []);
  const [help, showHelp] = React.useState(false);
  useEffect(() => {
    const openHelp = () => showHelp(true);
    function onKey(e: KeyboardEvent) {
      if (composing(e) || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      const s = useWorkspaceStore.getState();
      if (e.key === "Escape") {
        if (
          s.commandPaletteOpen ||
          document.querySelector(".writing-menu,.completion-list,[role=menu],.location-card")
        )
          return;
        if (s.trashOpen) s.setTrashOpen(false);
        else if (s.settingsOpen) s.setSettingsOpen(false);
        else if (s.converterOpen) s.setConverterOpen(false);
        else if (s.sidePeekPath) s.openSidePeek(null);
        else if (writing) setFocusId(undefined);
        return;
      }
      const action = shortcut(e);
      if (
        !action ||
        s.settingsOpen ||
        s.converterOpen ||
        s.trashOpen ||
        s.commandPaletteOpen ||
        document.querySelector(".tree-menu")
      )
        return;
      if (s.sidePeekPath && !["larger", "smaller", "theme"].includes(action)) return;
      const pane = s.panes.find((p) => p.id === s.activePaneId);
      const current = pane?.tabs.find((t) => t.id === pane.activeTabId);
      switch (action) {
        case "focus":
          if (current?.kind === "note") setFocusId(writing ? undefined : current.id);
          else return;
          break;
        case "newNote":
          startCreate({ kind: "note" });
          break;
        case "help":
          showShortcuts();
          break;
        case "settings":
          s.openSettings("general");
          break;
        case "sidebar":
          setFocusId(undefined);
          s.toggleSidebar();
          break;
        case "inspector":
        case "outline": {
          setFocusId(undefined);
          const tab = current?.kind === "note" ? "outline" : "ai";
          if (action === "outline" && current?.kind !== "note") return;
          useWorkspaceStore.setState({
            rightTab: action === "inspector" && s.rightTab && !hideInspector ? null : tab,
          });
          break;
        }
        case "daily":
          void handleDailyNote();
          break;
        case "graph":
          openItem("graph", "__global__", t(locale, "graphView"), "🕸️");
          break;
        case "theme":
          s.setTheme(s.theme === "dark" ? "light" : "dark");
          break;
        case "larger":
        case "smaller": {
          const i = readingSizes.indexOf(s.readingSize);
          const cur = i === -1 ? 1 : i;
          const nextIdx = Math.max(
            0,
            Math.min(readingSizes.length - 1, cur + (action === "larger" ? 1 : -1)),
          );
          if (readingSizes[nextIdx] !== s.readingSize) {
            s.setReadingSize(readingSizes[nextIdx]);
          }
          break;
        }
        case "prev":
        case "next":
        case "close": {
          if (!current || !pane) return;
          if (action === "close") s.closeTab(pane.id, current.id);
          else {
            const n = pane.tabs.length;
            s.setActiveTab(
              pane.id,
              pane.tabs[(pane.tabs.indexOf(current) + (action === "next" ? 1 : -1) + n) % n].id,
            );
          }
          break;
        }
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    }
    // Reserve registered global chords before CodeMirror sees them. Escape bubbles to local popovers first.
    const capture = (e: KeyboardEvent) => {
      if (e.key !== "Escape") onKey(e);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onKey(e);
    };
    window.addEventListener("vellum:shortcuts", openHelp);
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("vellum:shortcuts", openHelp);
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", escape);
    };
  }, [writing, hideInspector, locale, openItem]);

  const handleDailyNote = async () => {
    try {
      const doc = await vellumApi.openDailyNote();
      await refreshVault();
      openItem("note", doc.path, doc.title, doc.appearance.icon);
    } catch (e) {
      notify(String(e), "error");
    }
  };

  const renderTabIcon = (tab: WorkspaceTab) => {
    if (tab.icon) return <span style={{ fontSize: 13 }}>{tab.icon}</span>;
    switch (tab.kind) {
      case "database":
        return <Database size={13} />;
      case "canvas":
        return <Frame size={13} />;
      case "graph":
        return <Network size={13} />;
      case "tasks":
        return <CheckSquare size={13} />;
      default:
        return <FileText size={13} />;
    }
  };

  const renderTabBody = (tab: WorkspaceTab, paneId: string) => {
    switch (tab.kind) {
      case "note":
        return (
          <DualModeEditor
            key={tab.path}
            notePath={tab.path}
            paneId={paneId}
            writing={writing && paneId === activePaneId}
            toggleWriting={() => setFocusId(writing ? undefined : tab.id)}
          />
        );
      case "database":
        return <DatabaseView key={tab.path} dbPath={tab.path} />;
      case "canvas":
        return <CanvasView key={tab.path} canvasPath={tab.path} />;
      case "graph":
        return <GraphView key="global-graph" />;
      case "tasks":
        return <TasksView key="global-tasks" />;
      case "study":
        return (
          <React.Suspense fallback="载入课程…">
            <StudyHub />
          </React.Suspense>
        );
      case "knowledge":
        return (
          <React.Suspense fallback="读取知识库…">
            <Knowledge key={tab.path} target={tab.knowledge} />
          </React.Suspense>
        );
      default:
        return null;
    }
  };

  if (loading && !ready) {
    return (
      <div
        style={{
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          color: "var(--text-secondary)",
        }}
      >
        <div className="vellum-rail-brand" style={{ width: 42, height: 42, fontSize: 20 }}>
          <Brand />
        </div>
        <div style={{ fontWeight: 600 }}>正在加载 Vellum Rust 知识引擎...</div>
      </div>
    );
  }

  if (error && !ready) {
    return (
      <div
        style={{
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          padding: 24,
        }}
      >
        <div style={{ fontWeight: 700, color: "var(--danger)" }}>连接 Vellum Rust 引擎失败</div>
        <div style={{ fontSize: 13, color: "var(--text-muted)" }}>{error}</div>
        <button className="vellum-pill-btn primary" onClick={() => void bootstrap()}>
          重新连接
        </button>
      </div>
    );
  }

  return (
    <div className="vellum-shell" data-writing={writing}>
      {help && <Shortcuts close={() => showHelp(false)} />}
      {creation && <CreateDialog key={"create-" + workspaceRoot} request={creation} />}
      {/* Left Activity Rail */}
      <nav className="vellum-rail">
        <div className="vellum-rail-brand" title="Vellum">
          <Brand />
        </div>

        <button
          className={`vellum-icon-btn ${sidebarOpen ? "active" : ""}`}
          title="切换左侧导航树"
          onClick={toggleSidebar}
        >
          <PanelLeft size={16} />
        </button>

        <button
          className="vellum-icon-btn"
          title={t(locale, "searchPlaceholder")}
          onClick={() => setCommandPaletteOpen(true)}
        >
          <Search size={16} />
        </button>

        {corePlugins.daily_notes && (
          <button
            className="vellum-icon-btn"
            title={t(locale, "dailyNote")}
            onClick={() => void handleDailyNote()}
          >
            <Calendar size={16} />
          </button>
        )}

        {corePlugins.graph && (
          <button
            className="vellum-icon-btn"
            title={t(locale, "graphView")}
            onClick={() => openItem("graph", "__global__", t(locale, "graphView"), "🕸️")}
          >
            <Network size={16} />
          </button>
        )}

        <button
          className="vellum-icon-btn"
          title={t(locale, "allTasks")}
          onClick={() => openItem("tasks", "__tasks__", t(locale, "allTasks"), "✅")}
        >
          <CheckSquare size={16} />
        </button>

        {corePlugins.converter && (
          <button
            className="vellum-icon-btn"
            title="一键格式转换 (.md / .txt / .docx / .html / .csv / .pdf)"
            onClick={() => openConverter("export")}
          >
            <Repeat size={16} />
          </button>
        )}

        <button
          className="vellum-icon-btn"
          title="MCP 编程软件一键适配 (Cursor / Claude Code / VS Code / Windsurf)"
          onClick={() => openSettings("mcp")}
        >
          <Terminal size={16} />
        </button>

        <div style={{ flex: 1 }} />

        {corePlugins.history_git && (
          <button
            className={`vellum-icon-btn ${rightTab === "history" ? "active" : ""}`}
            title={t(locale, "historySync")}
            onClick={() => setRightTab("history")}
          >
            <History size={16} />
          </button>
        )}

        {corePlugins.ai_copilot && (
          <button
            className={`vellum-icon-btn ${rightTab === "ai" ? "active" : ""}`}
            title={t(locale, "aiCopilot")}
            onClick={() => setRightTab("ai")}
          >
            <Sparkles size={16} />
          </button>
        )}

        <button
          className="vellum-icon-btn"
          title={t(locale, "trash")}
          onClick={() => setTrashOpen(true)}
        >
          <Trash2 size={15} />
        </button>

        <button
          className="vellum-icon-btn"
          title={locale === "zh" ? "Switch to English" : "切换为简体中文"}
          onClick={() => setLocale(locale === "zh" ? "en" : "zh")}
        >
          <Languages size={15} />
        </button>

        <button
          className="vellum-icon-btn"
          title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        <button
          className="vellum-icon-btn"
          title={t(locale, "settings")}
          onClick={() => openSettings("ai")}
        >
          <Settings size={16} />
        </button>
      </nav>

      {/* Left Folder-Note & Database Sidebar */}
      <SurfacePresence>
        {sidebarOpen && (
          <Shade
            key="nav"
            className="panel-shade nav-shade"
            aria-label="收起导航"
            onClick={toggleSidebar}
          />
        )}
      </SurfacePresence>
      {sidebarOpen && <Sidebar key={workspaceRoot} />}

      {/* Main Multi-Tab Split-Pane Workspace */}
      <main className="vellum-main">
        <div className="vellum-panes">
          {panes.map((pane) => {
            const activeTab = pane.tabs.find((tb) => tb.id === pane.activeTabId) || null;
            const isFocused = pane.id === activePaneId;

            return (
              <section
                key={pane.id}
                className="vellum-pane"
                data-active={isFocused}
                onMouseDown={() => setActivePane(pane.id)}
              >
                {/* Pane Tab Bar */}
                <div className="vellum-tabbar">
                  <div className="tab-scroll">
                    {pane.tabs.map((tab) => {
                      const isActive = tab.id === pane.activeTabId;
                      return (
                        <div
                          key={tab.id}
                          className={`vellum-tab ${isActive ? "active" : ""}`}
                          onClick={() => setActiveTab(pane.id, tab.id)}
                        >
                          <button
                            type="button"
                            className="tab-label"
                            aria-current={isActive ? "page" : undefined}
                            title={tab.title}
                            onFocus={() => setActivePane(pane.id)}
                          >
                            {renderTabIcon(tab)}
                            <span>{tab.title}</span>
                          </button>
                          <button
                            className="vellum-tab-close"
                            aria-label={`关闭标签页 ${tab.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              closeTab(pane.id, tab.id);
                            }}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <div className="pane-tools">
                    {isFocused && !writing && activeTab?.kind === "note" && corePlugins.backlinks && (
                      <button
                        className="vellum-pill-btn page-connections-trigger"
                        title="查看此页的链接和引用"
                        aria-label="查看关联"
                        aria-pressed={rightTab === "backlinks" || rightTab === "graph"}
                        onClick={() => setRightTab(rightTab === "graph" ? null : "backlinks")}
                      >
                        <Link2 size={14} /> 关联
                      </button>
                    )}
                    {isFocused && activeTab?.kind === "note" && (
                      <button
                        className="vellum-icon-btn"
                        title="页面大纲"
                        aria-pressed={rightTab === "outline"}
                        onClick={() => setRightTab("outline")}
                      >
                        <ListTree size={16} />
                      </button>
                    )}
                    {isFocused && panes.length < 3 && (
                      <button
                        className="vellum-icon-btn"
                        style={{ width: 26, height: 26 }}
                        title="向右分屏对比编辑"
                        onClick={splitCurrentPane}
                      >
                        <Columns2 size={14} />
                      </button>
                    )}
                    {panes.length > 1 && (
                      <button
                        className="vellum-icon-btn"
                        style={{ width: 26, height: 26 }}
                        title="关闭此分屏"
                        onClick={() => closePane(pane.id)}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Active Tab Content */}
                <div className="pane-sheet" style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                  {activeTab ? (
                    <React.Suspense fallback={<TextShimmer>正在打开…</TextShimmer>}>
                      {renderTabBody(activeTab, pane.id)}
                    </React.Suspense>
                  ) : (
                    <WorkspaceStart daily={() => void handleDailyNote()} />
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </main>

      {/* Right Context Inspector */}
      <SurfacePresence>
        {rightTab && !hideInspector && !writing && (
          <Shade
            key="info"
            className="panel-shade info-shade"
            aria-label="收起右栏"
            onClick={() => setRightTab(null)}
          />
        )}
      </SurfacePresence>
      <RightInspector hidden={hideInspector || writing} />

      {/* Notion Side Peek / Center Peek Drawer */}
      <PeekSurface
        key={"peek-" + workspaceRoot}
        path={sidePeekPath}
        mode={peekMode}
        close={() => openSidePeek(null)}
      >
        {({ path, mode }) => (
          <>
            <div className="peek-bar">
              <span>
                {mode === "center" ? "Center" : "Side"} Peek · {path}
              </span>
              <button
                className="vellum-icon-btn"
                title={mode === "side" ? "切换为居中弹窗 (Center Peek)" : "切换为侧边预览 (Side Peek)"}
                onClick={() => openSidePeek(path, mode === "side" ? "center" : "side")}
              >
                {mode === "side" ? <Maximize2 size={13} /> : <Columns2 size={13} />}
              </button>
              <button
                className={mode === "side" ? "vellum-icon-btn" : "vellum-pill-btn"}
                title="在主工作区打开"
                onClick={() => {
                  openSidePeek(null);
                  openItem("note", path, path.split("/").pop()?.replace(/\.md$/, "") || path);
                }}
              >
                <ExternalLink size={13} />
                {mode === "center" && "全屏标签打开"}
              </button>
              <button
                className="vellum-icon-btn"
                aria-label="关闭预览"
                onClick={() => openSidePeek(null)}
              >
                <X size={14} />
              </button>
            </div>
            <div style={{ flex: 1, overflow: "hidden" }}>
              <DualModeEditor key={path} notePath={path} compact />
            </div>
          </>
        )}
      </PeekSurface>

      {/* Global Overlays */}
      <ActionDialogHost />
      <CommandPalette />
      <React.Suspense fallback={null}>
        <SurfacePresence>{converterOpen && <ConverterModal key="Converter" />}</SurfacePresence>
      </React.Suspense>
      <React.Suspense fallback={null}>
        <SurfacePresence key={workspaceRoot}>
          {settingsOpen && <SettingsModal key="Settings" />}
        </SurfacePresence>
      </React.Suspense>
      <React.Suspense fallback={null}>
        <SurfacePresence>{trashOpen && <TrashModal key="Trash" />}</SurfacePresence>
      </React.Suspense>

      {/* Toast Stack */}
      <div className="vellum-toast-stack">
        <SurfacePresence>
          {toasts.map((toast) => (
            <Toast
              key={toast.id}
              className="vellum-toast"
              style={{
                borderLeft: `3px solid ${
                  toast.kind === "success"
                    ? "var(--success)"
                    : toast.kind === "error"
                      ? "var(--danger)"
                      : "var(--accent)"
                }`,
              }}
            >
              <span>{toast.message}</span>
            </Toast>
          ))}
        </SurfacePresence>
      </div>
    </div>
  );
};

export default App;
