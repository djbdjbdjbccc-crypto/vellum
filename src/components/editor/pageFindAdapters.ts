import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { StateEffect, StateField } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { Decoration as Mark, EditorView, type DecorationSet as Marks } from "@codemirror/view";
import { collectHits, literalPattern, type PageHit } from "../../lib/pageFind";

const findKey = new PluginKey<DecorationSet>("page-find");
export const richFind = Extension.create({
  name: "pageFind",
  addProseMirrorPlugins: () => [
    new Plugin({
      key: findKey,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, current) => tr.getMeta(findKey) ?? (tr.docChanged ? DecorationSet.empty : current),
      },
      props: { decorations: state => findKey.getState(state) },
    }),
  ],
});

const showMarks = StateEffect.define<Marks>();
export const sourceFind = StateField.define<Marks>({
  create: () => Mark.none,
  update(current, tr) {
    for (const effect of tr.effects) if (effect.is(showMarks)) return effect.value;
    return tr.docChanged ? Mark.none : current;
  },
  provide: field => EditorView.decorations.from(field),
});

export type PageEditor = Editor | EditorView;
export const docOf = (view: PageEditor) => view.state.doc;
export function selection(view: PageEditor) {
  if (view instanceof EditorView) {
    const { from, to } = view.state.selection.main;
    return { from, text: view.state.sliceDoc(from, to) };
  }
  const { from, to } = view.state.selection;
  return { from, text: view.state.doc.textBetween(from, to, "\n", "\n") };
}

export function matches(view: PageEditor, query: string, exactCase: boolean) {
  const hits: PageHit[] = [];
  const pattern = literalPattern(query, exactCase);
  if (!pattern) return hits;
  if (view instanceof EditorView) {
    collectHits(pattern, view.state.doc.toString(), 0, hits);
  } else {
    // Adjacent text nodes can differ solely in their bold/italic marks.
    // Never create a range through an inline atom, soft break or block boundary.
    view.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return;
      let text = "", start = pos + 1;
      node.forEach((child, offset) => {
        if (child.isText) text += child.text;
        else {
          collectHits(pattern, text, start, hits);
          text = "";
          start = pos + 1 + offset + child.nodeSize;
        }
      });
      collectHits(pattern, text, start, hits);
      return false;
    });
  }
  return hits;
}

export function highlight(view: PageEditor, hits: PageHit[], index: number, scroll: boolean) {
  // Bound editor decorations even for common punctuation in large notes.
  const start = Math.max(0, index - 200);
  const visible = hits.slice(start, start + 401);
  const cls = (i: number) => i + start === index ? "find-hit find-current" : "find-hit";
  const current = hits[index];
  if (view instanceof EditorView) {
    if (!view.dom.isConnected) return;
    const marks = Mark.set(visible.map(({ from, to }, i) => Mark.mark({ class: cls(i) }).range(from, to)));
    const reveal = scroll && current ? [EditorView.scrollIntoView(current.from, { y: "center" })] : [];
    view.dispatch({ effects: [showMarks.of(marks), ...reveal] });
  } else if (!view.isDestroyed) {
    const marks = DecorationSet.create(view.state.doc, visible.map(({ from, to }, i) =>
      Decoration.inline(from, to, { class: cls(i) })));
    view.view.dispatch(view.state.tr.setMeta(findKey, marks).setMeta("addToHistory", false));
    if (scroll && current) view.view.dom.querySelector(".find-current")?.scrollIntoView({ block: "nearest" });
  }
}

export function replaceHits(view: PageEditor, hits: PageHit[], value: string) {
  if (view instanceof EditorView) {
    view.dispatch({
      changes: hits.map(({ from, to }) => ({ from, to, insert: value })),
      annotations: isolateHistory.of("full"),
      userEvent: "input.replace",
    });
    return;
  }
  const { state } = view;
  const tr = closeHistory(state.tr);
  // Right-to-left changes leave original offsets valid; one undo restores the page.
  for (let i = hits.length - 1; i >= 0; --i) {
    const { from, to } = hits[i];
    const marks = state.doc.resolve(from).nodeAfter?.marks;
    if (value) tr.replaceWith(from, to, state.schema.text(value, marks));
    else tr.delete(from, to);
  }
  view.view.dispatch(tr);
  view.view.dispatch(closeHistory(view.state.tr));
}
