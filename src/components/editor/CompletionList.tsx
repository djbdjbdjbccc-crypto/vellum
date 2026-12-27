import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";

export function CompletionList({
  editor,
  items,
  selected,
  pick,
  close,
}: {
  editor: Editor;
  items: { id: string; label: string; icon: ReactNode; detail?: string }[];
  selected: number;
  pick: (index: number) => void;
  close: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || editor.isDestroyed) return;
    const wrap = editor.view.dom.closest(".vellum-editor-wrap");
    if (!wrap) return;
    const place = () => {
      if (editor.isDestroyed) return;
      const cursor = editor.view.coordsAtPos(editor.state.selection.from);
      const box = wrap.getBoundingClientRect();
      if (cursor.bottom < box.top || cursor.top > box.bottom) {
        close();
        return;
      }
      const above = cursor.top - box.top,
        below = box.bottom - cursor.bottom;
      el.style.width = Math.min(304, box.width - 16) + "px";
      el.style.maxHeight = Math.min(292, Math.max(64, Math.max(above, below) - 12)) + "px";
      el.style.left =
        Math.max(box.left + 8, Math.min(cursor.left, box.right - el.offsetWidth - 8)) + "px";
      el.style.top =
        (below < Math.min(292, el.scrollHeight) + 12 && above > below
          ? cursor.top - el.offsetHeight - 5
          : cursor.bottom + 5) + "px";
    };
    place();
    const option = el.querySelector<HTMLElement>('[aria-selected="true"]');
    if (option) {
      if (option.offsetTop < el.scrollTop) el.scrollTop = option.offsetTop;
      if (option.offsetTop + option.offsetHeight > el.scrollTop + el.clientHeight)
        el.scrollTop = option.offsetTop + option.offsetHeight - el.clientHeight;
    }
    const observer = new ResizeObserver(place);
    observer.observe(wrap);
    wrap.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      wrap.removeEventListener("scroll", place);
    };
  });
  return (
    <div className="completion-list" role="listbox" aria-label="插入候选" ref={list}>
      {items.length === 0 && <div>继续输入双链目标</div>}
      {items.map((item, i) => (
        <button
          key={item.id}
          role="option"
          aria-selected={selected === i}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => pick(i)}
        >
          {item.icon}
          <span>{item.label}</span>
          {item.detail && <small>{item.detail}</small>}
        </button>
      ))}
    </div>
  );
}
