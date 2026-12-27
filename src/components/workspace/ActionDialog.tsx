import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";

export interface PromptDialogOptions {
  title: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  hint?: string;
  confirmText?: string;
  cancelText?: string;
  allowEmpty?: boolean;
  validate?: (value: string) => string | null;
}

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface PickOptionItem {
  value: string;
  label: string;
  detail?: string;
}

export interface PickDialogOptions {
  title: string;
  label?: string;
  searchPlaceholder?: string;
  options: PickOptionItem[];
  emptyMessage?: string;
  allowCustomValue?: boolean;
  secondary?: {
    label: string;
    defaultValue: string;
    options: Array<{ value: string; label: string }>;
  };
  confirmText?: string;
  cancelText?: string;
}

export interface PickDialogResult {
  value: string;
  secondary?: string;
}

type ActiveRequest =
  | { id: number; kind: "prompt"; opts: PromptDialogOptions; resolve: (val: string | null) => void }
  | { id: number; kind: "confirm"; opts: ConfirmDialogOptions; resolve: (ok: boolean) => void }
  | { id: number; kind: "pick"; opts: PickDialogOptions; resolve: (res: PickDialogResult | null) => void };

let nextDialogId = 0;
let enqueueRequest: ((req: ActiveRequest) => void) | null = null;

export function invalidEntryName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "请输入名称";
  if (
    /[\\/:*?"<>|]|[\u0000-\u001f]|^\.|\.$/.test(trimmed) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(trimmed)
  ) {
    return "请避开系统保留名、路径斜杠与特殊符号，且不要以点号开头或结尾。";
  }
  return null;
}

export function promptDialog(opts: PromptDialogOptions): Promise<string | null> {
  return new Promise((resolve) => {
    if (!enqueueRequest) {
      resolve(null);
      return;
    }
    enqueueRequest({ id: ++nextDialogId, kind: "prompt", opts, resolve });
  });
}

export function confirmDialog(opts: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!enqueueRequest) {
      resolve(false);
      return;
    }
    enqueueRequest({ id: ++nextDialogId, kind: "confirm", opts, resolve });
  });
}

export function pickDialog(opts: PickDialogOptions): Promise<PickDialogResult | null> {
  return new Promise((resolve) => {
    if (!enqueueRequest) {
      resolve(null);
      return;
    }
    enqueueRequest({ id: ++nextDialogId, kind: "pick", opts, resolve });
  });
}

export const ActionDialogHost: React.FC = () => {
  const [queue, setQueue] = useState<ActiveRequest[]>([]);
  const current = queue[0] || null;

  useEffect(() => {
    enqueueRequest = (req) => setQueue((prev) => [...prev, req]);
    return () => {
      enqueueRequest = null;
    };
  }, []);

  const pop = () => setQueue((prev) => prev.slice(1));

  if (!current) return null;

  return <ActionDialogInner key={current.id} req={current} done={pop} />;
};

function onBackdrop(e: React.MouseEvent<HTMLDialogElement>) {
  if (e.target !== e.currentTarget) return false;
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom;
}

