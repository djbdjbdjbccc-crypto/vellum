import { Node } from "@tiptap/core";

const clamp = (value: number) =>
  Number.isFinite(value) ? Math.min(80, Math.max(20, Math.round(value))) : 50;

export const ResizableColumns = Node.create({
  name: "columns",
  group: "block",
  content: "column column",
  isolating: true,
  addAttributes() {
    return {
      ratio: {
        default: 50,
        parseHTML: (el) => clamp(Number(el.getAttribute("data-ratio") ?? 50)),
        renderHTML: (attrs) => (attrs.ratio === 50 ? {} : { "data-ratio": clamp(attrs.ratio) }),
      },
    };
  },
  parseHTML: () => [{ tag: "div[data-columns]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", { "data-columns": "", ...HTMLAttributes }, 0],
  addNodeView() {
    return ({ editor, getPos, node }) => {
      const dom = document.createElement("div");
      dom.dataset.columns = "";
      const contentDOM = document.createElement("div");
      contentDOM.className = "column-pair";
      const grip = document.createElement("button");
      grip.type = "button";
      grip.className = "column-splitter";
      grip.contentEditable = "false";
      grip.title = "拖动调整分栏 · 双击等宽 · 方向键微调";
      grip.setAttribute("role", "separator");
      grip.setAttribute("aria-label", "调整分栏宽度");
      grip.setAttribute("aria-orientation", "vertical");
      grip.setAttribute("aria-valuemin", "20");
      grip.setAttribute("aria-valuemax", "80");
      dom.append(contentDOM, grip);
      let ratio = clamp(node.attrs.ratio);
      let pending: number | undefined;
      function paint(n: number) {
        dom.style.setProperty("--column-left", n + "%");
        grip.setAttribute("aria-valuenow", String(n));
        grip.setAttribute("aria-valuetext", n + "% / " + (100 - n) + "%");
      }
      paint(ratio);
      function commit(n: number) {
        const pos = getPos();
        if (typeof pos !== "number" || editor.isDestroyed) return;
        const current = editor.state.doc.nodeAt(pos);
        if (current?.type !== node.type) return;
        const next = clamp(n);
        if (current.attrs.ratio !== next)
          editor.view.dispatch(
            editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, ratio: next }),
          );
      }
      grip.onpointerdown = (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        pending = ratio;
      };
      grip.onpointermove = (e) => {
        if (pending === undefined || !grip.hasPointerCapture(e.pointerId)) return;
        const rect = dom.getBoundingClientRect();
        pending = clamp((100 * (e.clientX - rect.left)) / rect.width);
        paint(pending);
      };
      grip.onpointerup = () => {
        if (pending !== undefined) commit(pending);
        pending = undefined;
      };
      grip.onlostpointercapture = () => {
        pending = undefined;
        paint(ratio);
      };
      grip.ondblclick = () => commit(50);
      grip.onkeydown = (e) => {
        const step = e.shiftKey ? 10 : 1;
        const target = (
          { ArrowLeft: ratio - step, ArrowRight: ratio + step, Home: 20, End: 80, Enter: 50 } as Record<
            string,
            number
          >
        )[e.key];
        if (typeof target === "number") {
          e.preventDefault();
          commit(target);
        }
      };
      return {
        dom,
        contentDOM,
        update(next) {
          if (next.type !== node.type) return false;
          ratio = clamp(next.attrs.ratio);
          paint(ratio);
          return true;
        },
        ignoreMutation: (m) => m.type !== "selection" && (m.target === dom || grip.contains(m.target)),
        stopEvent: (e) => grip.contains(e.target as HTMLElement),
      };
    };
  },
});
