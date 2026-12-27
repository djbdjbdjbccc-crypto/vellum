import { useState, useRef } from "react";
import { FilePlus2, FolderOpen, UploadCloud, BookOpen, X } from "lucide-react";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { VaultTreeNode } from "../../types/vellum";
import { roles, type Role, type Course } from "./model";
import { type FileItem, dropped, supported, limit } from "./storage";

function notes(tree: VaultTreeNode[]): string[] {
  return tree.flatMap((n) => [...(n.path.endsWith(".md") ? [n.path] : []), ...notes(n.children || [])]);
}
export function RolePicker({ value, change }: { value: Role; change: (v: Role) => void }) {
  return (
    <select aria-label="资料类型" value={value} onChange={(e) => change(e.target.value as Role)}>
      {Object.entries(roles).map(([k, v]) => (
        <option value={k} key={k}>
          {v}
        </option>
      ))}
    </select>
  );
}
export function ImportPanel({
  course,
  submit,
  cancel,
}: {
  course?: Course;
  submit: (name: string, date: string, items: FileItem[]) => void;
  cancel?: () => void;
}) {
  const tree = useWorkspaceStore((s) => s.tree);
  const [name, setName] = useState(course?.name || ""),
    [date, setDate] = useState(course?.exam || "");
  const [items, setItems] = useState<FileItem[]>([]),
    [drag, setDrag] = useState(false),
    [role, setRole] = useState<Role>("material");
  const [error, setError] = useState("");
  const files = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null);
  function add(list: { file: File; name: string }[]) {
    const valid = list.filter(
      (i) => !i.name.split("/").some((s) => s.startsWith(".") || s.startsWith("~$")),
    );
    const first = valid[0]?.name;
    if (!first) {
      setError("没有找到可导入的文件");
      return;
    }
    setError("");
    if (!name)
      setName(
        first
          .split("/")[0]
          .replace(/\.[^.]+$/, "")
          .slice(0, 50),
      );
    setItems((prev) => [...prev, ...valid.map((f) => ({ ...f, role }))]);
  }
  function selected(input: HTMLInputElement) {
    add(Array.from(input.files || [], (file) => ({ file, name: file.webkitRelativePath || file.name })));
    input.value = "";
  }
  const extra = items.filter((i) => !supported(i.name)).length;
  return (
    <section className="study-import">
      <div className="study-row">
        <h2>{course ? "添加资料" : "整理一门课"}</h2>
        {cancel && (
          <button className="quiet" onClick={cancel}>
            <X size={16} />
            取消
          </button>
        )}
      </div>
      <p>资料保存在当前笔记库，整理和复习可离线完成。</p>
      <div
        className={"drop" + (drag ? " hover" : "")}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={async (e) => {
          e.preventDefault();
          setDrag(false);
          try {
            add(await dropped(e.dataTransfer));
          } catch (err) {
            setError(String(err));
          }
        }}
      >
        <UploadCloud size={32} />
        <strong>把课程文件或整个文件夹拖到这里</strong>
        <small>Word (.docx) · PDF 文字版 · PPTX · MD · TXT　单份 ≤ 32 MiB</small>
        <div className="study-row">
          <button onClick={() => files.current?.click()}>
            <FilePlus2 size={15} />
            选择文件
          </button>
          <button onClick={() => folder.current?.click()}>
            <FolderOpen size={15} />
            选择文件夹
          </button>
          <input hidden type="file" multiple ref={files} onChange={(e) => selected(e.target)} />
          <input
            hidden
            type="file"
            multiple
            ref={folder}
            {...{ webkitdirectory: "" }}
            onChange={(e) => selected(e.target)}
          />
        </div>
      </div>
      <div className="study-row">
        <BookOpen size={15} />
        <select
          className="grow"
          aria-label="加入库内笔记"
          value=""
          onChange={(e) => {
            const path = e.target.value;
            if (!path) return;
            if (!name) setName(path.split("/")[0].replace(/\.md$/, "").slice(0, 50));
            setItems((prev) => [...prev, { name: path, note: path, role: "note" }]);
          }}
        >
          <option value="">也可以加入库内笔记…</option>
          {notes(tree).map((path) => (
            <option key={path}>{path}</option>
          ))}
        </select>
      </div>
      <div className="study-row">
        <label className="grow">
          课程名
          <input
            disabled={!!course}
            value={name}
            placeholder="例如 操作系统"
            maxLength={50}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          考试日期（可选）
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      {items.length > 0 && (
        <>
          <div className="study-row">
            <strong>
              {items.length} 份 · 原件约{" "}
              {(items.reduce((n, i) => n + (i.file?.size || 0), 0) / 1048576).toFixed(2)} MiB
            </strong>
            <span className="grow" />
            批量设为
            <RolePicker
              value={role}
              change={(r) => {
                setRole(r);
                setItems(items.map((i) => ({ ...i, role: r })));
              }}
            />
          </div>
          {extra > 0 && (
            <p className="alert">{extra} 份仅存原件。旧版 Word 或 PPT 请另存为 DOCX 或 PPTX。</p>
          )}
          <div className="pending">
            {items.map((i, n) => (
              <div key={n} className="study-row">
                <span className="grow">
                  {i.name}
                  {(i.file?.size || 0) > limit ? " · 超过上限" : !supported(i.name) ? " · 仅存原件" : ""}
                </span>
                <RolePicker
                  value={i.role}
                  change={(role) => setItems(items.map((x, j) => (j === n ? { ...x, role } : x)))}
                />
                <button
                  className="quiet"
                  aria-label="移除"
                  onClick={() => setItems(items.filter((_, j) => j !== n))}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {error && <p className="alert">{error}</p>}
      <button
        className="main"
        disabled={!name.trim() || !items.length}
        onClick={() => submit(name.trim(), date, items)}
      >
        整理这门课
      </button>
    </section>
  );
}
