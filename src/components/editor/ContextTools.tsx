import { DynamicToolbar } from "../motion/DynamicToolbar";
import { BubbleMenu, type Editor } from "@tiptap/react";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  Highlighter,
  RemoveFormatting,
  Link2,
  ArrowDown,
  ArrowRight,
  Minus,
  Plus,
} from "lucide-react";
import { useRef, useState } from "react";

function ImageActions({ editor }: { editor: Editor }) {
  const attrs = editor.getAttributes("image");
  const [editing, setEditing] = useState(false);
  const change = (patch: Record<string, unknown>) =>
    editor
      .chain()
      .updateAttributes("image", patch)
      .setNodeSelection(editor.state.selection.from)
      .run();
  if (editing)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          change({
            alt: String(new FormData(e.currentTarget).get("alt") || "").replace(/[\[\]|\n\r]/g, " "),
          });
          setEditing(false);
          editor.view.focus();
        }}
      >
        <input
          name="alt"
          aria-label="图片说明"
          placeholder="图片说明"
          autoFocus
          defaultValue={attrs.alt}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
              editor.view.focus();
            }
          }}
        />
        <button type="submit" onMouseDown={(e) => e.preventDefault()}>
          确定
        </button>
      </form>
    );
  return (
    <>
      {[160, 320, 640, null].map((width) => (
        <button
          key={width ?? "auto"}
          aria-pressed={attrs.width === width}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { change({ width }); editor.view.focus(); }}
          title={width ? "图片宽度 " + width + " px" : "恢复原图宽度"}
        >
          {width ?? "原宽"}
        </button>
      ))}
      <span className="format-rule" />
      <button onClick={() => setEditing(true)}>说明</button>
    </>
  );
}

function TableActions({ editor }: { editor: Editor }) {
  const { $from } = editor.state.selection;
  let rows = 0,
    cols = 0,
    header = false;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === "table") {
      const grid = $from.node(depth);
      rows = grid.childCount;
      cols = grid.firstChild?.childCount || 0;
      header = $from.index(depth) === 0;
      break;
    }
  }
  return (
    <>
      <button title="在下方插入行" onClick={() => editor.chain().focus().addRowAfter().run()}>
        <Plus />行<ArrowDown />
      </button>
      <button title="在右侧插入列" onClick={() => editor.chain().focus().addColumnAfter().run()}>
        <Plus />列<ArrowRight />
      </button>
      <span className="format-rule" />
      <button
        title="删除当前行"
        disabled={header || rows <= 1}
        onClick={() => editor.chain().focus().deleteRow().run()}
      >
        <Minus />行
      </button>
      <button
        title="删除当前列"
        disabled={cols <= 1}
        onClick={() => editor.chain().focus().deleteColumn().run()}
      >
        <Minus />列
      </button>
    </>
  );
}

export function ContextTools({ editor, link }: { editor: Editor; link: () => void }) {
  const toolbar = useRef<HTMLDivElement>(null);
  const image = editor.state.selection instanceof NodeSelection && editor.isActive("image");
  const cell = editor.isActive("table") && editor.state.selection.empty;
  const { selection, doc } = editor.state;
  const label = doc.textBetween(selection.from, selection.to, "\n", "\n");
  const wiki = !!editor.getAttributes("link")["data-wikilink"];
  const canLink =
    label.length > 0 &&
    label.length <= 160 &&
    label.trim() === label &&
    !/[\[\]\n|]/.test(label) &&
    !editor.isActive("code") &&
    !editor.isActive("link");
  const tools = [
    { label: "加粗", mark: "bold", icon: Bold },
    { label: "斜体", mark: "italic", icon: Italic },
    { label: "下划线", mark: "underline", icon: Underline },
    { label: "删除线", mark: "strike", icon: Strikethrough },
    { label: "高亮", mark: "highlight", icon: Highlighter },
    { label: "行内代码", mark: "code", icon: Code },
  ];
  return (
    <BubbleMenu
      editor={editor}
      updateDelay={60}
      tippyOptions={{
        duration: [150, 110],
        animation: "paper",
        onShow: (instance) => {
          const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
          const duration = instance.props.duration;
          if (Array.isArray(duration) && (duration[0] === 0) !== reduced) {
            instance.setProps({ duration: reduced ? [0, 0] : [150, 110] });
          }
          instance.popper.removeAttribute("inert");
        },
        onHide: (instance) => {
          instance.popper.setAttribute("inert", "");
        },
        appendTo: () => document.getElementById("root")!,
        offset: [0, 9],
        zIndex: 75,
        maxWidth: "calc(100vw - 20px)",
      }}
      shouldShow={({ editor: ed, state: { selection }, view }) => {
        // BubbleMenu updates can arrive after focus has moved into this editor's caption.
        if (!view.hasFocus() && !toolbar.current?.contains(document.activeElement)) return false;
        if (ed.isActive("codeBlock")) return false;
        if (selection instanceof NodeSelection) return ed.isActive("image");
        if (!(selection instanceof TextSelection)) return false;
        return selection.empty
          ? ed.isActive("table")
          : !!ed.state.doc.textBetween(selection.from, selection.to).trim();
      }}
    >
      <DynamicToolbar>
        <div
          ref={toolbar}
          role="toolbar"
          className="context-tools"
          aria-label={image ? "图片操作" : cell ? "表格操作" : "选区格式"}
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) e.preventDefault();
          }}
        >
          {image ? (
            <ImageActions editor={editor} key={editor.state.selection.from} />
          ) : cell ? (
            <TableActions editor={editor} />
          ) : (
            <>
              {tools.map(({ label, mark, icon: Icon }) => (
                <button
                  key={mark}
                  title={label}
                  aria-pressed={editor.isActive(mark)}
                  onClick={() => editor.chain().focus().toggleMark(mark).run()}
                >
                  <Icon />
                </button>
              ))}
              <span className="format-rule" />
              <button
                title={wiki ? "取消链接" : "链接到页面"}
                aria-pressed={wiki}
                disabled={!wiki && !canLink}
                onClick={() => {
                  if (wiki) editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  else if (canLink) link();
                }}
              >
                <Link2 />
                {wiki ? "取消链接" : "链接到页面"}
              </button>
              <button
                title="清除文本样式"
                onClick={() =>
                  editor
                    .chain()
                    .focus()
                    .unsetMark("code")
                    .unsetMark("bold")
                    .unsetMark("italic")
                    .unsetMark("strike")
                    .unsetMark("highlight")
                    .unsetMark("underline")
                    .run()
                }
              >
                <RemoveFormatting />
              </button>
            </>
          )}
        </div>
      </DynamicToolbar>
    </BubbleMenu>
  );
}
