import {Backdrop, ModalPanel} from "../motion/SurfacePresence";
import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileUp,
  FolderOutput,
  Layers,
  Repeat,
  X,
} from "lucide-react";
import { isTauriEnv, vellumApi } from "../../lib/api";

const importTypes = ".docx,.txt,.md,.markdown,.html,.htm,.csv,.json,.pdf,.xlsx,.pptx,.epub,.odt,.zip";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type {
  BatchConvertItemResult,
  ExportResponse,
  ImportResponse,
  VaultTreeNode,
} from "../../types/vellum";

const EXPORT_FORMATS = [
  { id: "docx", label: "Word (.docx)", desc: "标准 OpenXML Word 文档，保留标题、列表、表格与粗斜体" },
  { id: "md", label: "Markdown (.md)", desc: "标准 GFM Markdown，可选将双链展开为可读文本" },
  { id: "txt", label: "纯文本 (.txt)", desc: "剥离 Markdown 标记的洁净纯文本" },
  { id: "html", label: "独立网页 (.html)", desc: "自带优雅排版 CSS 的单文件 HTML" },
  { id: "pdf", label: "PDF (.pdf)", desc: "出版级排版导出 PDF（或打印 HTML）" },
  { id: "json", label: "结构化 JSON (.json)", desc: "包含属性、大纲、双链与正文的完整 JSON" },
] as const;

function flattenNotes(nodes: VaultTreeNode[]): Array<{ path: string; name: string }> {
  const out: Array<{ path: string; name: string }> = [];
  for (const n of nodes) {
    if (n.kind === "file" || n.kind === "folder_note") {
      out.push({ path: n.path, name: n.name });
    }
    if (n.children.length > 0) {
      out.push(...flattenNotes(n.children));
    }
  }
  return out;
}

