import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { useWorkspaceStore } from "../stores/useWorkspaceStore";
import type { NoteDocument } from "../types/vellum";

export function pageTarget(path: string) {
  return path.replace(/\.md$/i, "");
}
export function safeWiki(text: string) {
  return !!text.trim() && !/[\[\]|\r\n]/.test(text);
}
export function linkAttrs(target: string) {
  return { "data-wikilink": target, href: "vellum-wikilink://" + encodeURIComponent(target) };
}
export function insertLink(editor: Editor, target: string, label: string, from: number, to: number) {
  return editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, [
      { type: "text", text: label, marks: [{ type: "link", attrs: linkAttrs(target) }] },
    ])
    .command(({ tr }) => {
      tr.removeStoredMark(editor.schema.marks.link);
      return true;
    })
    .run();
}

export interface Destination {
  fragment?: string;
  mention?: { line: number; context: string; target: string; occurrence: number };
}
export function openLinkedPage(path: string, title: string, destination: Destination = {}) {
  const state = useWorkspaceStore.getState();
  if (state.sidePeekPath) state.openSidePeek(null);
  state.openItem("note", path, title);
  useWorkspaceStore.setState({
    linkJump:
      destination.fragment || destination.mention
        ? { ...destination, path, root: state.vaultInfo?.root_path, pane: state.activePaneId }
        : undefined,
  });
}

const suffix = /\s\^([a-zA-Z0-9_-]{2,48})\s*$/;
export function blockId(text: string) {
  return text.match(suffix)?.[1];
}
export async function copyBlockLink(
  editor: Editor,
  path: string,
  from: number,
  to: number,
  save: () => Promise<boolean>,
) {
  const node = editor.state.doc.nodeAt(from);
  if (
    !node ||
    !["paragraph", "heading"].includes(node.type.name) ||
    from + node.nodeSize !== to ||
    !node.textContent.trim()
  )
    throw Error("请在一段正文或标题上复制链接");
  if (!safeWiki(path) || path.includes("#")) throw Error("请先移除路径中的 #、方括号或竖线");
  const current = blockId(node.textContent);
  const id = current || "v-" + crypto.randomUUID().slice(0, 12);
  const label =
    node.textContent
      .replace(suffix, "")
      .replace(/[\[\]|\r\n]/g, " ")
      .trim()
      .slice(0, 38) || "查看段落";
  if (!current) {
    const tr = closeHistory(editor.state.tr);
    tr.insert(to - 1, editor.schema.text(" ^" + id));
    editor.view.dispatch(tr);
    editor.view.dispatch(closeHistory(editor.state.tr));
  }
  if (!(await save())) throw Error("段落还未保存，请处理保存提示后再复制");
  const matches: number[] = [];
  editor.state.doc.descendants((n, pos) => {
    if (n.isTextblock && blockId(n.textContent) === id) matches.push(pos);
  });
  if (matches.length !== 1) throw Error("段落标识已变化或重复，请在源码中检查 ^" + id);
  const text = "[[" + pageTarget(path) + "#^" + id + "|" + label + "]]";
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return text;
  }
}

export function findDestination(doc: NoteDocument, dest: Destination) {
  if (dest.mention) {
    const { line, context, target, occurrence } = dest.mention;
    let count = 0;
    const index = doc.links.findIndex(
      (l) => l.line === line && l.context === context && l.target === target && count++ === occurrence,
    );
    if (index < 0) return;
    return { line, selector: "a[data-wikilink]", index };
  }
  const fragment = dest.fragment || "";
  if (fragment.startsWith("^")) {
    const id = fragment.slice(1);
    const matches = doc.block_ids.filter((b) => b.id === id);
    if (matches.length !== 1) return;
    return { line: matches[0].line, id };
  }
  const key = fragment.toLowerCase();
  const index = doc.headings.findIndex(
    (h) => h.text.toLowerCase() === key || h.slug.toLowerCase() === key,
  );
  if (index < 0) return;
  return { line: doc.headings[index].line, selector: "h1,h2,h3,h4,h5,h6", index };
}
