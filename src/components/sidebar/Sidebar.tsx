import { movePositions } from "../../lib/readingPositions";
import { updateHistory } from "../../lib/workspaceSession";
import { Location } from "../workspace/Location";
import { confirmDialog, invalidEntryName, promptDialog } from "../workspace/ActionDialog";
import { diskPath, copyPath, parentDir } from "../../lib/locations";
import { createPortal } from "react-dom";
import { Disclosure } from "../motion/Disclosure";
import { createChild, remapPages, settleEdits, findTrail, startCreate } from "../../lib/pageActions";
import { dropSessions } from "../../lib/drafts";
import React, { useState, useEffect, useRef } from "react";
import {
  ChevronRight,
  Database,
  FilePlus,
  FileText,
  Folder,
  Plus,
  CircleHelp,
  GraduationCap,
  Library,
  Frame,
  Pencil,
  Search,
  Star,
  Table2,
  Trash2,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { t } from "../../lib/i18n";
import { loadVaultBookmarks, saveVaultBookmarks, useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { TabKind, VaultTreeNode } from "../../types/vellum";

import { useShallow } from "zustand/react/shallow";

// Keep labels in the DOM for keyboard navigation and reveal. Only the row being
// used needs the three action buttons and their SVG subtrees.
function TreeRow({ children, actions, active, ...props }: React.HTMLAttributes<HTMLDivElement> & {
  active: boolean;
  actions: () => React.ReactNode;
}) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <div {...props}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      {children}
      {(hover || focused || active) && actions()}
    </div>
  );
}