export const ConverterModal: React.FC = () => {
  const {
    converterOpen,
    converterDefaultTab,
    setConverterOpen,
    activeNoteDoc,
    tree,
    theme,
    refreshVault,
    openItem,
    notify,
  } = useWorkspaceStore();

  const [tab, setTab] = useState<"export" | "import" | "batch">(converterDefaultTab);
  const [selectedNotePath, setSelectedNotePath] = useState("");
  const [exportFmt, setExportFmt] = useState<"docx" | "md" | "txt" | "html" | "pdf" | "json">("docx");
  const [resolveLinks, setResolveLinks] = useState(true);
  const [darkHtml, setDarkHtml] = useState(theme === "dark");
  const [busy, setBusy] = useState(false);
  const [exportRes, setExportRes] = useState<ExportResponse | null>(null);

  // Import state
  const [targetFolder, setTargetFolder] = useState("Imports");
  const [csvAsDb, setCsvAsDb] = useState(true);
  const [importRes, setImportRes] = useState<ImportResponse | null>(null);
  const [diskPath, setDiskPath] = useState("");

  // Batch state
  const [batchSelected, setBatchSelected] = useState<string[]>([]);
  const [batchFmt, setBatchFmt] = useState("docx");
  const [batchRes, setBatchRes] = useState<BatchConvertItemResult[]>([]);

  const vaultRoot = useWorkspaceStore((s) => s.vaultInfo?.root_path || "");
  const allNotes = flattenNotes(tree);

  useEffect(() => {
    setBatchSelected([]);
    setDiskPath("");
    setExportRes(null);
    setImportRes(null);
    setBatchRes([]);
  }, [vaultRoot]);

  useEffect(() => {
    if (converterOpen) {
      setTab(converterDefaultTab);
      setSelectedNotePath(activeNoteDoc?.path || allNotes[0]?.path || "");
      setExportRes(null);
      setImportRes(null);
      setBatchRes([]);
      const validPaths = new Set(allNotes.map((n) => n.path));
      setBatchSelected((prev) => prev.filter((p) => validPaths.has(p)));
    }
  }, [converterOpen, converterDefaultTab, activeNoteDoc?.path]);



  const triggerDownload = (res: ExportResponse) => {
    try {
      const binStr = atob(res.content_base64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const blob = new Blob([bytes], { type: res.mime_type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // already saved on disk
    }
  };

  const handleExport = async () => {
    if (!selectedNotePath) return;
    setBusy(true);
    try {
      const res = await vellumApi.exportNote({
        note_path: selectedNotePath,
        format: exportFmt,
        resolve_wikilinks: resolveLinks,
        dark_theme: darkHtml,
      });
      setExportRes(res);
      triggerDownload(res);
      notify(`${res.message}：${res.filename}`, "success");
    } catch (e) {
      notify(`导出转换失败: ${e}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    setImportRes(null);
    if (!importTypes.split(",").some((ext) => file.name.toLowerCase().endsWith(ext))) {
      notify("暂不支持此文件格式，请先转换为列表中的格式。", "error");
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const base64 = btoa(binary);

      const res = await vellumApi.importFile({
        filename: file.name,
        data_base64: base64,
        target_folder: targetFolder.trim() || null,
        csv_as_database: csvAsDb,
      });
      setImportRes(res);
      await refreshVault();
      notify(res.message, "success");
    } catch (e) {
      notify(`导入转换失败: ${e}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleDiskImport = async () => {
    if (!isTauriEnv() || !diskPath.trim()) return;
    setImportRes(null);
    setBusy(true);
    try {
      const res = await vellumApi.importFile({
        source_path: diskPath.trim(),
        target_folder: targetFolder.trim() || null,
        csv_as_database: csvAsDb,
      });
      setImportRes(res);
      await refreshVault();
      notify(res.message, "success");
    } catch (e) {
      notify(`导入转换失败: ${e}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleBatchExport = async () => {
    if (batchSelected.length === 0) return;
    setBusy(true);
    try {
      const results = await vellumApi.batchExport(batchSelected, batchFmt);
      setBatchRes(results);
      const okCount = results.filter((r) => r.ok).length;
      notify(`批量转换完成：成功 ${okCount} / ${results.length} 篇`, "success");
    } catch (e) {
      notify(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Backdrop className="vellum-modal-backdrop" onClick={() => setConverterOpen(false)}>
      <ModalPanel className="vellum-modal" style={{ maxWidth: 740 }} onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <Repeat size={17} style={{ color: "var(--accent)" }} />
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}>文档转换</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              在本机处理文件。复杂排版、公式和关联关系请对照原件核对。
            </div>
          </div>
          <button
            className="vellum-icon-btn"
            style={{ marginLeft: "auto" }}
            onClick={() => setConverterOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div
          style={{
            display: "flex",
            gap: 4,
            padding: "8px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-sidebar)",
          }}
        >
          {[
            { id: "export", label: "一键导出转换", icon: <Download size={13} /> },
            { id: "import", label: "一键导入 (.docx/.xlsx/.pptx/.epub/Notion .zip)", icon: <FileUp size={13} /> },
            { id: "batch", label: "批量导出转换", icon: <Layers size={13} /> },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id as "export" | "import" | "batch")}
              className={`vellum-pill-btn ${tab === item.id ? "primary" : ""}`}
            >
              {item.icon} {item.label}
            </button>
          ))}
        </div>

        <div style={{ padding: 20, overflowY: "auto", flex: 1 }}>
          {/* TAB 1: ONE-CLICK EXPORT */}
          {tab === "export" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 6 }}>
                  选择要转换的笔记
                </label>
                <select
                  className="vellum-input"
                  value={selectedNotePath}
                  onChange={(e) => setSelectedNotePath(e.target.value)}
                >
                  {allNotes.map((n) => (
                    <option key={n.path} value={n.path}>
                      {n.name} ({n.path})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 8 }}>
                  选择目标格式
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                  {EXPORT_FORMATS.map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setExportFmt(f.id)}
                      style={{
                        textAlign: "left",
                        padding: 10,
                        borderRadius: "var(--radius-md)",
                        border: `1.5px solid ${
                          exportFmt === f.id ? "var(--accent)" : "var(--border-subtle)"
                        }`,
                        background: exportFmt === f.id ? "var(--accent-soft)" : "var(--bg-app)",
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{f.label}</div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                        {f.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: "flex", gap: 18, fontSize: 12.5 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={resolveLinks}
                    onChange={(e) => setResolveLinks(e.target.checked)}
                  />
                  将 Obsidian `[[双链]]` 自动展开为纯文本
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={darkHtml}
                    onChange={(e) => setDarkHtml(e.target.checked)}
                  />
                  HTML/PDF 使用暗色主题样式
                </label>
              </div>

              <button
                disabled={busy || !selectedNotePath}
                className="vellum-pill-btn primary"
                style={{ alignSelf: "flex-start", padding: "8px 18px", fontSize: 13 }}
                onClick={() => void handleExport()}
              >
                <FolderOutput size={14} /> {busy ? "转换中..." : `一键转换为 .${exportFmt} 并保存`}
              </button>

              {exportRes && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: "var(--radius-md)",
                    background: "var(--success-soft)",
                    border: "1px solid var(--success)",
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ fontWeight: 600, color: "var(--success)", display: "flex", alignItems: "center", gap: 6 }}>
                    <CheckCircle2 size={14} /> {exportRes.message}
                  </div>
                  <div style={{ marginTop: 4, color: "var(--text-secondary)", fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
                    本地路径：{exportRes.output_path}（{(exportRes.bytes_written / 1024).toFixed(1)} KB）
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: ONE-CLICK IMPORT */}
          {tab === "import" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    导入到 Vault 目录
                  </label>
                  <input
                    className="vellum-input"
                    value={targetFolder}
                    onChange={(e) => setTargetFolder(e.target.value)}
                    placeholder="如 Imports（留空放在根目录）"
                  />
                </div>
                <div style={{ display: "flex", alignItems: "flex-end", paddingBottom: 6 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input
                      type="checkbox"
                      checked={csvAsDb}
                      onChange={(e) => setCsvAsDb(e.target.checked)}
                    />
                    导入 `.csv` / `.json` 时自动生成 Notion 多维数据库
                  </label>
                </div>
              </div>

              {/* File Upload Dropzone */}
              <label
                style={{
                  border: "1.5px dashed var(--border-strong)",
                  borderRadius: "var(--radius-lg)",
                  padding: "28px 20px",
                  textAlign: "center",
                  background: "var(--bg-sidebar)",
                  cursor: "pointer",
                  display: "block",
                }}
              >
                <FileUp size={24} style={{ color: "var(--accent)", marginBottom: 8 }} />
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                  {busy ? "正在导入…" : "选择本地文件"}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                  Word（DOCX）、Markdown、TXT、HTML、CSV、JSON、文字型 PDF
                  <br />XLSX、PPTX、EPUB、ODT 和 Notion ZIP 需要 Python 3
                </div>
                <input
                  type="file"
                  accept={importTypes}
                  disabled={busy}
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleFileUpload(f);
                  }}
                />
              </label>

              <details style={{ fontSize: 12, lineHeight: 1.7 }}>
                <summary style={{ cursor: "pointer" }}>各格式会保留哪些内容？</summary>
                <div>Markdown 和 TXT 保留正文。Word 和 HTML 转为 Markdown，版式可能变化。</div>
                <div>PDF 提取可复制的文字，扫描件请先做文字识别。PPTX 提取文字和备注，EPUB 和 ODT 提取正文。</div>
                <div>CSV、JSON 和 XLSX 用于导入数据，表格样式和公式请核对原件。Notion ZIP 用于迁移页面和附件，视图及关联需复查。</div>
              </details>
              {isTauriEnv() && <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  或直接输入本机绝对路径导入（适合大文件）
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    className="vellum-input"
                    value={diskPath}
                    onChange={(e) => setDiskPath(e.target.value)}
                    placeholder="例如 C:\Users\you\Documents\方案.docx"
                  />
                  <button
                    disabled={busy || !diskPath.trim()}
                    className="vellum-pill-btn primary"
                    style={{ whiteSpace: "nowrap" }}
                    onClick={() => void handleDiskImport()}
                  >
                    路径导入
                  </button>
                </div>
              </div>}

              {importRes && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: "var(--radius-md)",
                    background: "var(--success-soft)",
                    border: "1px solid var(--success)",
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ fontWeight: 600, color: "var(--success)" }}>{importRes.message}</div>
                  <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {importRes.created_paths.slice(0, 6).map((p) => (
                      <button
                        key={p}
                        className="vellum-pill-btn"
                        onClick={() => {
                          setConverterOpen(false);
                          if (p.endsWith("_database.json")) {
                            openItem("database", p, p.split("/")[0], "📊");
                          } else {
                            openItem("note", p, p.split("/").pop()?.replace(/\.md$/, "") || p);
                          }
                        }}
                      >
                        打开 {p}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: BATCH EXPORT */}
          {tab === "batch" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button
                  className="vellum-pill-btn"
                  onClick={() =>
                    setBatchSelected(
                      batchSelected.length === allNotes.length ? [] : allNotes.map((n) => n.path)
                    )
                  }
                >
                  {batchSelected.length === allNotes.length ? "取消全选" : `全选全部 ${allNotes.length} 篇`}
                </button>
                <select
                  className="vellum-input"
                  style={{ width: 160 }}
                  value={batchFmt}
                  onChange={(e) => setBatchFmt(e.target.value)}
                >
                  <option value="docx">批量导出为 .docx</option>
                  <option value="txt">批量导出为 .txt</option>
                  <option value="md">批量导出为 .md</option>
                  <option value="html">批量导出为 .html</option>
                  <option value="pdf">批量导出为 .pdf</option>
                </select>
                <button
                  disabled={busy || batchSelected.length === 0}
                  className="vellum-pill-btn primary"
                  style={{ marginLeft: "auto" }}
                  onClick={() => void handleBatchExport()}
                >
                  {busy ? "批量转换中..." : `开始转换 (${batchSelected.length} 篇)`}
                </button>
              </div>

              <div
                style={{
                  maxHeight: 220,
                  overflowY: "auto",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-md)",
                  padding: 8,
                }}
              >
                {allNotes.map((n) => {
                  const checked = batchSelected.includes(n.path);
                  return (
                    <label
                      key={n.path}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "5px 6px",
                        fontSize: 12.5,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setBatchSelected((prev) =>
                            checked ? prev.filter((x) => x !== n.path) : [...prev, n.path]
                          )
                        }
                      />
                      <span>{n.name}</span>
                      <span style={{ color: "var(--text-faint)", fontSize: 11, marginLeft: "auto" }}>
                        {n.path}
                      </span>
                    </label>
                  );
                })}
              </div>

              {batchRes.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {batchRes.map((r) => (
                    <div
                      key={r.source}
                      style={{
                        fontSize: 12,
                        padding: "5px 8px",
                        borderRadius: 4,
                        background: r.ok ? "var(--success-soft)" : "var(--danger-soft)",
                      }}
                    >
                      {r.ok ? "✅" : "❌"} {r.source} → {r.output_path || r.error}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </ModalPanel>
    </Backdrop>
  );
};
