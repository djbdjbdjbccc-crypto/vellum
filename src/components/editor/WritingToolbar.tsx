import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import {
  Search,
  ChevronDown,
  Plus,
  Bold,
  CheckSquare,
  Code,
  Code2,
  Columns,
  Download,
  Ellipsis,
  FileCode2,
  FilePlus2,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  PanelTop,
  Paperclip,
  Quote,
  Redo2,
  Scan,
  Shrink,
  Sparkles,
  Star,
  Table,
  Undo2,
} from "lucide-react";
import { KnowledgeButtons } from "../knowledge/KnowledgeButtons";
import { readingSizes, useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { NoteDocument } from "../../types/vellum";

interface Props {
  find: () => void;
  editor: Editor | null;
  mode: "rich" | "source";
  setMode: (mode: "rich" | "source") => void;
  compact: boolean;
  doc: NoteDocument;
  title: string;
  before: () => Promise<boolean>;
  bookmarked: boolean;
  bookmark: () => void;
  appearance: (patch: Record<string, unknown>) => void;
  writing?: boolean;
  toggleWriting?: () => void;
  child: () => void;
  link: () => void;
  template: () => void;
  attach: () => void;
  uploading: boolean;
  columns: () => void;
  ai?: () => void;
  convert?: () => void;
}

export function WritingToolbar({
  find,
  link,
  editor,
  mode,
  setMode,
  compact,
  doc,
  title,
  before,
  bookmarked,
  bookmark,
  appearance,
  writing,
  toggleWriting,
  child,
  template,
  attach,
  uploading,
  columns,
  ai,
  convert,
}: Props) {
  const [open, setOpen] = useState<false | "insert" | "format" | "more">(false);
  const airy = useWorkspaceStore((s) => s.airy);
  const readingSize = useWorkspaceStore((s) => s.readingSize);
  const setReadingSize = useWorkspaceStore((s) => s.setReadingSize);
  useEffect(() => setOpen(false), [mode]);
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      const target = e.target instanceof Element ? e.target : null;
      if (!target || !more.current?.contains(target) || !target.closest(".writing-menu,[aria-expanded]"))
        setOpen(false);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        setOpen(false);
        more.current?.querySelector<HTMLButtonElement>("button[aria-expanded=true]")?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const tools: [string, ReactNode, () => void, string?][] =
    editor && mode === "rich"
      ? [
          ["撤销", <Undo2 />, () => editor.chain().focus().undo().run()],
          ["重做", <Redo2 />, () => editor.chain().focus().redo().run()],
          ["加粗", <Bold />, () => editor.chain().focus().toggleBold().run(), "bold"],
          ["斜体", <Italic />, () => editor.chain().focus().toggleItalic().run(), "italic"],
          ["高亮", <Highlighter />, () => editor.chain().focus().toggleHighlight().run(), "highlight"],
          ["行内代码", <Code />, () => editor.chain().focus().toggleCode().run(), "code"],
          ["无序列表", <List />, () => editor.chain().focus().toggleBulletList().run(), "bulletList"],
          [
            "有序列表",
            <ListOrdered />,
            () => editor.chain().focus().toggleOrderedList().run(),
            "orderedList",
          ],
          ["待办清单", <CheckSquare />, () => editor.chain().focus().toggleTaskList().run(), "taskList"],
          [
            "引用 / Callout",
            <Quote />,
            () => editor.chain().focus().toggleBlockquote().run(),
            "blockquote",
          ],
          [
            "插入表格",
            <Table />,
            () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
          ],
          ["链接到页面", <Link2 />, link],
          ["插入左右分栏", <Columns />, columns],
          ["新建子页面", <FilePlus2 />, child],
          ["插入笔记模板", <FileCode2 />, template],
        ]
      : [];
  function format(index: number) {
    const [name, icon, action, mark] = tools[index];
    return (
      <button
        key={name}
        title={name}
        aria-label={name}
        aria-pressed={mark ? editor?.isActive(mark) : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setOpen(false);
          action();
        }}
      >
        {icon}
        {name}
      </button>
    );
  }
  return (
    <div className="writing-tools" ref={more}>
      <div className="writing-actions">
        <div className="mode-picker">
          <button
            aria-pressed={mode === "rich"}
            title="富块编辑 (Ctrl+E)"
            onClick={() => setMode("rich")}
          >
            <PanelTop />
            富块
          </button>
          <button
            aria-pressed={mode === "source"}
            title="Markdown 源码 (Ctrl+E)"
            onClick={() => setMode("source")}
          >
            <Code2 />
            源码
          </button>
        </div>
        {tools.length > 0 &&
          (["insert", "format"] as const).map((group) => {
            const insert = group === "insert";
            const label = insert ? "插入" : "格式";
            return (
              <div key={group} className="tool-group">
                <button
                  aria-expanded={open === group}
                  onClick={() => setOpen(open === group ? false : group)}
                >
                  {insert && <Plus />}
                  {label}
                  <ChevronDown />
                </button>
                {open === group && (
                  <div className="writing-menu tool-dropdown" data-tool={group} aria-label={label}>
                    {insert && (
                      <button
                        disabled={uploading}
                        onClick={() => {
                          setOpen(false);
                          attach();
                        }}
                      >
                        <Paperclip />
                        图片或附件
                      </button>
                    )}
                    {(insert ? [11, 13, 14, 10, 12, 8, 9] : [0, 1, 2, 3, 4, 5, 6, 7]).map(format)}
                  </div>
                )}
              </div>
            );
          })}
        {!compact && (
          <div className="writing-knowledge">
            <KnowledgeButtons name={title || doc.title} paths={[doc.path]} before={before} />
          </div>
        )}
        <div className="writing-end">
          {mode === "rich" && (
            <button
              className="quick-attach"
              disabled={uploading}
              onClick={attach}
              title={uploading ? "正在添加…" : "插入图片或附件"}
            >
              <Paperclip />
            </button>
          )}
          <button
            className="quick-bookmark"
            aria-pressed={bookmarked}
            title="收藏页面"
            onClick={bookmark}
          >
            <Star fill={bookmarked ? "currentColor" : "none"} />
          </button>
          {toggleWriting && (
            <button
              onClick={toggleWriting}
              aria-pressed={writing}
              title={writing ? "退出专注 (Esc)" : "专注写作 (Ctrl+Shift+F)"}
            >
              {writing ? <Shrink /> : <Scan />}
              <span>{writing ? "退出专注" : "专注"}</span>
            </button>
          )}
          <div>
            <button
              title="更多页面操作"
              aria-label="更多页面操作"
              aria-expanded={open === "more"}
              onClick={() => setOpen(open === "more" ? false : "more")}
            >
              <Ellipsis />
            </button>
            {open === "more" && (
              <div
                className="writing-menu"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("button")) setOpen(false);
                }}
              >
                <button onClick={find} title="页内查找 (Ctrl+F) · 替换 (Ctrl+H)">
                  <Search /> 查找与替换
                </button>
                <label>
                  字体
                  <select
                    value={doc.appearance.font || "sans"}
                    title="页面字体风格"
                    onChange={(e) => appearance({ font: e.target.value })}
                  >
                    <option value="sans">无衬线</option>
                    <option value="serif">衬线</option>
                    <option value="mono">等宽</option>
                  </select>
                </label>
                <label>
                  行距
                  <select
                    title="行距（仅本机）"
                    value={airy ? "airy" : "standard"}
                    onChange={(e) => useWorkspaceStore.getState().setAiry(e.target.value === "airy")}
                  >
                    <option value="standard">标准</option>
                    <option value="airy">舒展</option>
                  </select>
                </label>
                <label>
                  正文字号
                  <select
                    title="正文字号（仅本机）"
                    value={readingSize}
                    onChange={(e) => setReadingSize(Number(e.target.value))}
                  >
                    {readingSizes.map((size) => (
                      <option key={size} value={size}>
                        {size} px{size === 16 ? " · 默认" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <button onClick={() => appearance({ full_width: !doc.appearance.full_width })}>
                  {doc.appearance.full_width ? <Minimize2 /> : <Maximize2 />}
                  {doc.appearance.full_width ? "标准版宽" : "宽屏模式"}
                </button>
                {convert && (
                  <button onClick={convert}>
                    <Download />
                    转换/导出
                  </button>
                )}
                {ai && mode === "rich" && (
                  <button onClick={ai}>
                    <Sparkles />
                    AI 写作
                  </button>
                )}
                <button className="more-bookmark" aria-pressed={bookmarked} onClick={bookmark}>
                  <Star fill={bookmarked ? "currentColor" : "none"} />
                  {bookmarked ? "取消收藏" : "收藏页面"}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
