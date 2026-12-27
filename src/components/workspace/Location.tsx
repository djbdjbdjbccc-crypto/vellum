import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { isTauriEnv, vellumApi } from "../../lib/api";
import { reveal } from "../../lib/pageActions";
import { copyPath, diskPath } from "../../lib/locations";
import { FolderOpen, ChevronDown, Check } from "lucide-react";

export function Location({
  path = "",
  status,
  children,
}: {
  path?: string;
  status?: string;
  children?: React.ReactNode;
}) {
  const info = useWorkspaceStore((s) => s.vaultInfo);
  const [open, set] = useState(false);
  const [copiedKey, setCopiedKey] = useState<"full" | "rel" | null>(null);
  const copyTimer = useRef<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const root = info?.root_path || "";
  const full = diskPath(root, path);
  const label = path ? "文件位置" : "知识库位置";
  useEffect(() => () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  }, []);
  const handleCopy = async (text: string, which: "full" | "rel") => {
    await copyPath(text);
    setCopiedKey(which);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1600);
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!panel.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        set(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        set(false);
        trigger.current?.focus();
      }
    };
    const resize = () => set(false);
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", resize);
    panel.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", close, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", resize);
    };
  }, [open]);
  const box = trigger.current?.getBoundingClientRect();
  return (
    <>
      <button
        ref={trigger}
        className={path ? "location-trigger" : "vault-trigger"}
        title={full}
        aria-label={label}
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        {children || (
          <>
            <FolderOpen size={14} />
            <span>{path}</span>
          </>
        )}
        <ChevronDown size={13} />
      </button>
      {open &&
        box &&
        createPortal(
          <div
            tabIndex={-1}
            ref={panel}
            className="location-card vellum-pop"
            role="dialog"
            aria-label={label}
            style={{
              left: Math.max(8, Math.min(box.left, innerWidth - 388)),
              ...(path ? { bottom: innerHeight - box.top + 6 } : { top: box.bottom + 6 }),
            }}
          >
            <strong>{label}</strong>
            {path && (
              <>
                完整磁盘路径<code>{full}</code>库内相对路径<code>{path}</code>
              </>
            )}
            知识库根目录<code>{diskPath(root)}</code>
            {path && <div>本地 Markdown · {status}</div>}
            <div className="location-actions">
              <button
                type="button"
                data-copied={copiedKey === "full" ? "true" : undefined}
                onClick={() => void handleCopy(full, "full")}
              >
                {copiedKey === "full" ? (
                  <span className="icon-feedback-inline">
                    <Check size={13} className="icon-pop" /> 已复制
                  </span>
                ) : path ? (
                  "复制完整路径"
                ) : (
                  "复制目录路径"
                )}
              </button>
              {path && (
                <button
                  type="button"
                  data-copied={copiedKey === "rel" ? "true" : undefined}
                  onClick={() => void handleCopy(path, "rel")}
                >
                  {copiedKey === "rel" ? (
                    <span className="icon-feedback-inline">
                      <Check size={13} className="icon-pop" /> 已复制
                    </span>
                  ) : (
                    "复制库内路径"
                  )}
                </button>
              )}
              <button
                onClick={() => {
                  set(false);
                  if (path) reveal(path);
                  else useWorkspaceStore.getState().openSettings("general");
                }}
              >
                {path ? "在侧栏定位" : "切换知识库"}
              </button>
              {isTauriEnv() && (
                <button
                  onClick={() =>
                    void vellumApi
                      .revealInFolder(path, root)
                      .catch((e) => useWorkspaceStore.getState().notify(String(e), "error"))
                  }
                >
                  {path ? "在文件夹中显示" : "打开知识库文件夹"}
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
