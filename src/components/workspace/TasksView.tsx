import React, { useCallback, useEffect, useState } from "react";
import { Calendar } from "lucide-react";
import { vellumApi } from "../../lib/api";
import { flushPages, refreshPages } from "../../lib/drafts";
import { toggleTaskInBody } from "../../lib/taskToggle";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { IndexedTask } from "../../types/vellum";

export const TasksView: React.FC = () => {
  const { openSidePeek, refreshVault, notify, revision } = useWorkspaceStore();
  const root = useWorkspaceStore((s) => s.vaultInfo?.root_path || "");
  const [tasks, setTasks] = useState<IndexedTask[]>([]);
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadTasks = useCallback(() => {
    const reqRoot = useWorkspaceStore.getState().vaultInfo?.root_path || "";
    vellumApi
      .listTasks(filter === "open")
      .then((res) => {
        if ((useWorkspaceStore.getState().vaultInfo?.root_path || "") === reqRoot) {
          setTasks(res);
        }
      })
      .catch((err) => {
        if ((useWorkspaceStore.getState().vaultInfo?.root_path || "") === reqRoot) {
          notify(`加载任务列表失败: ${err}`, "error");
        }
      });
  }, [filter, notify]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, revision]);

  const handleToggleTask = async (t: IndexedTask, e: React.MouseEvent) => {
    e.stopPropagation();
    const taskKey = `${t.path}:${t.line}:${t.text}`;
    if (busyKey) return;
    setBusyKey(taskKey);
    try {
      await flushPages(root, false, new Set([t.path]));
      const doc = await vellumApi.readNote(t.path);
      const toggled = toggleTaskInBody(doc.body, t.line, t.text, t.completed);
      if (!toggled.ok) {
        notify(toggled.reason, "info");
        openSidePeek(t.path);
        return;
      }
      await vellumApi.saveNote(t.path, toggled.nextBody, doc.properties, null, doc.raw, root);
      refreshPages(root, [t.path]);
      await refreshVault();
      loadTasks();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notify(`更新待办失败：${msg}`, "error");
      if (msg.includes("未保存") || msg.includes("CONFLICT")) {
        openSidePeek(t.path);
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div style={{ maxWidth: 820, margin: "0 auto", padding: "28px 36px", overflowY: "auto", height: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>全局待办任务汇总</h2>
        <span className="vellum-badge badge-blue">{tasks.length} 项</span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          <button
            className={`vellum-pill-btn ${filter === "open" ? "primary" : ""}`}
            onClick={() => setFilter("open")}
          >
            仅未完成
          </button>
          <button
            className={`vellum-pill-btn ${filter === "all" ? "primary" : ""}`}
            onClick={() => setFilter("all")}
          >
            全部任务
          </button>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {tasks.map((t, i) => {
          const taskKey = `${t.path}:${t.line}:${t.text}`;
          const isBusy = busyKey === taskKey;
          return (
            <div
              key={`${t.path}:${t.line}:${i}`}
              className="vellum-task-row"
              onClick={() => openSidePeek(t.path)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "10px 14px",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-elevated)",
                cursor: "pointer",
              }}
            >
              <button
                type="button"
                role="checkbox"
                className="vellum-task-toggle"
                aria-checked={t.completed}
                aria-label={(t.completed ? "标记为未完成：" : "完成任务：") + t.text}
                disabled={busyKey !== null}
                onClick={(e) => void handleToggleTask(t, e)}
                title={t.completed ? "点击标记为未完成" : "点击完成此待办（自动回写原笔记）"}
                style={{ opacity: isBusy ? 0.5 : 1 }}
              >
                <svg className="vellum-task-check" viewBox="0 0 18 18" aria-hidden="true">
                  <rect className="check-box" x="1.75" y="1.75" width="14.5" height="14.5" rx="4.5" />
                  <path className="check-mark" d="M5.2 9.4l2.5 2.5 5.2-5.4" />
                </svg>
              </button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="vellum-task-title" data-done={t.completed ? "true" : "false"}>
                  {t.text}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                  来源：{t.note_title} · 第 {t.line} 行
                </div>
              </div>
              {t.due_date && (
                <span className="vellum-badge badge-amber">
                  <Calendar size={11} /> {t.due_date}
                </span>
              )}
            </div>
          );
        })}
        {tasks.length === 0 && (
          <div style={{ padding: 36, textAlign: "center", color: "var(--text-muted)" }}>
            当前没有待办任务
          </div>
        )}
      </div>
    </div>
  );
};
