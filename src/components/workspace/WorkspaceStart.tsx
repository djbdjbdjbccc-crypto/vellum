import { diskPath, recent } from "../../lib/locations";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  Folder,
  Database,
  Frame,
  ArrowRight,
  Search,
  Import,
  X,
  ChevronRight,
  CalendarDays,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { findTrail, makeNote, reveal, startCreate, type Creation } from "../../lib/pageActions";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { VaultTreeNode } from "../../types/vellum";

const kinds = {
  note: { label: "笔记", icon: FileText, example: "例如 产品构想" },
  folder: { label: "文件夹", icon: Folder, example: "例如 项目资料" },
  database: { label: "数据库", icon: Database, example: "例如 项目进度" },
  canvas: { label: "白板", icon: Frame, example: "例如 灵感草图" },
};
const starters = {
  空白笔记: "",
  会议纪要: "## 讨论要点\n\n## 决定\n\n## 下一步\n\n- [ ] 确认负责人和截止日期\n",
  项目计划: "## 目标\n\n## 里程碑\n\n- [ ] 明确范围\n- [ ] 确认交付时间\n\n## 相关资料\n",
};
function folders(nodes: VaultTreeNode[]): VaultTreeNode[] {
  return nodes.flatMap((n) => [
    ...(n.folder_path && ["folder", "folder_note", "database"].includes(n.kind) ? [n] : []),
    ...folders(n.children),
  ]);
}
function invalidName(name: string) {
  return (
    /[\\/:*?"<>|]|[\u0000-\u001f]|^\.|\.$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  );
}

export function WorkspaceStart({ daily }: { daily: () => void }) {
  const { tree, openItem, vaultInfo, corePlugins, openConverter, setCommandPaletteOpen } =
    useWorkspaceStore();
  const latest = useMemo(
    () =>
      recent(vaultInfo?.root_path || "")
        .flatMap((p) => findTrail(tree, p).slice(-1))
        .slice(0, 5),
    [tree, vaultInfo],
  );
  const empty = !vaultInfo?.note_count;
  return (
    <div className="workspace-start">
      <div>
        <svg
          className="start-paper"
          viewBox="0 0 152 104"
          aria-hidden="true"
          fill="none"
          strokeWidth="1.5"
          strokeLinejoin="round"
        >
          <path d="M14 90h124" stroke="var(--border-strong)" strokeLinecap="round" />
          <g transform="rotate(-12 70 76)">
            <rect
              x="43"
              y="17"
              width="55"
              height="68"
              rx="6"
              fill="var(--accent-soft)"
              stroke="var(--accent)"
            />
          </g>
          <path
            d="M57 15q0-6 6-6h37l16 16v59q0 6-6 6H63q-6 0-6-6z"
            fill="var(--bg-app)"
            stroke="var(--accent)"
          />
          <path d="M100 9v11q0 5 5 5h11" fill="var(--accent-soft)" stroke="var(--accent)" />
          <path d="M69 9v23l6-4 6 4V9" fill="var(--accent)" />
          <path d="M70 47h32M70 57h32M70 67h21" stroke="var(--text-muted)" strokeLinecap="round" />
        </svg>
        <h1>{empty ? "写下第一篇笔记" : "今天想记录什么？"}</h1>
        <p>
          {empty ? "从空白页或模板开始，笔记会自动保存到本机。" : "新建笔记，或搜索已有的页面继续写作。"}
        </p>
        <button className="start-primary" onClick={() => startCreate()}>
          <FileText />
          新建笔记
          <ArrowRight />
        </button>
        <nav>
          {!empty && (
            <button onClick={() => setCommandPaletteOpen(true)}>
              <Search />
              搜索笔记
            </button>
          )}
          {corePlugins.daily_notes && (
            <button onClick={daily}>
              <CalendarDays />
              今日日记
            </button>
          )}
          {corePlugins.converter && (
            <button onClick={() => openConverter("import")}>
              <Import />
              导入文档
            </button>
          )}
        </nav>
        {!empty && latest.length > 0 && (
          <section className="recent-notes">
            <h2>最近笔记</h2>
            {latest.map((n) => (
              <button key={n.path} onClick={() => openItem("note", n.path, n.name, n.icon)}>
                <span>{n.name}</span>
                <small>{n.path}</small>
              </button>
            ))}
          </section>
        )}
        <button className="start-help" onClick={() => startCreate({ kind: "guide" })}>
          了解如何使用 Vellum
        </button>
      </div>
    </div>
  );
}

export function CreateDialog({ request }: { request: Creation }) {
  const { tree, vaultInfo, openItem, refreshVault, notify } = useWorkspaceStore();
  const [type, changeType] = useState(request.kind || "note");
  const [folder, setFolder] = useState(request.folder || "");
  const [title, setTitle] = useState("");
  const [preset, choose] = useState<keyof typeof starters>("空白笔记");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const directories = useMemo(() => folders(tree), [tree]);
  const parent = request.parent;
  const parentPage = parent ? findTrail(tree, parent).at(-1) : undefined;
  const name = type === "note" ? title.trim().replace(/\.md$/i, "") : title.trim();
  const existingPaths = useMemo(() => {
    const paths = new Set<string>();
    const collect = (nodes: VaultTreeNode[]) => {
      for (const node of nodes) {
        paths.add(node.path.toLowerCase());
        collect(node.children);
      }
    };
    collect(tree);
    return paths;
  }, [tree]);
  const dir = parent ? parent.replace(/(?:\/index)?\.md$/, "") : folder;
  const base = (dir ? dir + "/" : "") + (name || "<名称>");
  let preview =
    base +
    (type === "note"
      ? ".md"
      : type === "canvas"
        ? ".canvas"
        : type === "database"
          ? "/_database.json"
          : "");
  if (type === "note" && name) {
    let number = 2;
    while (existingPaths.has(preview.toLowerCase())) preview = base + " " + number++ + ".md";
  }
  const close = () => useWorkspaceStore.setState({ creation: undefined });
  const current = () => useWorkspaceStore.getState().vaultInfo?.root_path === vaultInfo?.root_path;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    input.current?.focus();
    setError("");
  }, [type]);
  const save = async () => {
    if (type === "guide" || !name || busy) return;
    setError("");
    setBusy(true);
    try {
      if (invalidName(name)) throw Error("请换一个名称，避开系统保留名、路径符号和开头或末尾的点。");
      if (type !== "note" && (/\.md$/i.test(name) || name === "assets"))
        throw Error("该名称用于笔记或附件，请换一个名称");
      if (!current() || (folder && !directories.some((d) => d.folder_path === folder)))
        throw Error("保存位置已变化，请重新打开新建窗口");
      const rel = folder ? folder + "/" + name : name;
      const sameDirectory = directories.some((d) => d.folder_path?.toLowerCase() === rel.toLowerCase());
      if ((type === "folder" || type === "database") && sameDirectory)
        throw Error("此位置已有同名目录，请换一个名称");
      let path: string;
      if (type === "note") {
        const doc = await makeNote(parent, folder, name, starters[preset]);
        path = doc.path;
      } else if (type === "database") {
        path = (await vellumApi.createDatabase(rel, name, "🗄️")).path;
      } else if (type === "canvas") {
        path = (
          await vellumApi.writeCanvas(
            rel + ".canvas",
            {
              nodes: [
                {
                  id: crypto.randomUUID(),
                  type: "text",
                  x: -120,
                  y: -60,
                  width: 260,
                  height: 120,
                  color: "#6366f1",
                  text: "### " + name + "\n\n双击编辑，或从顶部添加笔记卡片。",
                },
              ],
              edges: [],
            },
            true,
          )
        ).path;
      } else {
        path = (await vellumApi.createFolder(rel)).path;
      }
      await refreshVault();
      if (!current()) return;
      close();
      notify("已创建 · " + path, "success");
      if (type === "folder") {
        reveal(path);
      } else {
        if (type === "note") useWorkspaceStore.setState({ newPageFocus: path });
        openItem(type, path, name, type === "canvas" ? "🎨" : type === "database" ? "🗄️" : undefined);
      }
    } catch (err) {
      setBusy(false);
      setError(String(err).replace(/^Error: /, ""));
      input.current?.focus();
    }
  };
  return (
    <dialog
      ref={dialog}
      className="workspace-create"
      aria-label={type === "guide" ? "快速上手" : parent ? "新建子页面" : "新建"}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>{type === "guide" ? "快速上手" : parent ? "新建子页面" : "新建"}</strong>
        <button aria-label="关闭" disabled={busy} onClick={close}>
          <X size={17} />
        </button>
      </header>
      {type === "guide" ? (
        <div className="start-guide">
          <h3>写下想法</h3>
          <p>
            点「新建」写笔记，或从会议纪要、项目计划开始。正文会自动保存，底部可以查看保存状态和文件位置。
          </p>
          <h3>整理页面</h3>
          <p>
            点「插入 → 新建子页面」，或把侧栏中的笔记拖到另一篇笔记上。点正文上方的路径就能回到父页面。
          </p>
          <h3>连接和查找</h3>
          <p>选中文字点「链接到页面」。点「关联」查看谁引用了它。按 Ctrl+K 可以搜索正文、标签和命令。</p>
          <button className="start-primary" onClick={() => changeType("note")}>
            新建笔记
            <ArrowRight />
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy}>
            {!parent && (
              <div className="create-types" role="group" aria-label="类型">
                {(Object.keys(kinds) as (keyof typeof kinds)[]).map((t) => {
                  const item = kinds[t];
                  return (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={type === t}
                      onClick={() => changeType(t)}
                    >
                      <item.icon />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            )}
            <label>
              名称
              <input
                ref={input}
                className="vellum-input"
                maxLength={140}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setError("");
                }}
                placeholder={kinds[type].example}
              />
            </label>
            {parent ? (
              <div className="create-parent">
                上级页面 <b>{parentPage?.name || parent}</b>
                {parentPage?.kind === "file" && (
                  <p>创建后，上级笔记会移入同名文件夹并保存为 index.md，原有内容保留。</p>
                )}
              </div>
            ) : (
              <label>
                保存位置
                <select
                  className="vellum-input"
                  value={folder}
                  onChange={(e) => {
                    setFolder(e.target.value);
                    setError("");
                  }}
                >
                  <option value="">笔记库根目录 · {vaultInfo?.name}</option>
                  {directories.map((d) => (
                    <option key={d.path} value={d.folder_path!}>
                      {d.folder_path}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="create-location">
              {parent && parentPage?.kind === "file" && (
                <div>
                  {parent} → {dir}/index.md
                </div>
              )}
              将保存到 <b>{preview}</b>
              <code>{diskPath(vaultInfo?.root_path || "", preview)}</code>
            </div>
            {type === "note" && (
              <div className="create-presets" role="group" aria-label="起始内容">
                {(Object.keys(starters) as (keyof typeof starters)[]).map((t) => (
                  <button type="button" key={t} aria-pressed={preset === t} onClick={() => choose(t)}>
                    {t}
                  </button>
                ))}
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            <footer>
              <button type="button" onClick={close}>
                取消
              </button>
              <button className="start-primary" type="submit" disabled={!name}>
                {busy ? "创建中…" : "创建" + (parent ? "子页面" : kinds[type].label)}
              </button>
            </footer>
          </fieldset>
        </form>
      )}
    </dialog>
  );
}

export function PageTrail({ path }: { path: string }) {
  const tree = useWorkspaceStore((s) => s.tree);
  const open = useWorkspaceStore((s) => s.openItem);
  const trail = useMemo(() => findTrail(tree, path), [tree, path]);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [path, trail.length]);
  if (trail.length < 2) return null;
  return (
    <nav ref={ref} aria-label="页面路径" className="page-trail">
      {trail.map((n, i) =>
        i === trail.length - 1 ? (
          <span key={n.path} aria-current="page">
            {n.name}
          </span>
        ) : (
          <span key={n.path}>
            <button
              title={n.path}
              onClick={() =>
                n.kind === "folder"
                  ? reveal(n.path)
                  : open(n.kind === "database" ? "database" : "note", n.path, n.name, n.icon)
              }
            >
              {n.name}
            </button>
            <ChevronRight size={12} />
          </span>
        ),
      )}
    </nav>
  );
}
