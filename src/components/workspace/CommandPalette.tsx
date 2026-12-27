import { shortcut, showShortcuts, composing } from "../../lib/shortcuts";
import { SlidingHighlight } from "../motion/SlidingHighlight";
import { Backdrop, ModalPanel, SurfacePresence } from "../motion/SurfacePresence";
import { startCreate } from "../../lib/pageActions";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Calendar,
  Command,
  FileText,
  GitBranch,
  Network,
  Repeat,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { SearchHit } from "../../types/vellum";

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    searchSeed,
    setCommandPaletteOpen,
    openItem,
    openConverter,
    openSettings,
    setRightTab,
    corePlugins,
    pluginCommands,
    notify,
    refreshVault,
  } = useWorkspaceStore();

  const scope = React.useId();
  const [query, setQuery] = useState("");
  const [pending, wait] = useState(true);
  const [error, fail] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (composing(e) || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (
        shortcut(e) === "palette" &&
        (commandPaletteOpen ||
          !document.querySelector(".vellum-modal-backdrop:not([data-exiting]),.tree-menu"))
      ) {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      } else if (e.key === "Escape" && commandPaletteOpen) {
        e.preventDefault();
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    setQuery(searchSeed || "");
    setHits([]);
    setSelectedIdx(0);
    const id = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(id);
  }, [commandPaletteOpen, searchSeed]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    let active = true;
    setHits([]);
    wait(true);
    fail("");
    setSelectedIdx(0);
    const timer = setTimeout(async () => {
      try {
        const res = await vellumApi.search(query, 15);
        if (active) {
          setHits(res);
          setSelectedIdx(0);
        }
      } catch (err) {
        if (active) fail(String(err));
      } finally {
        if (active) wait(false);
      }
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, commandPaletteOpen]);

  useEffect(() => {
    inputRef.current
      ?.closest(".vellum-modal")
      ?.querySelector("[data-selected=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx, hits]);

  const builtInCommands = [
    {
      id: "new",
      title: "新建笔记",
      category: "快捷命令",
      icon: <FileText size={14} />,
      run: () => startCreate(),
    },
    {
      id: "shortcuts",
      title: "快捷键速查表",
      category: "帮助",
      icon: <Command size={14} />,
      run: showShortcuts,
    },
    {
      id: "help",
      title: "快速上手",
      category: "帮助",
      icon: <Command size={14} />,
      run: () => startCreate({ kind: "guide" }),
    },
    {
      id: "cmd-daily",
      title: "打开今日日记 (Daily Note)",
      category: "快捷命令",
      icon: <Calendar size={14} />,
      run: async () => {
        const doc = await vellumApi.openDailyNote();
        await refreshVault();
        openItem("note", doc.path, doc.title, doc.appearance.icon);
      },
    },
    {
      id: "cmd-graph",
      title: "打开全局知识图谱 (Graph View)",
      category: "快捷命令",
      icon: <Network size={14} />,
      run: () => openItem("graph", "__global__", "知识图谱", "🕸️"),
    },
    {
      id: "cmd-convert",
      title: "一键文档格式转换 (.md / .txt / .docx / .html / .pdf)",
      category: "快捷命令",
      icon: <Repeat size={14} />,
      run: () => openConverter("export"),
    },
    ...(corePlugins.ai_copilot ? [{
      id: "cmd-ai",
      title: "打开 AI 助手",
      category: "AI",
      icon: <Sparkles size={14} />,
      run: () => setRightTab("ai"),
    }] : []),
    {
      id: "cmd-git",
      title: "查看版本快照与 Git 同步面板",
      category: "同步",
      icon: <GitBranch size={14} />,
      run: () => setRightTab("history"),
    },
    {
      id: "cmd-settings",
      title: "打开工作空间设置",
      category: "系统",
      icon: <Settings size={14} />,
      run: () => openSettings("ai"),
    },
    ...pluginCommands.map((c) => ({
      id: c.id,
      title: c.title,
      category: c.category,
      icon: <Command size={14} />,
      run: c.run,
    })),
  ].filter(
    (c) =>
      !query.trim() ||
      c.title.toLowerCase().includes(query.toLowerCase()) ||
      c.category.toLowerCase().includes(query.toLowerCase()),
  );

  const totalItems = hits.length + builtInCommands.length;

  const executeIndex = (idx: number) => {
    if (idx < hits.length) {
      const h = hits[idx];
      openItem("note", h.path, h.title, h.icon);
      setCommandPaletteOpen(false);
    } else {
      const cmd = builtInCommands[idx - hits.length];
      if (cmd) {
        setCommandPaletteOpen(false);
        void Promise.resolve(cmd.run()).catch((e) => notify(String(e), "error"));
      }
    }
  };

  return (
    <SurfacePresence>
      {commandPaletteOpen && (
        <Backdrop
          key="palette"
          className="vellum-modal-backdrop"
          style={{ alignItems: "flex-start", paddingTop: "11vh" }}
          onClick={() => setCommandPaletteOpen(false)}
        >
          <ModalPanel
            className="vellum-modal"
            style={{ maxWidth: 620 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "12px 16px",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <Search size={16} style={{ color: "var(--text-muted)" }} />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229 || pending) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelectedIdx((i) => (totalItems ? (i + 1) % totalItems : 0));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelectedIdx((i) => (totalItems ? (i - 1 + totalItems) % totalItems : 0));
                  } else if (e.key === "Enter" && totalItems > 0) {
                    e.preventDefault();
                    executeIndex(selectedIdx);
                  }
                }}
                placeholder="搜索笔记、#标签或命令"
                aria-label="搜索笔记与命令"
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontSize: 14,
                }}
              />
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>ESC 关闭</span>
            </div>

            <div style={{ maxHeight: "56vh", overflowY: "auto", padding: 8 }}>
              {hits.length > 0 && (
                <>
                  <div className="vellum-section-label">笔记</div>
                  {hits.map((hit, idx) => (
                    <div
                      key={hit.path}
                      onClick={() => executeIndex(idx)}
                      data-selected={selectedIdx === idx}
                      onMouseEnter={() => setSelectedIdx(idx)}
                      style={{
                        padding: "8px 10px",
                        borderRadius: "var(--radius-sm)",
                        position: "relative",
                        isolation: "isolate",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      {selectedIdx === idx && <SlidingHighlight scope={scope} />}
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span>{hit.icon || <FileText size={14} />}</span>
                        <span style={{ fontWeight: 500, fontSize: 13.5 }}>{hit.title}</span>
                        <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: "auto" }}>
                          {hit.path}
                        </span>
                      </div>
                      {hit.snippet && (
                        <div
                          style={{
                            fontSize: 12,
                            color: "var(--text-muted)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            paddingLeft: 22,
                          }}
                        >
                          {hit.snippet}
                        </div>
                      )}
                    </div>
                  ))}
                </>
              )}

              {builtInCommands.length > 0 && (
                <>
                  <div className="vellum-section-label">命令</div>
                  {builtInCommands.map((cmd, i) => {
                    const idx = hits.length + i;
                    return (
                      <div
                        key={cmd.id}
                        onClick={() => executeIndex(idx)}
                        data-selected={selectedIdx === idx}
                        onMouseEnter={() => setSelectedIdx(idx)}
                        style={{
                          padding: "8px 10px",
                          borderRadius: "var(--radius-sm)",
                          position: "relative",
                          isolation: "isolate",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                        }}
                      >
                        {selectedIdx === idx && <SlidingHighlight scope={scope} />}
                        <span style={{ color: "var(--accent)", display: "inline-flex" }}>
                          {cmd.icon}
                        </span>
                        <span style={{ flex: 1, fontSize: 13 }}>{cmd.title}</span>
                        <span className="vellum-badge badge-gray">{cmd.category}</span>
                        <ArrowRight size={13} style={{ color: "var(--text-faint)" }} />
                      </div>
                    );
                  })}
                </>
              )}

              {pending && <p className="search-feedback">正在查找…</p>}
              {error && (
                <p role="alert" className="search-feedback">
                  搜索失败 · {error}
                </p>
              )}
              {totalItems === 0 && !pending && !error && (
                <div style={{ padding: 28, textAlign: "center", color: "var(--text-muted)" }}>
                  未找到匹配的笔记或命令
                </div>
              )}
            </div>
          </ModalPanel>
        </Backdrop>
      )}
    </SurfacePresence>
  );
};
