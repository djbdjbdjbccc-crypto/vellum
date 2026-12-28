import { readingPosition } from "../../lib/readingPositions";
import { shortcut } from "../../lib/shortcuts";
import { remember } from "../../lib/locations";
import { Location } from "../workspace/Location";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { PageTrail } from "../workspace/WorkspaceStart";
import { LinkDialog, type PageChoice } from "./LinkDialog";
import {
  blockId,
  copyBlockLink,
  findDestination,
  insertLink,
  linkAttrs,
  openLinkedPage,
  pageTarget,
  safeWiki,
} from "../../lib/pageLinks";
import { createChild, startCreate } from "../../lib/pageActions";
import { confirmDialog, pickDialog } from "../workspace/ActionDialog";
import { PageFind, type FindRequest } from "./PageFind";
import { richFind, sourceFind } from "./pageFindAdapters";
import { WritingToolbar } from "./WritingToolbar";
import { CompletionList } from "./CompletionList";
import { usePage } from "../../lib/drafts";
import { layoutProblem } from "../../lib/markdownCodec";
import { blockExtensions, BlockControls, WikiLink } from "./Blocks";
import React, { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";

import { AttachmentPreview, VaultImage, vaultAsset, assetMime } from "./Attachments";
import { ContextTools } from "./ContextTools";
import "./blocks.css";
import Highlight from "@tiptap/extension-highlight";
import Typography from "@tiptap/extension-typography";
import Underline from "@tiptap/extension-underline";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown as cmMarkdown } from "@codemirror/lang-markdown";
import {
  FileText,
  Paperclip,
  Check,
  CheckSquare,
  Code,
  Code2,
  Columns,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Quote,
  Sparkles,
  Table as TableIcon,
  Wand2,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { editorHtmlToMarkdown, markdownToEditorHtml } from "../../lib/markdownCodec";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { NoteDocument, SearchHit } from "../../types/vellum";
const EmbeddedBlocksRenderer = React.lazy(() =>
  import("./RichPreviewWidgets").then((m) => ({ default: m.EmbeddedBlocksRenderer })),
);

const COVER_PRESETS = [
  "linear-gradient(135deg, #1e293b 0%, #334155 50%, #475569 100%)",
  "linear-gradient(135deg, #312e81 0%, #4f46e5 55%, #818cf8 100%)",
  "linear-gradient(135deg, #064e3b 0%, #059669 60%, #34d399 100%)",
  "linear-gradient(135deg, #7c2d12 0%, #ea580c 55%, #fb923c 100%)",
  "linear-gradient(135deg, #581c87 0%, #9333ea 55%, #c084fc 100%)",
];

const ICON_PRESETS = ["✦", "📝", "🏛️", "⚡", "🚀", "📚", "🧠", "🔬", "🎨", "📅", "⚙️", "💡"];

interface DualModeEditorProps {
  notePath: string;
  compact?: boolean;
  paneId?: string;
  writing?: boolean;
  toggleWriting?: () => void;
  onFocusNote?: (doc: NoteDocument) => void;
}


function countText(value: string) {
  return (
    value.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\p{N}]+|[\p{L}]/gu,
    )?.length || 0
  );
}
const sourceStyle = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, color: "var(--accent)", fontWeight: "650" },
    { tag: tags.strong, fontWeight: "bold" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.quote, color: "var(--text-muted)" },
    { tag: tags.monospace, backgroundColor: "var(--bg-code)", color: "var(--warning)" },
    { tag: [tags.link, tags.url], color: "var(--accent)", textDecoration: "underline" },
    { tag: tags.processingInstruction, color: "var(--text-faint)" },
  ]),
);
export const DualModeEditor: React.FC<DualModeEditorProps> = ({
  notePath,
  compact = false,
  onFocusNote,
  paneId,
  writing,
  toggleWriting,
}) => {
  const {
    theme,
    readingSize,
    bookmarks,
    toggleBookmark,
    openItem,
    openConverter,
    refreshVault,
    setActiveNoteDoc,
    corePlugins,
    notify,
  } = useWorkspaceStore();

  const activePane = useWorkspaceStore((s) => s.activePaneId);
  const outlineVisible = useWorkspaceStore((s) => s.rightTab === "outline");
  const root = useWorkspaceStore((s) => s.vaultInfo?.root_path || "");
  const { session, draft, status: saveState, warning, message, disk } = usePage(root, notePath);
  const doc = draft?.base;
  const titleDraft = String(draft?.props.title ?? doc?.title ?? "");
  const bodyDraft = draft?.body ?? "";
  const airy = useWorkspaceStore((s) => s.airy);
  const [selected, setSelected] = useState(0);
  const rawDraft = draft?.source ?? doc?.raw ?? "";
  const tabKey = JSON.stringify([root, paneId, compact, notePath]);
  const position = React.useMemo(() => readingPosition(root, paneId ?? "peek", notePath), [tabKey]);
  const [chosenMode, chooseMode] = useState<"rich" | "source">(() =>
    position.page.sourceMode ? "source" : "rich",
  );
  useEffect(() => position.choose(chosenMode === "source"), [position, chosenMode]);
  const invalidHeader = React.useMemo(
    () => !!doc && /^---\r?\n/.test(doc.raw) && doc.raw.replace(/\r\n/g, "\n") === doc.body,
    [doc],
  );
  const unsafe = React.useMemo(() => layoutProblem(bodyDraft), [bodyDraft]) || invalidHeader;
  const mode = unsafe || draft?.source !== undefined ? "source" : chosenMode;
  const lastBody = useRef<string | null>(null);
  const [comparing, compare] = useState(false);
  const [merged, merge] = useState("");
  const setMode = async (next: "rich" | "source") => {
    if (await session.flush()) chooseMode(next);
    else if (next === "source" && draft?.source !== undefined) chooseMode(next);
  };
  const [showIconPicker, setShowIconPicker] = useState(false);

  // Slash Menu (`/`) & Wikilink Autocomplete (`[[`)
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashFilter, setSlashFilter] = useState("");
  const [choice, setChoice] = useState(0);
  const closePicker = () => {
    setSlashOpen(false);
    setWikiOpen(false);
  };
  const [wikiOpen, setWikiOpen] = useState(false);
  const [wikiQuery, setWikiQuery] = useState("");
  const [wikiHits, setWikiHits] = useState<SearchHit[]>([]);

  // Inline AI Writer bar
  const [aiBarOpen, setAiBarOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const aiEpoch = useRef(0);
  useEffect(() => {
    if (!corePlugins.ai_copilot) {
      setAiBarOpen(false);
      setAiPrompt("");
      setAiBusy(false);
    }
    return () => { aiEpoch.current++; };
  }, [corePlugins.ai_copilot]);

  // Template picker & Obsidian Hover Page Preview
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templates, setTemplates] = useState<[string, string][]>([]);
  const [hoverPreview, setHoverPreview] = useState<{
    x: number;
    y: number;
    maxH?: number;
    title: string;
    path: string;
    excerpt: string;
    tags: string[];
  } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const isHydratingRef = useRef(false);
  const cmContainerRef = useRef<HTMLDivElement | null>(null);
  const cmViewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    if (!doc) return;
    const state = useWorkspaceStore.getState();
    const active = state.panes.find((p) => p.id === state.activePaneId);
    if (
      !compact &&
      activePane === paneId &&
      active?.tabs.find((t) => t.id === active.activeTabId)?.path === doc.path
    )
      setActiveNoteDoc(doc);
    if (state.panes.some((p) => p.tabs.some((t) => t.path === doc.path && t.title !== doc.title))) {
      useWorkspaceStore.setState({
        panes: state.panes.map((p) => ({
          ...p,
          tabs: p.tabs.map((t) => (t.path === doc.path ? { ...t, title: doc.title } : t)),
        })),
      });
    }
    onFocusNote?.(doc);
  }, [doc, compact, setActiveNoteDoc, onFocusNote, activePane, paneId]);
  const headingScroll = useRef<number>();
  const positionKey = tabKey + mode;
  const countingText = React.useDeferredValue(mode === "source" ? rawDraft : bodyDraft);
  const count = React.useMemo(() => countText(countingText), [countingText]);
  const saveLabel = {
    loading: "加载中",
    saving: "保存中…",
    saved: "已保存",
    error: "保存失败",
    conflict: "需要核对",
  }[saveState];
  useEffect(() => {
    if (doc?.path === notePath && !compact && paneId === activePane) remember(root, notePath);
  }, [root, doc?.path, notePath, paneId, activePane, compact]);
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shortcut(e);
      if (!action || (document.querySelector(".vellum-modal-backdrop:not([data-exiting])") && !compact))
        return;
      const inEditor = wrapper.current?.contains(e.target as Node);
      if (!inEditor && !(e.target === document.body && !compact && paneId === activePane)) return;
      if (action === "mode") {
        e.preventDefault();
        void setMode(mode === "rich" ? "source" : "rich");
      }
      if (action === "save") {
        e.preventDefault();
        void session.saveNow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, session, compact, paneId, activePane]);

  const fileInput = useRef<HTMLInputElement>(null);
  const [attachment, previewAttachment] = useState<string>();
  const [uploading, setUploading] = useState(false);
  const attachFiles = async (files: File[]) => {
    if (!editor || uploading || !files.length || mode !== "rich") return;
    if (editor.isActive("codeBlock")) {
      notify("请在代码块外插入附件", "info");
      return;
    }
    setUploading(true);
    const original = editor.state.doc;
    const { from, to } = editor.state.selection;
    const entries: import("@tiptap/core").JSONContent[] = [];
    try {
      for (const file of files) {
        if (file.size > 32 * 1024 * 1024) {
          notify(file.name + " 超过 32 MiB，已跳过", "error");
          continue;
        }
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        if (editor.isDestroyed || useWorkspaceStore.getState().vaultInfo?.root_path !== root) return;
        const { path } = await vellumApi.saveAsset(file.name || "pasted.png", data);
        const href =
          "../".repeat(notePath.split(/[\\/]/).length - 1) +
          path
            .split("/")
            .map((part) => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29"))
            .join("/");
        const label = file.name.replace(/[\[\]|*~\x60=\r\n]/g, "_") || "附件";
        if (entries.length) entries.push({ type: "text", text: " " });
        if (assetMime(path).startsWith("image/"))
          entries.push({ type: "image", attrs: { src: href, alt: label } });
        else entries.push({ type: "text", text: label, marks: [{ type: "link", attrs: { href } }] });
      }
      if (!entries.length || editor.isDestroyed) return;
      if (original !== editor.state.doc || !wrapper.current?.querySelector(".tiptap")) {
        notify("页面已变化，文件已保存在 assets 中，未插入正文。", "info");
        return;
      }
      entries.push({ type: "text", text: " " });
      if (!editor.chain().focus().insertContentAt({ from, to }, entries).run())
        notify("此位置无法插入附件，文件已保存到 assets。", "info");
    } catch (error) {
      notify("无法添加附件 · " + String(error), "error");
    } finally {
      setUploading(false);
    }
  };

  const openTemplatePicker = async () => {
    try {
      const list = await vellumApi.listTemplates();
      setTemplates(list);
      setTemplatesOpen((v) => !v);
    } catch (err) {
      notify(String(err), "error");
    }
  };

  const applyTemplate = (rawContent: string) => {
    if (!editor) return;
    const today = new Date().toISOString().slice(0, 10);
    const cleaned = rawContent
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
      .replace(/\{\{title\}\}/g, titleDraft || "未命名")
      .replace(/\{\{date\}\}/g, today);
    editor.chain().focus().insertContent(markdownToEditorHtml(cleaned)).run();
    setTemplatesOpen(false);
    notify("已插入模板内容", "success");
  };

  const handleEditorMouseOver = (e: React.MouseEvent) => {
    const anchor = (e.target as HTMLElement).closest("a[data-wikilink]") as HTMLElement | null;
    if (!anchor) return;
    const [rawTarget, fragment] = (anchor.getAttribute("data-wikilink") || "").split("#");
    if (!rawTarget) return;
    const rect = anchor.getBoundingClientRect();
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(async () => {
      try {
        const resolved = await vellumApi.resolveLink(rawTarget);
        if (!resolved) return;
        const targetDoc = await vellumApi.readNote(resolved);
        const location = fragment && findDestination(targetDoc, { fragment });
        const excerpt = targetDoc.body
          .split("\n")
          .slice(location ? location.line - 1 : 0)
          .join("\n")
          .replace(/^#+\s*/gm, "")
          .split("\n")
          .filter((l) => l.trim())
          .slice(0, 4)
          .join("\n")
          .slice(0, 220);
        const cardW = Math.min(320, Math.max(180, window.innerWidth - 16));
        const cardH = 220;
        const clampedX = Math.max(8, Math.min(rect.left, window.innerWidth - cardW - 8));
        const canPlaceBelow = rect.bottom + 8 + cardH <= window.innerHeight - 8;
        const placeAbove = !canPlaceBelow && rect.top - 8 >= 120;
        const maxH = placeAbove ? Math.max(96, Math.floor(rect.top - 16)) : undefined;
        const effH = maxH ? Math.min(cardH, maxH) : cardH;
        const clampedY = canPlaceBelow
          ? Math.max(8, rect.bottom + 8)
          : placeAbove
            ? Math.max(8, rect.top - effH - 8)
            : Math.max(8, window.innerHeight - cardH - 8);
        setHoverPreview({
          x: clampedX,
          y: clampedY,
          maxH,
          title: targetDoc.title,
          path: targetDoc.path,
          excerpt,
          tags: targetDoc.tags,
        });
      } catch {
        // ignore missing preview
      }
    }, 260);
  };

  const handleEditorMouseOut = (e: React.MouseEvent) => {
    const anchor = (e.target as HTMLElement).closest("a[data-wikilink]");
    if (anchor) {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      setHoverPreview(null);
    }
  };

  // TipTap Rich Block Editor
  const extensions = React.useMemo(
    () => [
      richFind,
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
      }),
      Placeholder.configure({
        placeholder: "开始写作，按 / 插入内容，选中文字可链接到页面",
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      ...blockExtensions,
      WikiLink.configure({
        protocols: ["vellum-wikilink"],
        isAllowedUri: (url, ctx) => /^(?:\.\.\/)*assets\//.test(url) || ctx.defaultValidate(url),
        openOnClick: false,
        autolink: true,
      }),
      VaultImage,
      Highlight,
      Typography,
      Underline,
    ],
    [],
  );
  const editor = useEditor({
    extensions,
    content: "",
    onBlur: closePicker,
    onSelectionUpdate: ({ transaction }) => {
      const { from, to } = transaction.selection;
      if (!isHydratingRef.current) position.record("rich", { from, to });
      setSelected(from === to ? 0 : countText(transaction.doc.textBetween(from, to, " ")));
      if (!transaction.docChanged) closePicker();
    },
    onUpdate: ({ editor: ed }) => {
      if (isHydratingRef.current) return;
      const html = ed.getHTML();
      const md = editorHtmlToMarkdown(html);
      lastBody.current = md;
      session.edit({ body: md, source: undefined });

      if (wrapper.current?.querySelector(".page-find")?.contains(document.activeElement)) {
        closePicker();
        return;
      }
      // Detect `/` slash trigger or `[[` wikilink trigger near cursor
      const { from } = ed.state.selection;
      const before = ed.state.doc.textBetween(Math.max(0, from - 32), from, "\n");
      setChoice(0);
      if (!ed.state.selection.empty || ed.isActive("codeBlock") || ed.isActive("code")) {
        closePicker();
        return;
      }
      const wikiMatch = before.match(/\[\[([^\[\]\n]{0,24})$/);
      if (wikiMatch) {
        setWikiOpen(true);
        if (!wikiOpen || wikiQuery !== wikiMatch[1]) setWikiHits([]);
        setWikiQuery(wikiMatch[1]);
        setSlashOpen(false);
        return;
      } else {
        setWikiOpen(false);
      }

      const slashMatch = before.match(/(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fa5_-]{0,16})$/);
      if (slashMatch) {
        setSlashOpen(true);
        setSlashFilter(slashMatch[1].toLowerCase());
      } else {
        setSlashOpen(false);
      }
    },
  });

  // Sync loaded markdown -> TipTap whenever note changes or switching back from Source Mode
  const [find, requestFind] = useState<FindRequest>();
  const showFind = (replace: boolean) => {
    const view = mode === "source" ? cmViewRef.current : editor;
    if (!view) return;
    closePicker();
    requestFind({ view, replace });
  };
  const hideFind = () => {
    requestFind(undefined);
    if (mode === "source") cmViewRef.current?.focus();
    else editor?.view.focus();
  };
  useEffect(() => requestFind(undefined), [positionKey]);
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      const action = shortcut(event);
      if (action !== "find" && action !== "replace") return;
      if (document.querySelector(".vellum-modal-backdrop:not([data-exiting])") && !compact) return;
      if (!wrapper.current?.contains(event.target as Node) &&
          !(event.target === document.body && !compact && paneId === activePane)) return;
      event.preventDefault();
      event.stopPropagation();
      showFind(action === "replace");
    };
    window.addEventListener("keydown", open, true);
    return () => window.removeEventListener("keydown", open, true);
  }, [mode, compact, paneId, activePane, positionKey, editor]);

  useEffect(() => {
    if (!editor || !doc || mode !== "rich" || lastBody.current === bodyDraft) return;
    isHydratingRef.current = true;
    try {
      editor
        .chain()
        .setContent(markdownToEditorHtml(bodyDraft), false)
        .setMeta("addToHistory", false)
        .run();
      lastBody.current = bodyDraft;
    } finally {
      isHydratingRef.current = false;
    }
  }, [editor, doc?.path, mode, bodyDraft]);

  useEffect(() => {
    const cm = cmViewRef.current;
    if (mode === "source" && cm && cm.state.doc.toString() !== rawDraft) {
      isHydratingRef.current = true;
      try {
        cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: rawDraft } });
      } finally {
        isHydratingRef.current = false;
      }
    }
  }, [mode, rawDraft]);

  // CodeMirror 6 Raw Markdown Source Mode
  useEffect(() => {
    if (mode !== "source" || !cmContainerRef.current) return;
    if (cmViewRef.current) {
      cmViewRef.current.destroy();
      cmViewRef.current = null;
    }

    const cmTheme = EditorView.theme({
      "&": {
        height: "100%",
        fontSize: "var(--reading-size)",
        fontFamily: "var(--font-mono)",
        backgroundColor: "var(--bg-app)",
        color: "var(--text-primary)",
      },
      ".cm-content": {
        padding: "var(--head-space, 28px) 0 var(--end-space)",
        lineHeight: "var(--leading)",
      },
      ".cm-scroller": {
        fontFamily: "var(--font-mono)",
        lineHeight: "var(--leading)",
        overflow: "auto",
        paddingInline: "max(0px, calc((100% - var(--measure)) / 2 - 44px))",
      },
      ".cm-line": { padding: "0 12px" },
      ".cm-gutters": {
        backgroundColor: "var(--bg-sidebar)",
        color: "var(--text-faint)",
        borderRight: "1px solid var(--border-subtle)",
      },
      ".cm-activeLine": {
        backgroundColor: "var(--bg-subtle)",
      },
    });

    const state = EditorState.create({
      doc: rawDraft,
      extensions: [
        sourceFind,
        lineNumbers(),
        highlightActiveLine(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        cmMarkdown(),
        sourceStyle,
        cmTheme,
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            const r = update.state.selection.main;
            if (!isHydratingRef.current) position.record("source", { from: r.from, to: r.to });
            setSelected(r.empty ? 0 : countText(update.state.sliceDoc(r.from, r.to)));
          }
          if (update.docChanged) {
            update.view.dom.dispatchEvent(new Event("vellum:source-change"));
            const nextRaw = update.state.doc.toString();
            if (!isHydratingRef.current) session.raw(nextRaw);
          }
        }),
      ],
    });

    cmViewRef.current = new EditorView({
      state,
      parent: cmContainerRef.current,
    });

    return () => {
      cmViewRef.current?.destroy();
      cmViewRef.current = null;
    };
  }, [mode, doc?.path]);
  useEffect(() => {
    setSelected(0);
    if (!doc?.path || (mode === "rich" && !editor)) return;
    const el =
      mode === "source"
        ? cmViewRef.current?.scrollDOM
        : wrapper.current?.querySelector<HTMLElement>(".vellum-editor-wrap");
    if (!el) return;
    const state = useWorkspaceStore.getState();
    const jumping = [state.jump, state.linkJump].some(
      (j) => j?.path === notePath && j.pane === paneId && j.root === root,
    );
    const point = position.page[mode];
    if (!jumping && point?.from !== undefined && point.to !== undefined) {
      const { from, to } = point;
      if (mode === "source" && cmViewRef.current) {
        const view = cmViewRef.current;
        const size = view.state.doc.length;
        view.dispatch({ selection: { anchor: Math.min(from, size), head: Math.min(to, size) } });
      } else if (mode === "rich" && editor) {
        editor.commands.setTextSelection({ from, to });
        setSelected(from === to ? 0 : countText(editor.state.doc.textBetween(
          editor.state.selection.from, editor.state.selection.to, " ")));
      }
    }
    const y = point?.top;
    if (y && !jumping) {
      if (mode === "source" && cmViewRef.current) {
        const cm = cmViewRef.current;
        cm.requestMeasure({
          read: () => y,
          write: (top) => {
            if (el.isConnected) el.scrollTop = top;
          },
        });
      } else el.scrollTop = y;
    }
    const store = () => position.record(mode, { top: el.scrollTop });
    el.addEventListener("scroll", store, { passive: true });
    return () => el.removeEventListener("scroll", store);
  }, [positionKey, doc?.path, editor, mode]);

  useEffect(() => {
    if (compact || !doc || activePane !== paneId) return;
    const go = (event: Event) => {
      const { path, index } = (event as CustomEvent<{ path: string; index: number }>).detail;
      if (path !== doc.path) return;
      const heading = doc.headings[index];
      if (!heading) return;
      if (mode === "rich" && editor) {
        const target = editor.view.dom.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")[index];
        if (!target) return;
        editor.commands.setTextSelection(editor.view.posAtDOM(target, 0));
        editor.view.focus();
        target.scrollIntoView({ block: "start" });
        headingScroll.current = target.closest(".vellum-editor-wrap")?.scrollTop;
        window.dispatchEvent(new CustomEvent("vellum:section", { detail: { path: doc.path, index } }));
      } else if (cmViewRef.current) {
        const cm = cmViewRef.current,
          raw = cm.state.doc.toString(),
          body = doc.body.replace(/\r\n/g, "\n");
        if (!raw.endsWith(body)) return;
        const lineNumber = cm.state.doc.lineAt(raw.length - body.length).number + heading.line - 1;
        if (lineNumber > cm.state.doc.lines) return;
        const line = cm.state.doc.line(lineNumber);
        cm.dispatch({
          selection: { anchor: line.from, head: line.to },
          effects: EditorView.scrollIntoView(line.from, { y: "center" }),
        });
        cm.focus();
      }
    };
    window.addEventListener("vellum:heading", go);
    return () => window.removeEventListener("vellum:heading", go);
  }, [activePane, paneId, compact, doc, editor, mode]);

  useEffect(() => {
    if (
      !outlineVisible ||
      compact ||
      writing ||
      activePane !== paneId ||
      !doc ||
      !editor ||
      mode !== "rich"
    )
      return;
    const dom = editor.view.dom;
    const scroller = dom.closest(".vellum-editor-wrap");
    if (!scroller || !doc.headings.length) return;
    const publish = (index: number) => {
      window.dispatchEvent(new CustomEvent("vellum:section", { detail: { path: doc.path, index } }));
    };
    // Cache the DOM list between edits. Read only log(n) heading positions per scroll frame.
    const headings = Array.from(dom.querySelectorAll("h1,h2,h3,h4,h5,h6"));
    if (headings.length !== doc.headings.length) return;
    let frame = 0,
      previous = -1;
    const track = (cursor = false) => {
      const anchor = cursor ? editor.view.domAtPos(editor.state.selection.head).node : null;
      const line = cursor
        ? 0
        : scroller.getBoundingClientRect().top + Math.min(100, scroller.clientHeight * 0.25);
      let lo = 0,
        hi = headings.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const past = anchor
          ? headings[mid].contains(anchor) ||
            !!(headings[mid].compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)
          : headings[mid].getBoundingClientRect().top <= line;
        if (past) lo = mid + 1;
        else hi = mid;
      }
      const end =
        !cursor &&
        scroller.scrollTop > 0 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      const index = end ? headings.length - 1 : Math.max(0, lo - 1);
      if (index !== previous) {
        previous = index;
        publish(index);
      }
    };
    const scroll = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          // Short notes can hit the end buffer before the chosen heading reaches the top.
          const jumped = headingScroll.current === scroller.scrollTop;
          headingScroll.current = undefined;
          track(jumped);
        });
    };
    const select = () => track(true);
    frame = requestAnimationFrame(() => {
      frame = 0;
      track(editor.isFocused);
    });
    scroller.addEventListener("scroll", scroll, { passive: true });
    editor.on("selectionUpdate", select);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", scroll);
      editor.off("selectionUpdate", select);
      publish(-1);
    };
  }, [outlineVisible, compact, writing, activePane, paneId, doc, editor, mode, readingSize, airy]);

  const focusPath = useWorkspaceStore((s) => s.newPageFocus);
  useEffect(() => {
    if (!doc || !editor || compact || focusPath !== notePath || activePane !== paneId || mode !== "rich")
      return;
    if (useWorkspaceStore.getState().newPageFocus !== notePath) return;
    useWorkspaceStore.setState({ newPageFocus: undefined });
    const first = editor.state.doc.firstChild;
    if (first?.type.name !== "heading") {
      editor.commands.focus("start");
      return;
    }
    // Give new templates a typing position without saving or recording a blank edit.
    const pos = first.nodeSize;
    if (editor.state.doc.maybeChild(1)?.type.name !== "paragraph") {
      editor.view.dispatch(
        editor.state.tr
          .insert(pos, editor.schema.nodes.paragraph.create())
          .setMeta("preventUpdate", true)
          .setMeta("addToHistory", false),
      );
    }
    editor.commands.focus(pos + 1);
  }, [doc, editor, compact, focusPath, activePane, paneId, notePath, mode]);

  const jump = useWorkspaceStore((s) => s.jump);
  useEffect(() => {
    if (compact || !doc || !jump || jump.pane !== paneId || jump.path !== notePath || jump.root !== root)
      return;
    const state = useWorkspaceStore.getState();
    const pane = state.panes.find((p) => p.id === jump.pane);
    if (!pane || pane.tabs.find((t) => t.id === pane.activeTabId)?.path !== notePath) return;
    if (mode !== "source") {
      chooseMode("source");
      return;
    }
    const cm = cmViewRef.current;
    if (!cm) return;
    useWorkspaceStore.setState({ jump: undefined });
    const raw = cm.state.doc.toString();
    const start = raw.endsWith(bodyDraft)
      ? raw.length - bodyDraft.length
      : (raw.match(/^---\n[\s\S]*?\n---\n+/)?.[0].length ?? 0);
    const number = cm.state.doc.lineAt(start).number + jump.line - 1;
    const target = number <= cm.state.doc.lines ? cm.state.doc.line(number) : null;
    if (target?.text !== jump.text) {
      notify("原文已有变化，请刷新知识库后重新定位", "info");
      return;
    }
    cm.dispatch({
      selection: { anchor: target.from, head: target.to },
      effects: EditorView.scrollIntoView(target.from, { y: "center" }),
    });
    cm.focus();
  }, [jump, doc, compact, notePath, root, mode, bodyDraft, notify]);

  const [picker, setPicker] = useState<{
    from: number;
    to: number;
    label: string;
    document: unknown;
    missing?: string;
    fragment?: string;
    manual?: string;
  }>();
  const startLink = (missing?: string, fragment?: string, manual?: string) => {
    if (!editor) return;
    const {
      doc: document,
      selection: { from, to },
    } = editor.state;
    const label = missing || document.textBetween(from, to, "\n", "\n");
    if (
      !manual &&
      !missing &&
      (editor.isActive("codeBlock") ||
        editor.isActive("code") ||
        editor.isActive("link") ||
        (from !== to &&
          (!safeWiki(label) ||
            label.length > 160 ||
            label.trim() !== label ||
            document.rangeHasMark(from, to, editor.schema.marks.link))))
    ) {
      notify("请把光标放在正文中，或选中一段简短的纯文本", "info");
      return;
    }
    closePicker();
    setPicker({ from, to, label, document, missing, fragment, manual });
  };
  const pickPage = async ({ path, title }: PageChoice) => {
    if (!picker || !editor) return;
    if (picker.missing) {
      const page = path ? { path, title } : await vellumApi.createNote(null, title);
      if (!path) await refreshVault();
      setPicker(undefined);
      openLinkedPage(page.path, page.title, { fragment: picker.fragment });
      return;
    }
    if (picker.document !== editor.state.doc) throw Error("页面已更改，请重新选中文字");
    const target = path ? pageTarget(path) : title;
    const { from, to } = picker;
    if (from === to) {
      insertLink(editor, target, safeWiki(title) ? title : target, from, to);
    } else {
      editor.chain().focus().setTextSelection({ from, to }).setMark("link", linkAttrs(target)).run();
    }
    setPicker(undefined);
  };
  const copyLink = async (from: number, to: number) => {
    if (!editor) return;
    try {
      const manual = await copyBlockLink(editor, notePath, from, to, () => session.flush());
      if (manual) startLink(undefined, undefined, manual);
      else notify("段落链接已复制，可粘贴到另一篇笔记", "success");
    } catch (e) {
      notify(String(e), "error");
    }
  };

  const linkJump = useWorkspaceStore((s) => s.linkJump);
  useEffect(() => {
    if (
      compact ||
      !doc ||
      !linkJump ||
      linkJump.root !== root ||
      linkJump.pane !== paneId ||
      linkJump.path !== notePath ||
      activePane !== paneId
    )
      return;
    if (mode === "rich" && !editor) return;
    useWorkspaceStore.setState({ linkJump: undefined });
    const dest = findDestination(doc, linkJump);
    const failed = () => notify("原文已变化或定位标记不唯一，已打开页面", "info");
    if (!dest || bodyDraft !== doc.body) return failed();
    if (mode === "source") {
      const line = doc.body.split(/\r?\n/)[dest.line - 1];
      if (line !== undefined)
        useWorkspaceStore.setState({
          jump: { root, pane: linkJump.pane, path: notePath, line: dest.line, text: line },
        });
      return;
    }
    if (!editor) return;
    let el: HTMLElement | null = null;
    if (dest.id) {
      const matches: HTMLElement[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock && blockId(node.textContent) === dest.id) {
          const element = editor.view.nodeDOM(pos);
          if (element instanceof HTMLElement) matches.push(element);
        }
      });
      if (matches.length === 1) el = matches[0];
    } else if (dest.selector && dest.index !== undefined) {
      el = editor.view.dom.querySelectorAll<HTMLElement>(dest.selector)[dest.index] || null;
      if (dest.selector.startsWith("a") && el) {
        const link = doc.links[dest.index];
        if (el.dataset.wikilink?.split("#")[0] !== link.target) return failed();
      }
    }
    if (!el) return failed();
    for (let parent = el.parentElement; parent; parent = parent.parentElement)
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    editor.commands.setTextSelection(editor.view.posAtDOM(el, 0));
    editor.view.focus();
    el.scrollIntoView({ block: "center" });
    // Animate without mutating ProseMirror's managed DOM.
    const highlight = {
      backgroundColor: "var(--accent-soft)",
      outline: "2px solid var(--accent)",
      outlineOffset: "3px",
    };
    el.animate(
      [
        highlight,
        { ...highlight, offset: 0.72 },
        { backgroundColor: "transparent", outline: "2px solid transparent" },
      ],
      2200,
    );
  }, [linkJump, compact, doc, root, paneId, notePath, activePane, editor, mode, bodyDraft, notify]);

  // Wikilink search lookup
  useEffect(() => {
    if (!wikiOpen) return;
    let alive = true;
    vellumApi
      .search(wikiQuery, 8)
      .then((res) => {
        if (alive)
          setWikiHits(
            res.filter((hit) => safeWiki(hit.path) && !hit.path.includes("#") && safeWiki(hit.title)),
          );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [wikiOpen, wikiQuery]);

  const handleWikilinkClick = async (e: React.MouseEvent) => {
    const anchor = (e.target as HTMLElement).closest("a");
    if (!anchor) return;
    const target = anchor.getAttribute("data-wikilink");
    const href = anchor.getAttribute("href") || "";
    const local = vaultAsset(href);
    if (local && !target) {
      e.preventDefault();
      previewAttachment(local);
      return;
    }
    if (!target && !href.startsWith("vellum-wikilink://")) return;

    e.preventDefault();
    const rawTarget = target || decodeURIComponent(href.replace("vellum-wikilink://", ""));
    const [name, ...rest] = rawTarget.split("#");
    const cleanTarget = name.trim();
    const fragment = rest.join("#").trim();

    if (cleanTarget.endsWith("_database.json") || cleanTarget.endsWith(".base.json")) {
      openItem("database", cleanTarget, cleanTarget.split("/")[0] || cleanTarget, "🗄️");
      return;
    }
    if (cleanTarget.endsWith(".canvas")) {
      openItem("canvas", cleanTarget, cleanTarget.replace(/\.canvas$/, ""), "🎨");
      return;
    }

    try {
      const resolved = cleanTarget ? await vellumApi.resolveLink(cleanTarget) : notePath;
      if (resolved) openLinkedPage(resolved, cleanTarget || titleDraft, { fragment });
      else startLink(cleanTarget, fragment);
    } catch (err) {
      notify(String(err), "error");
    }
  };

  const insertWikilinkChoice = (hit: SearchHit) => {
    if (!editor) return;
    const { from } = editor.state.selection;
    const before = editor.state.doc.textBetween(Math.max(0, from - 32), from, "\n");
    const m = before.match(/\[\[([^\[\]\n]{0,24})$/);
    if (!m) return;
    const deleteLen = m[0].length;
    editor
      .chain()
      .focus()
      .deleteRange({ from: from - deleteLen, to: from })
      .insertContent([
        {
          type: "text",
          text: hit.title,
          marks: [
            {
              type: "link",
              attrs: linkAttrs(pageTarget(hit.path)),
            },
          ],
        },
        { type: "text", text: " " },
      ])
      .run();
    setWikiOpen(false);
  };

  const updateAppearance = async (patch: Record<string, unknown>) => {
    if (!doc) return;
    if (mode === "source" && !(await session.flush())) return;
    session.property(patch);
  };

  const runSlashAction = (action: string, fromPicker = true) => {
    if (!editor) return;
    const { from } = editor.state.selection;
    const before = editor.state.doc.textBetween(Math.max(0, from - 24), from, "\n");
    const m = before.match(/\/([a-zA-Z0-9\u4e00-\u9fa5_-]{0,16})$/);
    if (fromPicker && !m) return;
    if (fromPicker && m) {
      editor
        .chain()
        .focus()
        .deleteRange({ from: from - m[0].length, to: from })
        .run();
    }
    setSlashOpen(false);

    switch (action) {
      case "h1":
        editor.chain().focus().toggleHeading({ level: 1 }).run();
        break;
      case "h2":
        editor.chain().focus().toggleHeading({ level: 2 }).run();
        break;
      case "h3":
        editor.chain().focus().toggleHeading({ level: 3 }).run();
        break;
      case "todo":
        editor.chain().focus().toggleTaskList().run();
        break;
      case "callout":
        editor
          .chain()
          .focus()
          .insertContent("<blockquote><p>[!tip] 提示</p><p>在这里输入高亮要点...</p></blockquote>")
          .run();
        break;
      case "child":
        void createChild(notePath);
        break;
      case "toggle":
        editor
          .chain()
          .focus()
          .insertContent("<details><summary>折叠标题</summary><p>折叠内容</p></details>")
          .run();
        break;
      case "attachment":
        fileInput.current?.click();
        break;
      case "columns":
        editor
          .chain()
          .focus()
          .insertContent(
            "<div data-columns><div data-column><p>左栏</p></div><div data-column><p>右栏</p></div></div>",
          )
          .run();
        break;
      case "table":
        editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
        break;
      case "code":
        editor.chain().focus().toggleCodeBlock().run();
        break;
      case "math":
        editor
          .chain()
          .focus()
          .insertContent('<pre><code class="language-math">E = mc^2</code></pre>')
          .run();
        break;
      case "mermaid":
        editor
          .chain()
          .focus()
          .insertContent(
            '<pre><code class="language-mermaid">flowchart LR\n  A["输入"] --> B["处理"] --> C["输出"]</code></pre>',
          )
          .run();
        break;
      case "db": {
        const collectDbs = (
          nodes: import("../../types/vellum").VaultTreeNode[],
        ): Array<{ value: string; label: string; detail: string }> =>
          nodes.flatMap((n) => [
            ...(n.kind === "database" || n.kind === "base"
              ? [
                  {
                    value: n.path,
                    label: n.name,
                    detail: `${n.kind === "base" ? "Bases 动态视图" : "多维数据库"} · ${n.path}`,
                  },
                ]
              : []),
            ...collectDbs(n.children),
          ]);
        const dbList = collectDbs(useWorkspaceStore.getState().tree);
        if (dbList.length === 0) {
          void confirmDialog({
            title: "当前知识库暂无数据库",
            message: "还没有可嵌入的多维数据库或 Bases 视图。是否现在新建一个多维数据库？",
            confirmText: "新建数据库",
          }).then((go) => {
            if (go) startCreate({ kind: "database" });
          });
          break;
        }
        void pickDialog({
          title: "嵌入多维数据库视图",
          label: "选择数据库",
          searchPlaceholder: "搜索数据库名称或路径...",
          options: dbList,
          secondary: {
            label: "展示视图类型",
            defaultValue: "table",
            options: [
              { value: "table", label: "表格 (table)" },
              { value: "board", label: "看板 (board)" },
              { value: "gallery", label: "画廊 (gallery)" },
              { value: "calendar", label: "日历 (calendar)" },
              { value: "list", label: "列表 (list)" },
            ],
          },
          confirmText: "插入嵌入视图",
        }).then((picked) => {
          if (!picked) return;
          const view = picked.secondary || "table";
          editor.commands.focus();
          for (let d = 0; d < 16; d++) {
            if (editor.isActive("taskItem")) {
              if (!editor.commands.liftListItem("taskItem")) break;
            } else if (editor.isActive("listItem")) {
              if (!editor.commands.liftListItem("listItem")) break;
            } else {
              break;
            }
          }
          const { $from } = editor.state.selection;
          for (let depth = 1; depth <= $from.depth; depth++) {
            const nodeName = $from.node(depth).type.name;
            if (nodeName === "bulletList" || nodeName === "orderedList" || nodeName === "taskList") {
              editor.commands.setTextSelection($from.after(depth));
              break;
            }
          }
          editor
            .chain()
            .focus()
            .insertContent({
              type: "codeBlock",
              attrs: { language: "database-embed" },
              content: [{ type: "text", text: `path: ${picked.value}\nview: ${view}` }],
            })
            .run();
        });
        break;
      }
      case "hr":
        editor.chain().focus().setHorizontalRule().run();
        break;
      case "template":
        void openTemplatePicker();
        break;
      case "ai":
        if (corePlugins.ai_copilot) setAiBarOpen(true);
        break;
    }
  };

  const runInlineAi = async (action: string) => {
    if (!editor || !corePlugins.ai_copilot || aiBusy) return;
    const epoch = aiEpoch.current;
    setAiBusy(true);
    try {
      const { from, to } = editor.state.selection;
      const selected =
        from !== to ? editor.state.doc.textBetween(from, to, "\n") : bodyDraft.slice(-800);
      const res = await vellumApi.aiInline({
        action,
        selected_text: selected || titleDraft,
        note_context: bodyDraft.slice(0, 1200),
        custom_prompt: aiPrompt || null,
      });
      if (editor.isDestroyed || epoch !== aiEpoch.current || !useWorkspaceStore.getState().corePlugins.ai_copilot) return;
      editor.chain().focus().insertContent(markdownToEditorHtml(res.content)).run();
      setAiBarOpen(false);
      setAiPrompt("");
      notify(`AI (${res.model}) 已生成并插入 (${res.latency_ms}ms)`, "success");
    } catch (e) {
      if (epoch !== aiEpoch.current) return;
      notify(`AI 调用失败: ${e}（请检查设置中的自定义 API 配置）`, "error");
    } finally {
      if (epoch === aiEpoch.current) setAiBusy(false);
    }
  };

  const slashItems = !slashOpen
    ? []
    : [
        { id: "h1", label: "一级标题 (H1)", kw: "h1 heading 标题", icon: <Heading1 size={14} /> },
        { id: "h2", label: "二级标题 (H2)", kw: "h2 heading 标题", icon: <Heading2 size={14} /> },
        { id: "h3", label: "三级标题 (H3)", kw: "h3 heading 标题", icon: <Heading3 size={14} /> },
        {
          id: "todo",
          label: "待办任务清单 (To-do)",
          kw: "todo task checklist 待办",
          icon: <CheckSquare size={14} />,
        },
        {
          id: "callout",
          label: "Callout 提示框",
          kw: "callout note tip 提示",
          icon: <Quote size={14} />,
        },
        { id: "child", label: "新建子页面", kw: "page child 子页", icon: <FileCode2 size={14} /> },
        {
          id: "attachment",
          label: "图片、音视频或文件",
          kw: "image asset file attachment 图片 附件 音频 视频",
          icon: <Paperclip size={14} />,
        },
        { id: "columns", label: "左右分栏", kw: "columns 布局 分栏", icon: <Columns size={14} /> },
        { id: "toggle", label: "Toggle 折叠块", kw: "toggle details 折叠", icon: <Columns size={14} /> },
        { id: "table", label: "富文本表格 (Table)", kw: "table 表格", icon: <TableIcon size={14} /> },
        { id: "code", label: "代码块 (Code Block)", kw: "code 代码", icon: <Code2 size={14} /> },
        { id: "math", label: "KaTeX 数学公式", kw: "math latex formula 公式", icon: <Code size={14} /> },
        {
          id: "mermaid",
          label: "Mermaid 流程图",
          kw: "mermaid diagram 图表",
          icon: <Wand2 size={14} />,
        },
        {
          id: "db",
          label: "嵌入多维数据库视图",
          kw: "database db 嵌入 数据库",
          icon: <TableIcon size={14} />,
        },
        {
          id: "template",
          label: "插入模板 (/template)",
          kw: "template 模板 会议",
          icon: <FileCode2 size={14} />,
        },
        ...(corePlugins.ai_copilot
          ? [
              {
                id: "ai",
                label: "AI 写作指令 (/ai)",
                kw: "ai copilot 续写 总结",
                icon: <Sparkles size={14} />,
              },
            ]
          : []),
      ].filter(
        (item) =>
          !slashFilter ||
          item.label.toLowerCase().includes(slashFilter) ||
          item.kw.toLowerCase().includes(slashFilter),
      );

  if (!doc) {
    return (
      <div style={{ padding: 40, color: "var(--text-muted)", fontSize: 13 }}>
        {message || "正在加载页面..."}{" "}
        {message && <button onClick={() => void session.read()}>重试</button>}
      </div>
    );
  }

  const options = wikiOpen
    ? wikiHits.map((hit) => ({
        id: hit.path,
        label: hit.title,
        icon: <FileText size={14} />,
        detail: hit.path,
      }))
    : slashItems;
  const picking = mode === "rich" && (wikiOpen || (slashOpen && options.length > 0));
  const pick = (i: number) => {
    if (wikiOpen && wikiHits[i]) insertWikilinkChoice(wikiHits[i]);
    else if (slashOpen && slashItems[i]) runSlashAction(slashItems[i].id);
  };
  const isBookmarked = bookmarks.includes(doc.path);
  const fontClass =
    doc.appearance.font === "serif" ? "font-serif" : doc.appearance.font === "mono" ? "font-mono" : "";

  return (
    <div
      ref={wrapper}
      className="writing-surface"
      data-wide={doc.appearance.full_width}
      data-airy={airy}
      onKeyDownCapture={(e) => {
        if (find && e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 &&
            !picking && !picker && !attachment && !document.querySelector("dialog[open]") &&
            !wrapper.current?.querySelector(".writing-menu, [role=menu]")) {
          e.preventDefault();
          e.stopPropagation();
          hideFind();
          return;
        }
        if (
          shortcut(e.nativeEvent) === "link" &&
          mode === "rich" &&
          editor &&
          !editor.state.selection.empty &&
          (e.target as HTMLElement).closest(".tiptap")
        ) {
          e.preventDefault();
          e.stopPropagation();
          startLink();
          return;
        }
        if (picker) return;
        if (
          e.nativeEvent.isComposing ||
          e.keyCode === 229 ||
          e.ctrlKey ||
          e.altKey ||
          e.metaKey ||
          e.shiftKey
        )
          return;
        if (
          e.key === "Escape" &&
          !attachment &&
          writing &&
          !picking &&
          !wrapper.current?.querySelector(".writing-menu, [role=menu]")
        ) {
          e.preventDefault();
          e.stopPropagation();
          toggleWriting?.();
          return;
        }
        if (!picking || !editor?.view.dom.contains(e.target as Node)) return;
        if (e.key === "Escape") closePicker();
        else if (!options.length) return;
        else if (e.key === "ArrowDown" || e.key === "ArrowUp")
          setChoice((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
        else if (e.key === "Enter") pick(choice);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onFocusCapture={() => {
        if (!compact) setActiveNoteDoc(doc);
      }}
      style={
        {
          display: "flex",
          flexDirection: "column",
          height: "100%",
          overflow: "hidden",
          "--reading-size": readingSize + "px",
        } as React.CSSProperties
      }
    >
      <input
        type="file"
        hidden
        multiple
        ref={fileInput}
        aria-label="选择附件"
        onChange={(e) => {
          void attachFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {attachment && (
        <AttachmentPreview
          key={attachment}
          path={attachment}
          close={() => previewAttachment(undefined)}
        />
      )}
      {picker && (
        <LinkDialog
          missing={picker.missing}
          manual={picker.manual}
          label={picker.label}
          choose={pickPage}
          cancel={() => {
            setPicker(undefined);
            editor?.commands.focus();
          }}
        />
      )}
      <WritingToolbar
        find={() => showFind(false)}
        link={() => startLink()}
        attach={() => fileInput.current?.click()}
        uploading={uploading}
        editor={editor}
        mode={mode}
        setMode={setMode}
        compact={compact}
        doc={doc}
        title={titleDraft}
        before={() => session.flush()}
        bookmarked={isBookmarked}
        bookmark={() => toggleBookmark(doc.path)}
        appearance={updateAppearance}
        writing={writing}
        toggleWriting={toggleWriting}
        child={() => void createChild(notePath)}
        template={() => void openTemplatePicker()}
        columns={() => runSlashAction("columns", false)}
        ai={corePlugins.ai_copilot ? () => setAiBarOpen((v) => !v) : undefined}
        convert={corePlugins.converter ? () => openConverter("export") : undefined}
      />
      {find && find.view === (mode === "source" ? cmViewRef.current : editor) && (
        <PageFind request={find} close={hideFind} blocked={comparing || saveState === "conflict"} />
      )}
      {picking && editor && (
        <CompletionList
          editor={editor}
          items={options}
          selected={choice}
          pick={pick}
          close={closePicker}
        />
      )}

      {/* Inline AI Floating Bar */}
      {corePlugins.ai_copilot && aiBarOpen && (
        <div
          style={{
            padding: "10px 16px",
            background: "var(--bg-sidebar)",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
          }}
        >
          <Sparkles size={14} style={{ color: "var(--accent)" }} />
          <input
            className="vellum-input"
            style={{ flex: 1, minWidth: 200 }}
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder="输入自定义 AI 写作指令，或点击右侧快捷操作..."
            onKeyDown={(e) => {
              if (e.key === "Enter" && aiPrompt.trim()) void runInlineAi("custom");
            }}
          />
          {[
            ["continue", "续写"],
            ["improve", "润色"],
            ["summarize", "总结要点"],
            ["extract_tasks", "提取待办"],
            ["translate_en", "译英文"],
          ].map(([act, label]) => (
            <button
              key={act}
              disabled={aiBusy}
              className="vellum-pill-btn"
              style={{ padding: "4px 8px", fontSize: 11.5 }}
              onClick={() => void runInlineAi(act)}
            >
              {label}
            </button>
          ))}
          {aiPrompt.trim() && (
            <button
              disabled={aiBusy}
              className="vellum-pill-btn primary"
              style={{ padding: "4px 10px", fontSize: 11.5 }}
              onClick={() => void runInlineAi("custom")}
            >
              {aiBusy ? "生成中..." : "执行"}
            </button>
          )}
        </div>
      )}

      {/* Template Picker Strip */}
      {templatesOpen && (
        <div
          style={{
            padding: "8px 14px",
            background: "var(--bg-sidebar)",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
            选择模板一键插入（自动替换日期与标题）：
          </span>
          {templates.length === 0 ? (
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Templates/ 目录下暂无模板</span>
          ) : (
            templates.map(([name, content]) => (
              <button
                key={name}
                className="vellum-pill-btn"
                style={{ fontSize: 12 }}
                onClick={() => applyTemplate(content)}
              >
                📝 {name}
              </button>
            ))
          )}
        </div>
      )}

      {(message || warning || unsafe) && (
        <div className="save-warning" role="alert">
          <span>{unsafe ? "布局标记或 YAML 异常，请在源码中修复" : message || warning}</span>
          {saveState === "error" && <button onClick={() => void session.saveNow()}>重试保存</button>}
          {saveState === "conflict" && (
            <button
              onClick={() => {
                merge(session.sourcePreview());
                compare(!comparing);
              }}
            >
              {comparing ? "稍后处理" : "对比版本"}
            </button>
          )}
          <button
            onClick={() => {
              const href = URL.createObjectURL(
                new Blob([session.sourcePreview()], { type: "text/markdown" }),
              );
              const a = document.createElement("a");
              a.href = href;
              a.download = titleDraft + "-草稿.md";
              a.click();
              setTimeout(() => URL.revokeObjectURL(href), 1000);
            }}
          >
            下载草稿
          </button>
          {saveState === "conflict" && comparing && (
            <section className="compare-draft">
              <label>
                磁盘版本
                <textarea readOnly value={disk?.raw ?? "原文件不存在，请先下载草稿"} />
              </label>
              <label>
                本地草稿 · 可手动合并
                <textarea value={merged} onChange={(e) => merge(e.target.value)} />
              </label>
              <button
                disabled={!disk}
                onClick={() => {
                  session.resolve(true);
                  compare(false);
                }}
              >
                保留磁盘版本
              </button>
              <button
                disabled={!disk}
                onClick={() => {
                  session.resolve(false, merged);
                  compare(false);
                }}
              >
                保存右侧内容
              </button>
            </section>
          )}
        </div>
      )}

      {mode === "source" ? (
        <div ref={cmContainerRef} style={{ flex: 1, overflow: "auto" }} />
      ) : (
        <div
          className="vellum-editor-wrap"
          onClick={handleWikilinkClick}
          onMouseOver={handleEditorMouseOver}
          onMouseOut={handleEditorMouseOut}
          onPasteCapture={(e) => {
            if (!(e.target as HTMLElement).closest(".tiptap")) return;
            if (!e.clipboardData.files.length) {
              const match = e.clipboardData
                .getData("text/plain")
                .trim()
                .match(/^\[\[([^\[\]|\r\n]+)(?:\|([^\[\]|\r\n]+))?\]\]$/);
              if (match && editor && !editor.isActive("codeBlock") && !editor.isActive("code")) {
                e.preventDefault();
                e.stopPropagation();
                const { from, to } = editor.state.selection;
                insertLink(editor, match[1], match[2] || match[1], from, to);
              }
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            void attachFiles(Array.from(e.clipboardData.files));
          }}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
          }}
          onDropCapture={(e) => {
            if (!e.dataTransfer.files.length || !editor) return;
            e.preventDefault();
            e.stopPropagation();
            const pos = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
            if (pos) editor.commands.setTextSelection(pos.pos);
            void attachFiles(Array.from(e.dataTransfer.files));
          }}
        >
          {/* Optional Notion Cover Banner */}
          {doc.appearance.cover && (
            <div
              style={{
                height: compact ? 84 : 138,
                background: doc.appearance.cover,
                position: "relative",
                flexShrink: 0,
              }}
            >
              <button
                className="vellum-pill-btn"
                style={{
                  position: "absolute",
                  right: 16,
                  bottom: 10,
                  background: "rgba(15,23,42,0.55)",
                  color: "#fff",
                  borderColor: "rgba(255,255,255,0.2)",
                  fontSize: 11,
                }}
                onClick={() => {
                  const idx = COVER_PRESETS.indexOf(doc.appearance.cover || "");
                  const next = COVER_PRESETS[(idx + 1) % COVER_PRESETS.length];
                  void updateAppearance({ cover: next });
                }}
              >
                换封面
              </button>
            </div>
          )}

          <div
            className={`vellum-editor-inner ${doc.appearance.full_width ? "full-width" : ""} ${fontClass}`}
            style={compact ? { padding: "18px 24px 80px" } : undefined}
          >
            {/* Page Controls & Icon + Editable Title */}
            <div className="page-masthead">
              <div className="page-meta">
                {!compact && !writing && <PageTrail path={notePath} />}
                <button
                  className="page-symbol"
                  aria-expanded={showIconPicker}
                  onClick={() => setShowIconPicker((v) => !v)}
                  title="更换页面图标"
                >
                  {doc.appearance.icon || <FileText size={17} />}
                </button>
                {!doc.appearance.cover && (
                  <button
                    className="vellum-pill-btn"
                    style={{ fontSize: 11, padding: "2px 8px" }}
                    onClick={() => void updateAppearance({ cover: COVER_PRESETS[0] })}
                  >
                    + 添加封面
                  </button>
                )}
                {doc.appearance.cover && (
                  <button
                    className="vellum-pill-btn"
                    style={{ fontSize: 11, padding: "2px 8px" }}
                    onClick={() => void updateAppearance({ cover: null })}
                  >
                    移除封面
                  </button>
                )}
              </div>

              {showIconPicker && (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 4,
                    padding: 8,
                    marginBottom: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-md)",
                    boxShadow: "var(--shadow-md)",
                  }}
                >
                  {ICON_PRESETS.map((ic) => (
                    <button
                      key={ic}
                      style={{
                        border: "none",
                        background: "transparent",
                        fontSize: 18,
                        padding: 4,
                        borderRadius: 4,
                      }}
                      onClick={() => {
                        setShowIconPicker(false);
                        void updateAppearance({ icon: ic });
                      }}
                    >
                      {ic}
                    </button>
                  ))}
                </div>
              )}

              <h1 className="page-heading" aria-label={titleDraft || "无标题页面"}>
                <textarea
                  aria-label="页面标题"
                  rows={1}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      editor?.commands.focus("start");
                    }
                  }}
                  value={titleDraft}
                  onChange={(e) => {
                    session.property({ title: e.target.value.replace(/[\r\n]+/g, " ") });
                  }}
                  placeholder="无标题页面"
                  style={{
                    width: "100%",
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    fontSize: compact ? 24 : "clamp(26px, 4cqi, 34px)",
                    fontWeight: 700,
                    letterSpacing: "-0.018em",
                    lineHeight: 1.38,
                  }}
                />
              </h1>
              {/* Compact Properties / Tags Strip */}
              {doc.tags.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                  {doc.tags.map((tg) => (
                    <span key={tg} className="vellum-badge badge-blue">
                      #{tg}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Main TipTap Rich Block Surface */}
            <div
              className="vellum-editor-prose"
              style={{ "--reading-size": readingSize + "px" } as React.CSSProperties}
            >
              <div className="block-host">
                {editor && <BlockControls editor={editor} copyLink={copyLink} />}
                <EditorContent editor={editor} />
                {editor && <ContextTools editor={editor} link={() => startLink()} />}
              </div>
            </div>

            {/* Live Rendered Embedded Databases, KaTeX Formulas, and Mermaid Diagrams */}
            {/\$\$|\x60{3}(?:mermaid|database-embed)/.test(bodyDraft) && (
              <React.Suspense fallback="正在载入预览…">
                <EmbeddedBlocksRenderer markdown={bodyDraft} dark={theme === "dark"} />
              </React.Suspense>
            )}
          </div>

          {/* Obsidian Hover Page Preview Card */}
          {hoverPreview && (
            <div
              className="vellum-hover-preview"
              style={{
                left: hoverPreview.x,
                top: hoverPreview.y,
                maxHeight: hoverPreview.maxH,
                overflowY: hoverPreview.maxH ? "auto" : undefined,
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 3 }}>
                {hoverPreview.title}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-faint)", marginBottom: 6 }}>
                {hoverPreview.path}
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: "var(--text-secondary)",
                  lineHeight: 1.55,
                  whiteSpace: "pre-wrap",
                }}
              >
                {hoverPreview.excerpt}
              </div>
            </div>
          )}
        </div>
      )}
      <footer className="writing-status" data-state={saveState}>
        <Location path={doc.path} status={saveLabel} />
        <span className="reading-count">
          {selected ? "已选 " + selected + " 字" : count + " 字"}{" "}
          <span className="reading-time"> · 约 {Math.max(1, Math.ceil(count / 350))} 分钟</span>
        </span>
        <span role="status">
          {saveState === "saved" && <Check size={14} />}
          {saveLabel}
        </span>
      </footer>
    </div>
  );
};