export const Sidebar: React.FC = React.memo(function Sidebar() {
  const {
    vaultInfo,
    tree,
    tags,
    bookmarks,
    corePlugins,
    locale,
    panes,
    activePaneId,
    openItem,
    refreshVault,
    setCommandPaletteOpen,
    notify,
  } = useWorkspaceStore(useShallow((s) => ({
    vaultInfo: s.vaultInfo,
    tree: s.tree,
    tags: s.tags,
    bookmarks: s.bookmarks,
    corePlugins: s.corePlugins,
    locale: s.locale,
    panes: s.panes,
    activePaneId: s.activePaneId,
    openItem: s.openItem,
    refreshVault: s.refreshVault,
    setCommandPaletteOpen: s.setCommandPaletteOpen,
    notify: s.notify,
  })));

  const key = "vellum.navigation." + vaultInfo?.root_path;
  const revealPath = useWorkspaceStore((s) => s.revealPath);
  const container = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    try {
      return Object.fromEntries(
        (JSON.parse(localStorage.getItem(key) || "[]") as string[]).map((p) => [p, true]),
      );
    } catch {
      return {};
    }
  });
  const [dragSource, setDragSource] = useState<string | null>(null);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);

  const activePane = panes.find((p) => p.id === activePaneId);
  const activeTab = activePane?.tabs.find((tb) => tb.id === activePane.activeTabId);

  const activePath = activeTab?.path;
  const trail = findTrail(tree, revealPath?.path || activePath || "");
  const chain = JSON.stringify(trail.slice(0, revealPath ? undefined : -1).map((n) => n.path));
  useEffect(() => {
    const paths = JSON.parse(chain) as string[];
    if (paths.length)
      setExpanded((prev) => ({ ...prev, ...Object.fromEntries(paths.map((p) => [p, true])) }));
    const target = revealPath?.path || activePath;
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const row = Array.from(
        container.current?.querySelectorAll<HTMLElement>("[data-tree-path]") || [],
      ).find((el) => el.dataset.treePath === target);
      row?.scrollIntoView({ block: "nearest" });
      if (revealPath && row) {
        row.querySelector<HTMLButtonElement>(".tree-label")?.focus({ preventScroll: true });
        useWorkspaceStore.setState({ revealPath: undefined });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [activePath, chain, revealPath]);
  const lastKeyRef = useRef(key);
  useEffect(() => {
    if (lastKeyRef.current !== key) {
      lastKeyRef.current = key;
      try {
        setExpanded(
          Object.fromEntries(
            (JSON.parse(localStorage.getItem(key) || "[]") as string[]).map((p) => [p, true]),
          ),
        );
      } catch {
        setExpanded({});
      }
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify(Object.keys(expanded).filter((p) => expanded[p])));
    } catch {}
  }, [expanded, key]);
  const toggleExpand = (path: string) => {
    setExpanded((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const handleOpenNode = (node: VaultTreeNode, newPane = false) => {
    if (node.kind === "folder") {
      toggleExpand(node.path);
      return;
    }
    const kindMap: Record<string, TabKind> = {
      file: "note",
      folder_note: "note",
      database: "database",
      base: "database",
      canvas: "canvas",
    };
    openItem(kindMap[node.kind] || "note", node.path, node.name, node.icon, newPane);
  };

  const handleRename = async (node: VaultTreeNode, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const newName = await promptDialog({
      title: locale === "zh" ? "重命名页面" : "Rename Page",
      label: locale === "zh" ? "新名称" : "New name",
      defaultValue: node.name,
      hint:
        locale === "zh"
          ? "重命名后会自动同步更新知识库内所有引用此页的 [[双链]]。"
          : "All [[wikilinks]] pointing to this page will update automatically.",
      confirmText: locale === "zh" ? "重命名" : "Rename",
      validate: (val) => invalidEntryName(val),
    });
    if (!newName?.trim() || newName.trim() === node.name) return;
    try {
      await settleEdits();
      const res = await vellumApi.renameNote(node.path, newName.trim());
      remapPages(res.moved, res.new_path, newName.trim());
      await refreshVault();
      notify(`已重命名并自动更新 ${res.updated_files.length} 篇引用文档 · ${res.new_path}`, "success");
    } catch (err) {
      notify(String(err), "error");
    }
  };

  const handleTrash = async (node: VaultTreeNode, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const rootPath = vaultInfo?.root_path;
    if (!rootPath) return;
    const stillHere = () => useWorkspaceStore.getState().vaultInfo?.root_path === rootPath;
    const ok = await confirmDialog({
      title: "移至回收站",
      message: `将「${node.name}」移至本地回收站 (.vellum/trash)？移入后仍可随时在左侧栏回收站中恢复。`,
      confirmText: "移至回收站",
      danger: true,
    });
    if (!ok || !stillHere()) return;
    try {
      await settleEdits();
      if (!stillHere()) return;
      await vellumApi.moveToTrash(node.path);
      const isTrashedPath = (p: string) => p === node.path || p.startsWith(node.path + "/");
      dropSessions(rootPath, [node.path]);
      const current = stillHere() ? useWorkspaceStore.getState().bookmarks : loadVaultBookmarks(rootPath);
      const remaining = current.filter((path) => !isTrashedPath(path));
      if (remaining.length !== current.length) saveVaultBookmarks(rootPath, remaining);
      if (!stillHere()) return;
      movePositions(rootPath, p => isTrashedPath(p) ? "" : p);
      useWorkspaceStore.setState((state) => ({
        bookmarks: remaining,
        closed: state.closed.filter(c => !isTrashedPath(c.path)),
        activeNoteDoc: state.activeNoteDoc && isTrashedPath(state.activeNoteDoc.path) ? null : state.activeNoteDoc,
        revealPath: state.revealPath && isTrashedPath(state.revealPath.path) ? undefined : state.revealPath,
        sidePeekPath: state.sidePeekPath && isTrashedPath(state.sidePeekPath) ? null : state.sidePeekPath,
        panes: state.panes.map((p) => {
          const tabs = p.tabs.filter((t) => !isTrashedPath(t.path));
          const activeTabId =
            p.activeTabId && tabs.some((t) => t.id === p.activeTabId)
              ? p.activeTabId
              : tabs[tabs.length - 1]?.id ?? null;
          return { ...p, ...updateHistory(p, path => isTrashedPath(path) ? "" : path), tabs, activeTabId };
        }),
      }));
      await refreshVault();
      if (stillHere()) notify("已移入回收站（可随时恢复）", "info");
    } catch (err) {
      if (stillHere()) notify(String(err), "error");
    }
  };

  const handleDropNest = async (targetNode: VaultTreeNode) => {
    setDragOverPath(null);
    if (!dragSource || dragSource === targetNode.path) return;
    try {
      await settleEdits();
      const res = await vellumApi.nestPage(dragSource, targetNode.path);
      remapPages(res.moved);
      await refreshVault();
      setExpanded((prev) => ({ ...prev, [res.moved[targetNode.path] || targetNode.path]: true }));
      notify(
        `已将页面嵌套至「${targetNode.name}」下（更新 ${res.updated_files.length} 处双链） · ${res.new_path}`,
        "success",
      );
    } catch (err) {
      notify(`嵌套失败: ${err}`, "error");
    } finally {
      setDragSource(null);
    }
  };

  const [menu, setMenu] = useState<{
    node?: VaultTreeNode;
    x: number;
    y: number;
    origin: HTMLElement;
  }>();
  const menuRef = useRef<HTMLDivElement>(null);
  const showMenu = (e: React.MouseEvent, node?: VaultTreeNode) => {
    if ((e.target as HTMLElement).closest("input,textarea,[contenteditable=true]")) return;
    e.preventDefault();
    e.stopPropagation();
    const origin =
      e.currentTarget.querySelector<HTMLElement>(".tree-label") || (e.currentTarget as HTMLElement);
    const box = origin.getBoundingClientRect();
    setMenu({ node, x: e.clientX || box.left, y: e.clientY || box.bottom, origin });
  };
  React.useLayoutEffect(() => {
    const panel = menuRef.current;
    if (!menu || !panel) return;
    panel.style.left = Math.max(6, Math.min(menu.x, innerWidth - panel.offsetWidth - 6)) + "px";
    panel.style.top = Math.max(6, Math.min(menu.y, innerHeight - panel.offsetHeight - 6)) + "px";
    const items = Array.from(panel.querySelectorAll("button"));
    items[0]?.focus({ preventScroll: true });
    const dismiss = (e: Event) => {
      if (!panel.contains(e.target as Node)) setMenu(undefined);
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        setMenu(undefined);
        return;
      }
      if (!["ArrowUp", "ArrowDown", "Escape", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setMenu(undefined);
        menu.origin.focus({ preventScroll: true });
        return;
      }
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
      ]?.focus();
    };
    document.addEventListener("keydown", keys, true);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("scroll", dismiss, true);
    const resize = () => setMenu(undefined);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("keydown", keys, true);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", resize);
    };
  }, [menu]);
  const menuItems = (n?: VaultTreeNode) => {
    const items: [string, () => void][] = [];
    const note = n && (n.kind === "file" || n.kind === "folder_note");
    if (!n || n.kind === "folder" || n.kind === "database") {
      const folder = n?.folder_path ?? (n?.kind === "database" ? parentDir(n.path) : n?.path) ?? "";
      const labels = { note: "笔记", folder: "文件夹", database: "数据库", canvas: "白板" };
      for (const kind of ["note", "folder", "database", "canvas"] as const)
        items.push([(n ? "在此处" : "") + "新建" + labels[kind], () => startCreate({ kind, folder })]);
    }
    if (n) {
      if (note) {
        items.push(["新建子页面", () => createChild(n.path)]);
        if (n.kind === "folder_note") {
          const innerFolder = n.folder_path || parentDir(n.path);
          items.push(
            ["在此处新建文件夹", () => startCreate({ kind: "folder", folder: innerFolder })],
            ["在此处新建数据库", () => startCreate({ kind: "database", folder: innerFolder })],
            ["在此处新建白板", () => startCreate({ kind: "canvas", folder: innerFolder })],
          );
        }
        items.push(
          [
            "在同级目录新建笔记",
            () => startCreate({ kind: "note", folder: parentDir(n.folder_path || n.path) }),
          ],
          ["在分屏中打开", () => handleOpenNode(n, true)],
        );
      }
      items.push([
        note ? "复制完整路径" : "复制保存路径",
        () => void copyPath(diskPath(vaultInfo?.root_path || "", n.path)),
      ]);
      if (note) items.push(["重命名", () => void handleRename(n)]);
      items.push(["移至回收站", () => void handleTrash(n)]);
    }
    return items;
  };
  const renderNode = (node: VaultTreeNode, depth = 0) => {
    const hasChildren =
      node.children.length > 0 ||
      node.kind === "folder" ||
      node.kind === "folder_note" ||
      node.kind === "database";
    const isExpanded = Boolean(expanded[node.path]);
    const isActive = activeTab?.path === node.path;
    const isDragOver = dragOverPath === node.path;

    return (
      <div key={node.path}>
        <TreeRow
          active={isActive}
          actions={() => (
            <div className="vellum-tree-actions">
              {["file", "folder", "folder_note", "database"].includes(node.kind) && (
                <button
                  className="vellum-tab-close"
                  title="在此目录下新建子页面"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (node.path.endsWith(".md")) void createChild(node.path);
                    else startCreate({ folder: node.folder_path || node.path });
                  }}
                >
                  <FilePlus size={12} />
                </button>
              )}
              {(node.kind === "file" || node.kind === "folder_note") && (
                <button
                  className="vellum-tab-close"
                  title="重命名（自动同步双链）"
                  onClick={(e) => void handleRename(node, e)}
                >
                  <Pencil size={12} />
                </button>
              )}
              <button
                className="vellum-tab-close"
                title="移至回收站"
                onClick={(e) => void handleTrash(node, e)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          )}
          onContextMenu={(e) => showMenu(e, node)}
          data-tree-path={node.path}
          className={`vellum-tree-item ${isActive ? "active" : ""} ${isDragOver ? "drag-over" : ""}`}
          style={{ paddingLeft: `${6 + Math.min(depth, 5) * 12}px` }}
          draggable={node.kind === "file" || node.kind === "folder_note"}
          onDragEnd={() => {
            setDragSource(null);
            setDragOverPath(null);
          }}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("application/x-vellum-page", node.path);
            setDragSource(node.path);
          }}
          onDragOver={(e) => {
            if (
              dragSource &&
              dragSource !== node.path &&
              (node.kind === "file" || node.kind === "folder_note" || node.kind === "folder")
            ) {
              e.preventDefault();
              setDragOverPath(node.path);
            }
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
              setDragOverPath(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            void handleDropNest(node);
          }}
          onClick={(e) => handleOpenNode(node, e.altKey || e.ctrlKey)}
          title={
            node.kind === "folder_note"
              ? `${node.name}（Folder-Note：既是页面也是目录，可拖入子页）`
              : `${node.path}（Ctrl+点击 在分屏中打开）`
          }
        >
          {hasChildren ? (
            <button
              type="button"
              className="tree-expand"
              aria-expanded={isExpanded}
              aria-label={(isExpanded ? "收起" : "展开") + node.name}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand(node.path);
              }}
              style={{
                display: "inline-flex",
                width: 14,
                height: 14,
                alignItems: "center",
                justifyContent: "center",
                color: "var(--text-muted)",
              }}
            >
              <ChevronRight size={13} />
            </button>
          ) : (
            <span className="tree-spacer" />
          )}

          {node.icon ? (
            <span style={{ fontSize: 13, lineHeight: 1 }}>{node.icon}</span>
          ) : node.kind === "folder" ? (
            <Folder size={14} strokeWidth={1.6} />
          ) : node.kind === "database" ? (
            <Database size={14} strokeWidth={1.6} />
          ) : node.kind === "base" ? (
            <Table2 size={14} strokeWidth={1.6} />
          ) : node.kind === "canvas" ? (
            <Frame size={14} strokeWidth={1.6} />
          ) : (
            <FileText size={14} strokeWidth={1.6} />
          )}

          <button
            className="tree-label"
            aria-current={isActive ? "page" : undefined}
            onKeyDown={(e) => {
              if (hasChildren && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
                e.preventDefault();
                setExpanded((prev) => ({ ...prev, [node.path]: e.key === "ArrowRight" }));
              }
            }}
          >
            {node.name}
          </button>
        </TreeRow>

        {node.children.length > 0 && (
          <Disclosure
            open={isExpanded}
            instant={!!revealPath || trail.some((p) => p.path === node.path)}
          >
            {isExpanded && (
              <div
                className="tree-branch"
                style={{ "--indent": 14 + Math.min(depth, 5) * 12 + "px" } as React.CSSProperties}
              >
                {node.children.map((child) => renderNode(child, depth + 1))}
              </div>
            )}
          </Disclosure>
        )}
      </div>
    );
  };

  return (
    <aside className="vellum-sidebar">
      <div className="vellum-sidebar-header">
        <Location>
          <div style={{ minWidth: 0 }}>
            <div className="vellum-wordmark">Vellum</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              <div className="vellum-vault-title" title={vaultInfo?.root_path}>
                {vaultInfo?.name} · {vaultInfo?.note_count ?? 0} 笔记
              </div>
            </div>
          </div>
        </Location>
        <button
          className="vellum-icon-btn"
          title="快速上手"
          aria-label="快速上手"
          onClick={() => startCreate({ kind: "guide" })}
        >
          <CircleHelp size={16} />
        </button>
      </div>
      <button className="sidebar-create" onClick={() => startCreate()}>
        <Plus size={16} />
        {locale === "zh" ? "新建" : "New"}
      </button>

      {/* Quick Search Button */}
      <div className="search-row">
        <button onClick={() => setCommandPaletteOpen(true)} className="sidebar-search">
          <Search size={15} />
          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {locale === "zh" ? "搜索或命令..." : "Search or command..."}
          </span>
          <kbd
            style={{
              fontSize: 10,
              padding: "1px 5px",
              borderRadius: 4,
              background: "var(--bg-subtle)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            Ctrl K
          </kbd>
        </button>
      </div>

      <nav className="workspace-spaces">
        <button
          className="vellum-study-entry"
          aria-pressed={activeTab?.kind === "knowledge"}
          onClick={() => openItem("knowledge", "__knowledge__", "知识库", "📚")}
        >
          <Library size={15} />
          知识库
        </button>
        {corePlugins.study_hub !== false && (
          <button
            className="vellum-study-entry"
            aria-pressed={activeTab?.kind === "study"}
            onClick={() => openItem("study", "__study__", "学习中心", "🎓")}
          >
            <GraduationCap size={15} />
            学习中心
          </button>
        )}
      </nav>
      {menu &&
        createPortal(
          <div ref={menuRef} role="menu" aria-label="页面操作" className="vellum-pop tree-menu">
            {menuItems(menu.node).map(([name, run]) => (
              <button
                key={name}
                role="menuitem"
                onClick={() => {
                  setMenu(undefined);
                  run();
                }}
              >
                {name}
              </button>
            ))}
          </div>,
          document.body,
        )}
      <div
        className="vellum-sidebar-scroll"
        ref={container}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget) showMenu(e);
        }}
      >
        {/* Bookmarks */}
        {bookmarks.length > 0 && (
          <>
            <div className="vellum-section-label">
              <span>{t(locale, "bookmarks")}</span>
              <Star size={11} />
            </div>
            {bookmarks.map((bmPath) => {
              const title =
                findTrail(tree, bmPath).at(-1)?.name ||
                bmPath.split("/").pop()?.replace(/\.md$/, "") ||
                bmPath;
              return (
                <div
                  key={bmPath}
                  className={`vellum-tree-item ${activeTab?.path === bmPath ? "active" : ""}`}
                  onClick={() => openItem("note", bmPath, title, "⭐")}
                >
                  <Star size={13} style={{ color: "var(--warning)" }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {title}
                  </span>
                </div>
              );
            })}
          </>
        )}

        {/* Unified Folder-Note & Database Tree */}
        <div className="vellum-section-label">
          <span>{locale === "zh" ? "页面" : t(locale, "vaultFiles")}</span>
          {Object.values(expanded).some(Boolean) && (
            <button className="tree-collapse" onClick={() => setExpanded({})}>
              全部收起
            </button>
          )}
        </div>
        {!tree.length && (
          <div className="tree-empty" onContextMenu={(e) => showMenu(e)}>
            新建笔记后，页面会显示在这里。
          </div>
        )}
        {tree.map((node) => renderNode(node, 0))}
        <div className="tree-space" onContextMenu={(e) => showMenu(e)} />

        {/* Tags Explorer */}
        {tags.length > 0 && (
          <details className="nav-tags">
            <summary>
              {t(locale, "tags")} · {tags.length}
            </summary>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, padding: "2px 8px" }}>
              {tags.map((tg) => (
                <button
                  key={tg.tag}
                  onClick={() => {
                    setCommandPaletteOpen(true, "tag:#" + tg.tag);
                  }}
                  className="vellum-badge badge-gray"
                  style={{
                    border: "1px solid var(--border-subtle)",
                    cursor: "pointer",
                  }}
                >
                  #{tg.tag}
                  <span style={{ opacity: 0.6 }}>{tg.count}</span>
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
    </aside>
  );
});
