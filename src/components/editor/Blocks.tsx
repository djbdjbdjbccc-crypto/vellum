import { shortcut } from "../../lib/shortcuts";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Extension, Node, type Editor } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ResizableColumns } from "./ResizableColumns";
import { closeHistory } from "@tiptap/pm/history";
import { GripVertical } from "lucide-react";

export const WikiLink = Link.extend({
  addAttributes() {
    return { ...this.parent?.(), "data-wikilink": { default: null }, "data-embed": { default: null } };
  },
  renderHTML(args) {
    const attrs = args.HTMLAttributes;
    if (attrs["data-wikilink"])
      return [
        "a",
        { ...attrs, class: attrs["data-embed"] === "true" ? "vellum-embed-chip" : "vellum-wikilink" },
        0,
      ];
    return this.parent!(args);
  },
});

export const blockExtensions = [
  Extension.create({
    name: "paragraphIds",
    addProseMirrorPlugins() {
      // Presentation only. The Markdown suffix remains editable and copyable.
      const cache = new WeakMap<object, DecorationSet>();
      return [
        new Plugin({
          props: {
            decorations({ doc }) {
              const known = cache.get(doc);
              if (known) return known;
              const ids: Decoration[] = [];
              doc.descendants((node, pos) => {
                if (!node.isTextblock) return;
                if (["paragraph", "heading"].includes(node.type.name)) {
                  const marker = node.lastChild?.text?.match(/\s\^[a-zA-Z0-9_-]{2,48}\s*$/);
                  if (marker) {
                    const end = pos + node.nodeSize - 1;
                    ids.push(Decoration.inline(end - marker[0].length, end, { class: "paragraph-id" }));
                  }
                }
                return false;
              });
              const set = DecorationSet.create(doc, ids);
              cache.set(doc, set);
              return set;
            },
          },
        }),
      ];
    },
  }),
  ResizableColumns,
  Node.create({
    name: "column",
    content: "block+",
    isolating: true,
    parseHTML: () => [{ tag: "div[data-column]" }],
    renderHTML: () => ["div", { "data-column": "" }, 0],
  }),
  Node.create({
    name: "fold",
    group: "block",
    content: "foldTitle block+",
    defining: true,
    parseHTML: () => [{ tag: "details" }],
    renderHTML: () => ["details", {}, 0],
    addNodeView() {
      return () => {
        const dom = document.createElement("details");
        dom.addEventListener("click", (e) => {
          if ((e.target as Element).closest("summary") && window.getSelection()?.isCollapsed) {
            e.preventDefault();
            dom.open = !dom.open;
          }
        });
        return {
          dom,
          contentDOM: dom,
          ignoreMutation: (m) => m.type === "attributes" && m.target === dom,
        };
      };
    },
  }),
  Node.create({
    name: "foldTitle",
    content: "inline*",
    parseHTML: () => [{ tag: "summary" }],
    renderHTML: () => ["summary", {}, 0],
  }),
];

