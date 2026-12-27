import { useEffect, useState, useRef } from "react";
import Image from "@tiptap/extension-image";
import { NodeSelection } from "@tiptap/pm/state";
import { Download, File, X } from "lucide-react";
import { vellumApi } from "../../lib/api";

export function vaultAsset(url: string) {
  const path = url.replace(/^\/api\//, "").replace(/^(?:\.\.\/)+/, "");
  if (!path.startsWith("assets/")) return;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
const mimeTypes: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  pdf: "application/pdf",
};
export function assetMime(path: string) {
  return mimeTypes[path.split(".").pop()?.toLowerCase() || ""] || "application/octet-stream";
}
async function localObjectUrl(path: string) {
  const bytes = await vellumApi.readAsset(path);
  return URL.createObjectURL(new Blob([bytes], { type: assetMime(path) }));
}

// Only the rendered node owns a transient URL. Clipboard and Markdown always
// use the original relative path, including when another pane opens the note.
export const VaultImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => {
          const w = Number(el.getAttribute("width"));
          return w > 0 && w < 10000 ? w : null;
        },
      },
    };
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement("span");
      dom.className = "vault-image";
      const img = document.createElement("img");
      const handle = document.createElement("span");
      handle.className = "image-resize";
      handle.title = "拖动调整图片宽度";
      dom.append(img, handle);
      const src = String(node.attrs.src);
      const path = vaultAsset(src);
      let live = true,
        objectUrl: string | undefined;
      const paint = (attrs: typeof node.attrs) => {
        img.alt = attrs.alt || "图片";
        img.title = attrs.title || attrs.alt || "";
        if (attrs.width) img.width = Number(attrs.width);
        else img.removeAttribute("width");
      };
      paint(node.attrs);
      if (path) {
        localObjectUrl(path)
          .then((url) => {
            if (!live) {
              URL.revokeObjectURL(url);
              return;
            }
            objectUrl = url;
            img.src = url;
          })
          .catch(() => {
            if (live) img.title = "附件不可用 · " + path;
          });
      } else img.src = src;
      let attrs = node.attrs;
      let drag: { left: number; max: number } | undefined;
      handle.onpointerdown = (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const left = img.getBoundingClientRect().left;
        const right = dom.parentElement?.getBoundingClientRect().right ?? left + 1600;
        drag = { left, max: Math.max(40, Math.floor(right - left)) };
        handle.setPointerCapture(e.pointerId);
      };
      handle.onpointermove = (e) => {
        if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
        img.width = Math.min(drag.max, Math.max(40, Math.round(e.clientX - drag.left)));
      };
      handle.onpointerup = () => {
        if (!drag) return;
        drag = undefined;
        const pos = getPos();
        if (typeof pos !== "number" || editor.isDestroyed) return;
        const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...attrs, width: img.width });
        editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
        editor.view.focus();
      };
      handle.onlostpointercapture = () => {
        if (drag) {
          drag = undefined;
          paint(attrs);
        }
      };
      return {
        dom,
        stopEvent: (e) => e.target === handle,
        ignoreMutation: (m) => m.type !== "selection",
        update(next) {
          if (next.type !== node.type || next.attrs.src !== src) return false;
          attrs = next.attrs;
          paint(attrs);
          return true;
        },
        destroy() {
          live = false;
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        },
      };
    };
  },
}).configure({ inline: true });

export function AttachmentPreview({ path, close }: { path: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [unsupported, markUnsupported] = useState(false);
  const name = path
    .split("/")
    .pop()!
    .replace(/^[0-9a-f]{32}_/, "");
  const mime = assetMime(path);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    let live = true,
      owned: string | undefined;
    localObjectUrl(path)
      .then((next) => {
        if (!live) {
          URL.revokeObjectURL(next);
          return;
        }
        owned = next;
        setUrl(next);
      })
      .catch(() => {
        if (live) setError("读取失败，请确认原文件仍在笔记库的 assets 目录中。");
      });
    return () => {
      d.close();
      live = false;
      if (owned) URL.revokeObjectURL(owned);
    };
  }, [path]);
  return (
    <dialog
      aria-label="附件预览"
      ref={dialog}
      className="attachment-preview"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section>
        <header>
          <File size={17} />
          <strong>{name}</strong>
          <button title="关闭预览" onClick={close}>
            <X size={17} />
          </button>
        </header>
        {error ? (
          <p role="alert">{error}</p>
        ) : !url ? (
          <p>正在读取附件…</p>
        ) : (
          <>
            {!unsupported && mime.startsWith("video/") ? (
              <video controls src={url} onError={() => markUnsupported(true)} />
            ) : !unsupported && mime.startsWith("audio/") ? (
              <audio controls src={url} onError={() => markUnsupported(true)} />
            ) : mime.startsWith("image/") ? (
              <img alt={name} src={url} />
            ) : (
              <p>{unsupported ? "当前设备不支持此媒体格式，可另存后打开。" : path}</p>
            )}
            <a download={name} href={url}>
              <Download size={15} />
              另存附件
            </a>
          </>
        )}
      </section>
    </dialog>
  );
}