const ActionDialogInner: React.FC<{ req: ActiveRequest; done: () => void }> = ({ req, done }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backdropDownRef = useRef(false);

  const [value, setValue] = useState(
    req.kind === "prompt" ? req.opts.defaultValue ?? "" : "",
  );
  const [error, setError] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [secondary, setSecondary] = useState(
    req.kind === "pick" ? req.opts.secondary?.defaultValue ?? "" : "",
  );

  const filtered = useMemo(() => {
    if (req.kind !== "pick") return [];
    const q = value.trim().toLowerCase();
    if (!q) return req.opts.options;
    return req.opts.options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        Boolean(o.detail && o.detail.toLowerCase().includes(q)),
    );
  }, [req, value]);

  useEffect(() => {
    setActiveIdx(0);
  }, [value]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const timer = window.setTimeout(() => {
      if (req.kind === "confirm") {
        confirmBtnRef.current?.focus();
      } else {
        inputRef.current?.focus();
        if (req.kind === "prompt" && req.opts.defaultValue) {
          inputRef.current?.select();
        }
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      if (el.open) el.close();
    };
  }, [req]);

  useEffect(() => {
    if (req.kind !== "pick") return;
    listRef.current
      ?.querySelector<HTMLElement>("[data-active=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, filtered.length, req.kind]);

  const cancel = () => {
    if (req.kind === "prompt") req.resolve(null);
    else if (req.kind === "confirm") req.resolve(false);
    else req.resolve(null);
    done();
  };

  const submitPrompt = () => {
    if (req.kind !== "prompt") return;
    const trimmed = value.trim();
    if (!req.opts.allowEmpty && !trimmed) {
      setError("内容不能为空");
      inputRef.current?.focus();
      return;
    }
    const validationErr = req.opts.validate?.(trimmed);
    if (validationErr) {
      setError(validationErr);
      inputRef.current?.focus();
      return;
    }
    req.resolve(trimmed);
    done();
  };

  const submitPick = (explicit?: PickOptionItem) => {
    if (req.kind !== "pick") return;
    const chosen = explicit || filtered[activeIdx];
    if (chosen) {
      req.resolve({
        value: chosen.value,
        secondary: req.opts.secondary ? secondary : undefined,
      });
      done();
      return;
    }
    if (req.opts.allowCustomValue && value.trim()) {
      req.resolve({
        value: value.trim(),
        secondary: req.opts.secondary ? secondary : undefined,
      });
      done();
      return;
    }
    setError("请选择一项有效条目");
  };

  return (
    <dialog
      ref={dialogRef}
      className="workspace-create action-dialog"
      aria-label={req.opts.title}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          cancel();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onPointerDown={(e) => {
        backdropDownRef.current = onBackdrop(e);
      }}
      onPointerCancel={() => {
        backdropDownRef.current = false;
      }}
      onClick={(e) => {
        if (backdropDownRef.current && onBackdrop(e)) {
          cancel();
        }
        backdropDownRef.current = false;
      }}
    >
      <header>
        <strong>{req.opts.title}</strong>
        <button type="button" aria-label="关闭" onClick={cancel}>
          <X size={17} />
        </button>
      </header>

      {req.kind === "confirm" && (
        <div style={{ display: "grid", gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13.5, color: "var(--text-primary)", lineHeight: 1.65 }}>
            {req.opts.message}
          </p>
          <footer>
            <button type="button" onClick={cancel}>
              {req.opts.cancelText || "取消"}
            </button>
            <button
              ref={confirmBtnRef}
              type="button"
              className={req.opts.danger ? "vellum-pill-btn danger" : "start-primary"}
              style={
                req.opts.danger
                  ? {
                      background: "var(--danger)",
                      color: "#fff",
                      borderColor: "transparent",
                      padding: "7px 14px",
                      fontWeight: 500,
                    }
                  : undefined
              }
              onClick={() => {
                req.resolve(true);
                done();
              }}
            >
              {req.opts.confirmText || "确定"}
            </button>
          </footer>
        </div>
      )}

      {req.kind === "prompt" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitPrompt();
          }}
        >
          <fieldset>
            <label>
              {req.opts.label || "内容"}
              <input
                ref={inputRef}
                className="vellum-input"
                maxLength={240}
                value={value}
                placeholder={req.opts.placeholder}
                onChange={(e) => {
                  setValue(e.target.value);
                  setError("");
                }}
              />
            </label>
            {req.opts.hint && <p style={{ margin: 0 }}>{req.opts.hint}</p>}
            {error && <p role="alert">{error}</p>}
            <footer>
              <button type="button" onClick={cancel}>
                {req.opts.cancelText || "取消"}
              </button>
              <button
                className="start-primary"
                type="submit"
                disabled={!req.opts.allowEmpty && !value.trim()}
              >
                {req.opts.confirmText || "确定"}
              </button>
            </footer>
          </fieldset>
        </form>
      )}

      {req.kind === "pick" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitPick();
          }}
        >
          <fieldset>
            <label>
              {req.opts.label || "搜索与选择"}
              <div style={{ position: "relative" }}>
                <Search
                  size={14}
                  style={{
                    position: "absolute",
                    left: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    color: "var(--text-muted)",
                    pointerEvents: "none",
                  }}
                />
                <input
                  ref={inputRef}
                  className="vellum-input"
                  style={{ paddingLeft: 30 }}
                  value={value}
                  placeholder={req.opts.searchPlaceholder || "输入标题或路径筛选..."}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "ArrowDown" && filtered.length > 0) {
                      e.preventDefault();
                      setActiveIdx((i) => (i + 1) % filtered.length);
                    } else if (e.key === "ArrowUp" && filtered.length > 0) {
                      e.preventDefault();
                      setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
                    }
                  }}
                />
              </div>
            </label>

            <div
              ref={listRef}
              role="listbox"
              aria-label={req.opts.title}
              style={{
                maxHeight: "min(36vh, 240px)",
                overflowY: "auto",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-sm)",
                background: "var(--bg-app)",
                padding: 4,
                display: "grid",
                gap: 2,
              }}
            >
              {filtered.length === 0 ? (
                <div style={{ padding: "14px 10px", fontSize: 12.5, color: "var(--text-muted)", textAlign: "center" }}>
                  {req.opts.emptyMessage || "没有匹配的条目"}
                </div>
              ) : (
                filtered.map((item, idx) => {
                  const active = idx === activeIdx;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-active={active ? "true" : undefined}
                      onClick={() => setActiveIdx(idx)}
                      onDoubleClick={() => submitPick(item)}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 2,
                        width: "100%",
                        textAlign: "left",
                        padding: "7px 10px",
                        borderRadius: 6,
                        background: active ? "var(--accent-soft)" : "transparent",
                        color: active ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      <span style={{ fontWeight: active ? 600 : 500, fontSize: 13 }}>{item.label}</span>
                      {item.detail && (
                        <small style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{item.detail}</small>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {req.opts.secondary && (
              <label>
                {req.opts.secondary.label}
                <select
                  className="vellum-input"
                  value={secondary}
                  onChange={(e) => setSecondary(e.target.value)}
                >
                  {req.opts.secondary.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {error && <p role="alert">{error}</p>}
            <footer>
              <button type="button" onClick={cancel}>
                {req.opts.cancelText || "取消"}
              </button>
              <button
                className="start-primary"
                type="submit"
                disabled={filtered.length === 0 && !(req.opts.allowCustomValue && value.trim())}
              >
                {req.opts.confirmText || "确定"}
              </button>
            </footer>
          </fieldset>
        </form>
      )}
    </dialog>
  );
};