type Range = { from: number; to: number };
export function BlockControls({
  editor,
  copyLink,
}: {
  editor: Editor;
  copyLink: (from: number, to: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [handle, position] = useState<{ top: number; left: number; range: Range } | null>(null);
  const [open, show] = useState(false);
  const drag = useRef<Range | null>(null);
  const [line, mark] = useState<React.CSSProperties>();
  useLayoutEffect(() => {
    if (!open || !handle) return;
    const menu = ref.current?.querySelector<HTMLElement>('[role="menu"]');
    const wrap = ref.current?.closest(".vellum-editor-wrap");
    if (!menu || !wrap) return;
    const box = wrap.getBoundingClientRect();
    const rect = menu.getBoundingClientRect();
    menu.style.top = Math.max(box.top + 8 - rect.top, Math.min(0, box.bottom - rect.bottom - 8)) + "px";
    menu.style.left = 20 + Math.min(0, box.right - rect.right - 8) + "px";
  }, [handle, open]);
  function choose(range: Range) {
    const { from, to, empty } = editor.state.selection;
    if (!empty && from < range.to && to > range.from) {
      const r = editor.state.doc
        .resolve(from)
        .blockRange(editor.state.doc.resolve(to), (n) =>
          ["doc", "column", "fold"].includes(n.type.name),
        );
      if (r) return { from: r.start, to: r.end };
    }
    return range;
  }
  function moveSibling(range: Range, dir: number) {
    const { doc } = editor.state;
    const start = doc.resolve(range.from),
      end = doc.resolve(range.to);
    const sibling = dir < 0 ? start.nodeBefore : end.nodeAfter;
    if (
      !sibling ||
      sibling.type.name === "foldTitle" ||
      !["doc", "column", "fold"].includes(start.parent.type.name)
    )
      return;
    action(range, "move", dir < 0 ? range.from - sibling.nodeSize : range.to + sibling.nodeSize);
  }
  function action(range: Range, what: string, destination?: number) {
    const { from, to } = range;
    const { doc, tr } = editor.state;
    if (from < 0 || to > doc.content.size) return;
    const start = doc.resolve(from),
      end = doc.resolve(to);
    if (
      !start.sameParent(end) ||
      !["doc", "column", "fold"].includes(start.parent.type.name) ||
      start.nodeAfter?.type.name === "foldTitle"
    )
      return;
    const slice = doc.slice(from, to);
    let landed: number | undefined;
    closeHistory(tr);
    if (what === "move" && destination !== undefined && (destination < from || destination > to)) {
      const destParent = doc.resolve(destination);
      if (!destParent.parent.canReplace(destParent.index(), destParent.index(), slice.content)) return;
      tr.delete(from, to);
      const dest = tr.mapping.map(destination);
      tr.replace(dest, dest, slice);
      landed = dest;
      const first = TextSelection.near(tr.doc.resolve(dest));
      const last = TextSelection.near(tr.doc.resolve(dest + slice.size), -1);
      tr.setSelection(
        editor.state.selection.empty || first.from > last.to
          ? first
          : TextSelection.between(first.$from, last.$to),
      );
    } else if (what === "copy") {
      tr.replace(to, to, slice);
      // Identity belongs to the original, never its duplicate.
      const markers: Array<{ from: number; to: number }> = [];
      slice.content.descendants((n, offset) => {
        if (!["paragraph", "heading"].includes(n.type.name)) return;
        const match = n.textContent.match(/\s\^[a-zA-Z0-9_-]{2,48}\s*$/);
        if (match) {
          const end = to + offset + 1 + n.content.size;
          markers.push({ from: end - match[0].length, to: end });
        }
      });
      for (const marker of markers.reverse()) tr.delete(marker.from, marker.to);
    } else if (what === "delete") tr.delete(from, to);
    else if (what === "up" || what === "down") return moveSibling(range, what === "up" ? -1 : 1);
    else if (what === "paragraph" || /^h[1-3]$/.test(what)) {
      if (!slice.content.content.every((node) => ["paragraph", "heading"].includes(node.type.name)))
        return;
      if (what === "paragraph") tr.setBlockType(from, to, editor.schema.nodes.paragraph);
      else tr.setBlockType(from, to, editor.schema.nodes.heading, { level: Number(what[1]) });
    } else return;
    editor.view.dispatch(tr.scrollIntoView());
    if (landed !== undefined && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const block = editor.view.nodeDOM(landed);
      if (block instanceof HTMLElement) {
        const color = getComputedStyle(block);
        block.animate(
          [
            { backgroundColor: color.getPropertyValue("--accent-soft") },
            { backgroundColor: color.backgroundColor },
          ],
          { duration: 420, easing: "ease-out" },
        );
      }
    }
    editor.view.focus();
    show(false);
    position(null);
  }
  useEffect(() => {
    const dom = editor.view.dom,
      host = ref.current!.parentElement!;
    function locate(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest(
        ".ProseMirror > *, [data-column] > *, details > :not(summary)",
      ) as HTMLElement | null;
      if (!el || !dom.contains(el)) return;
      const start = editor.view.posAtDOM(
        el.parentNode!,
        Array.prototype.indexOf.call(el.parentNode!.childNodes, el),
      );
      const node = editor.state.doc.nodeAt(start);
      if (!node?.isBlock || node.type.name === "foldTitle") return;
      const rect = el.getBoundingClientRect(),
        base = host.getBoundingClientRect();
      return {
        top: rect.top - base.top,
        left: rect.left - base.left - 23,
        range: { from: start, to: start + node.nodeSize },
        rect,
      };
    }
    function hover(e: MouseEvent) {
      if (open || drag.current) return;
      const hit = locate(e);
      if (hit) position(hit);
    }
    function menu(e: MouseEvent) {
      const hit = locate(e);
      if (!hit || e.shiftKey) return;
      e.preventDefault();
      position(hit);
      show(true);
    }
    function over(e: DragEvent) {
      if (!drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      const hit = locate(e);
      if (!hit) {
        mark(undefined);
        return;
      }
      const after = e.clientY > hit.rect.top + hit.rect.height / 2;
      const destination = after ? hit.range.to : hit.range.from;
      if (destination >= drag.current.from && destination <= drag.current.to) {
        mark(undefined);
        return;
      }
      if (e.type === "drop") {
        action(drag.current, "move", destination);
        drag.current = null;
        mark(undefined);
      } else
        mark({
          left: hit.left + 23,
          top: hit.top + (after ? hit.rect.height : 0),
          width: hit.rect.width,
        });
    }
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      const binding = shortcut(e);
      if (binding === "moveUp" || binding === "moveDown") {
        const { $from, $to } = editor.state.selection;
        const range = $from.blockRange($to, (n) => ["doc", "column", "fold"].includes(n.type.name));
        if (range) {
          e.preventDefault();
          e.stopPropagation();
          moveSibling({ from: range.start, to: range.end }, e.key === "ArrowUp" ? -1 : 1);
        }
        return;
      }
      if (e.key === "Escape") show(false);
      if (binding !== "duplicate") return;
      const r = editor.state.selection.$from.blockRange(editor.state.selection.$to, (n) =>
        ["doc", "column", "fold"].includes(n.type.name),
      );
      if (r) {
        e.preventDefault();
        action({ from: r.start, to: r.end }, "copy");
      }
    }
    function dismiss(e: MouseEvent) {
      if (!ref.current?.contains(e.target as HTMLElement)) show(false);
    }
    const reset = () => {
      show(false);
      position(null);
      drag.current = null;
      mark(undefined);
    };
    editor.on("update", reset);
    dom.addEventListener("mousemove", hover);
    dom.addEventListener("contextmenu", menu);
    dom.addEventListener("keydown", keys, true);
    const leave = (e: DragEvent) => {
      if (!(e.relatedTarget instanceof window.Node) || !host.contains(e.relatedTarget)) mark(undefined);
    };
    host.addEventListener("dragleave", leave);
    host.addEventListener("dragover", over, true);
    host.addEventListener("drop", over, true);
    document.addEventListener("mousedown", dismiss);
    return () => {
      editor.off("update", reset);
      dom.removeEventListener("mousemove", hover);
      dom.removeEventListener("contextmenu", menu);
      dom.removeEventListener("keydown", keys, true);
      host.removeEventListener("dragleave", leave);
      host.removeEventListener("dragover", over, true);
      host.removeEventListener("drop", over, true);
      document.removeEventListener("mousedown", dismiss);
    };
  }, [editor, open]);
  const range =
    open && handle && handle.range.to <= editor.state.doc.content.size ? choose(handle.range) : null;
  const convertible =
    range &&
    editor.state.doc
      .slice(range.from, range.to)
      .content.content.every((n) => ["paragraph", "heading"].includes(n.type.name));
  return (
    <div ref={ref} contentEditable={false}>
      {line && <div className="drop-line" style={line} />}
      {handle && (
        <div className="block-grip" style={{ left: handle.left, top: handle.top }}>
          <button
            draggable
            title="拖动块 · 单击打开菜单 · 选中多段可一起移动"
            aria-label="块操作"
            onMouseDown={(e) => {
              if (!editor.state.selection.empty) e.stopPropagation();
            }}
            onClick={() => show(!open)}
            onDragStart={(e) => {
              drag.current = choose(handle.range);
              e.dataTransfer.setData("application/x-vellum-block", "move");
              e.dataTransfer.effectAllowed = "move";
              // A small local preview follows the pointer even for very long selections.
              const { from, to } = drag.current;
              const preview = document.createElement("div");
              preview.className = "block-drag-preview";
              preview.textContent =
                editor.state.doc.textBetween(from, Math.min(to, from + 80), " · ", "附件") || "移动块";
              document.body.appendChild(preview);
              e.dataTransfer.setDragImage(preview, 12, 12);
              setTimeout(() => preview.remove(), 0);
            }}
            onDragEnd={() => {
              drag.current = null;
              mark(undefined);
            }}
          >
            <GripVertical size={16} />
          </button>
          {open && (
            <div role="menu">
              {convertible &&
                range &&
                editor.state.doc.nodeAt(range.from)?.nodeSize === range.to - range.from && (
                  <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      show(false);
                      position(null);
                      copyLink(range.from, range.to);
                    }}
                  >
                    复制段落链接
                  </button>
                )}
              {[
                ["copy", "创建副本  Ctrl+D"],
                ["up", "上移块  Alt+↑"],
                ["down", "下移块  Alt+↓"],
                ["h1", "转为一级标题"],
                ["h2", "转为二级标题"],
                ["h3", "转为三级标题"],
                ["paragraph", "转为正文"],
                ["delete", "删除块"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  disabled={
                    !!range &&
                    ((!convertible && ["paragraph", "h1", "h2", "h3"].includes(id)) ||
                      (id === "up" &&
                        [undefined, "foldTitle"].includes(
                          editor.state.doc.resolve(range.from).nodeBefore?.type.name,
                        )) ||
                      (id === "down" && !editor.state.doc.resolve(range.to).nodeAfter))
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => action(choose(handle.range), id)}
                >
                  {label}
                </button>
              ))}
              <button
                onClick={() => {
                  editor.chain().focus().undo().run();
                  show(false);
                }}
              >
                撤销
              </button>
              <button
                onClick={() => {
                  editor.chain().focus().redo().run();
                  show(false);
                }}
              >
                重做
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
