import {Backdrop, ModalPanel} from "../motion/SurfacePresence";
import React, { useEffect, useState } from "react";
import { RotateCcw, Trash2, X } from "lucide-react";
import { vellumApi } from "../../lib/api";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { TrashEntry } from "../../types/vellum";

export const TrashModal: React.FC = () => {
  const { trashOpen, setTrashOpen, refreshVault, notify } = useWorkspaceStore();
  const [items, setItems] = useState<TrashEntry[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!trashOpen) return;
    vellumApi
      .listTrash()
      .then(setItems)
      .catch((err) => notify(`读取回收站失败: ${err}`, "error"));
  }, [trashOpen, notify]);

  return (
    <Backdrop className="vellum-modal-backdrop" onClick={() => !busyId && setTrashOpen(false)}>
      <ModalPanel
        role="dialog"
        aria-modal="true"
        aria-label="回收站"
        className="vellum-modal"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Trash2 size={16} />
          <span style={{ fontWeight: 600 }}>回收站 (.vellum/trash)</span>
          <button
            className="vellum-icon-btn"
            aria-label="关闭回收站"
            disabled={Boolean(busyId)}
            style={{ marginLeft: "auto" }}
            onClick={() => setTrashOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, maxHeight: "55vh", overflowY: "auto" }}>
          {items.length === 0 ? (
            <div style={{ textAlign: "center", color: "var(--text-muted)", padding: 28, fontSize: 13 }}>
              回收站为空 · 已删除的页面会暂存在本地 `.vellum/trash`，可随时安全恢复。
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 12px",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div>
                  <div style={{ fontWeight: 500, fontSize: 13 }}>{item.name}</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    原路径：{item.original_path} · {item.deleted_at.slice(0, 19).replace("T", " ")}
                  </div>
                </div>
                <button
                  className="vellum-pill-btn primary"
                  disabled={busyId !== null}
                  onClick={async () => {
                    if (busyId) return;
                    setBusyId(item.id);
                    try {
                      const restored = await vellumApi.restoreTrash(item.id);
                      const next = await vellumApi.listTrash();
                      setItems(next);
                      await refreshVault();
                      notify(`已恢复「${item.name}」 · ${restored.path}`, "success");
                    } catch (err) {
                      notify(`恢复失败：${err instanceof Error ? err.message : String(err)}`, "error");
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <RotateCcw size={12} /> {busyId === item.id ? "恢复中…" : "恢复"}
                </button>
              </div>
            ))
          )}
        </div>
      </ModalPanel>
    </Backdrop>
  );
};
