import {SlidingHighlight} from "../motion/SlidingHighlight";
import {TextShimmer} from "../motion/TextShimmer";
import { promptDialog } from "../workspace/ActionDialog";
import { PageConnections } from "./PageConnections";
import {sessionFor} from "../../lib/drafts";
import React, { useEffect, useRef, useState } from "react";
import {
  GitBranch,
  History,
  Link2,
  ListTree,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { useWorkspaceStore, type RightInspectorTab } from "../../stores/useWorkspaceStore";
import type {
  ChatMessage,
  GitCommitEntry,
  GitStatusInfo,
  RagCitation,
  SnapshotDiff,
  SnapshotMeta,
} from "../../types/vellum";
const GraphView = React.lazy(() =>
  import("../graph/GraphView").then((m) => ({ default: m.GraphView })),
);

export const RightInspector: React.FC<{ hidden?: boolean }> = ({ hidden }) => {
  const {
    rightTab,
    setRightTab,
    activeNoteDoc,
    openItem,
    openSidePeek,
    openSettings,
    corePlugins,
    aiSettings,
    refreshVault,
    notify,
    revision,
    vaultInfo,
  } = useWorkspaceStore();
  const vaultRoot = vaultInfo?.root_path || "";

  const scope=React.useId();
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [selectedDiff, setSelectedDiff] = useState<SnapshotDiff | null>(null);
  const [gitInfo, setGitInfo] = useState<GitStatusInfo | null>(null);
  const [gitLog, setGitLog] = useState<GitCommitEntry[]>([]);
  const [gitMsg, setGitMsg] = useState("Vellum sync");
  const [gitBusy, setGitBusy] = useState(false);
  const [section, setSection] = useState(-1);
  useEffect(() => {
    setSection(-1);
    if (hidden || rightTab !== "outline") return;
    const update = (event: Event) => {
      const { path, index } = (event as CustomEvent<{ path: string; index: number }>).detail;
      if (path === activeNoteDoc?.path) setSection(index);
    };
    window.addEventListener("vellum:section", update);
    return () => window.removeEventListener("vellum:section", update);
  }, [hidden, rightTab, activeNoteDoc?.path]);

  // Properties Editor
  const [newPropKey, setNewPropKey] = useState("");
  const [newPropVal, setNewPropVal] = useState("");

  // AI Copilot State
  const [chatMsgs, setChatMsgs] = useState<Array<ChatMessage & { citations?: RagCitation[] }>>([]);
  const [chatInput, setChatInput] = useState("");
  const [useRag, setUseRag] = useState(true);
  const [includeCurrentNote, setIncludeCurrentNote] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [streaming, setStreaming] = useState(false);
  const vaultGenRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    vaultGenRef.current += 1;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setStreaming(false);
    setChatMsgs([]);
    setChatInput("");
  }, [vaultRoot, corePlugins.ai_copilot]);

  useEffect(() => {
    setSnapshots([]);
    setSelectedDiff(null);
    setGitInfo(null);
    setGitLog([]);
    setNewPropKey("");
    setNewPropVal("");
    setSection(-1);
  }, [vaultRoot]);

  useEffect(() => {
    if (aiSettings?.active_chat_profile_id && !selectedProfileId) {
      setSelectedProfileId(aiSettings.active_chat_profile_id);
    }
  }, [aiSettings, selectedProfileId]);

  useEffect(() => {
    if (hidden || !activeNoteDoc) return;
    let current = true;
    if (rightTab === "history") {
      vellumApi.listSnapshots(activeNoteDoc.path).then(value => { if (current) setSnapshots(value); }).catch(() => {});
      vellumApi.gitStatus().then(value => { if (current) setGitInfo(value); }).catch(() => {});
      vellumApi.gitLog(10).then(value => { if (current) setGitLog(value); }).catch(() => {});
      setSelectedDiff(null);
    }
    return () => { current = false; };
  }, [hidden, rightTab, activeNoteDoc?.path, revision]);

  if (hidden || !rightTab || (rightTab === "ai" && !corePlugins.ai_copilot)) return null;

  const tabs: Array<{ id: RightInspectorTab; label: string; icon: React.ReactNode; show: boolean }> = [
    { id: "outline", label: "大纲", icon: <ListTree size={14} />, show: true },
    { id: "backlinks", label: "页面关联", icon: <Link2 size={14} />, show: Boolean(corePlugins.backlinks) },
    { id: "graph", label: "图谱", icon: <Network size={14} />, show: Boolean(corePlugins.graph) },
    { id: "properties", label: "属性", icon: <Sliders size={14} />, show: true },
    { id: "history", label: "历史/Git", icon: <History size={14} />, show: Boolean(corePlugins.history_git) },
    { id: "ai", label: "AI", icon: <Sparkles size={14} />, show: Boolean(corePlugins.ai_copilot) },
  ];

  const handleAddProperty = async () => {
    if (!activeNoteDoc || !newPropKey.trim()) return;
    if(["id","updated_at","created_at"].includes(newPropKey.trim()) || newPropKey.trim() in activeNoteDoc.properties)return notify("已有字段请直接编辑","error");
    const page=sessionFor(useWorkspaceStore.getState().vaultInfo?.root_path||"",activeNoteDoc.path);
    if(!await page.flush())return notify("请先处理未保存的更改","error");
    page.property({[newPropKey.trim()]:newPropVal});
    if(!await page.flush())return;
    setNewPropKey("");
    setNewPropVal("");
    await refreshVault();
    notify(`已添加属性 ${newPropKey.trim()}`, "success");
  };

  const handleDeleteProperty = async (k: string) => {
    if (!activeNoteDoc) return;

    const page=sessionFor(useWorkspaceStore.getState().vaultInfo?.root_path||"",activeNoteDoc.path);
    if(!await page.flush())return notify("请先处理未保存的更改","error");
    page.property({[k]:undefined});
    if(!await page.flush())return;
    await refreshVault();
  };

  const stopChat = () => {
    const ctrl = streamAbortRef.current;
    streamAbortRef.current = null;
    ctrl?.abort();
    setStreaming(false);
    setChatMsgs((prev) => {
      if (!prev.length) return prev;
      const last = prev[prev.length - 1];
      if (last.role !== "assistant") return prev;
      const copy = [...prev];
      copy[copy.length - 1] = {
        ...last,
        content: last.content ? `${last.content}\n\n（已停止生成）` : "（已停止生成）",
      };
      return copy;
    });
  };

  const sendChat = async () => {
    const q = chatInput.trim();
    if (!q || streaming || !useWorkspaceStore.getState().corePlugins.ai_copilot) return;
    const gen = vaultGenRef.current;
    const abort = new AbortController();
    streamAbortRef.current = abort;
    const userMsg: ChatMessage = { role: "user", content: q };
    const nextHistory = [...chatMsgs, userMsg];
    setChatMsgs([...nextHistory, { role: "assistant", content: "" }]);
    setChatInput("");
    setStreaming(true);

    try {
      let acc = "";
      const meta = await vellumApi.aiChatStream(
        {
          profile_id: selectedProfileId || null,
          messages: nextHistory.map(({ role, content }) => ({ role, content })),
          use_rag: useRag,
          active_note_path: includeCurrentNote ? activeNoteDoc?.path || null : null,
          active_note_content: includeCurrentNote ? activeNoteDoc?.body || null : null,
        },
        (chunk) => {
          if (vaultGenRef.current !== gen || abort.signal.aborted) return;
          acc += chunk;
          setChatMsgs((prev) => {
            if (!prev.length) return prev;
            const copy = [...prev];
            copy[copy.length - 1] = { role: "assistant", content: acc };
            return copy;
          });
        },
        abort.signal,
      );

      if (vaultGenRef.current !== gen || abort.signal.aborted) return;
      setChatMsgs((prev) => {
        if (!prev.length) return prev;
        const copy = [...prev];
        copy[copy.length - 1] = {
          role: "assistant",
          content: acc || "(空回复)",
          citations: meta.citations,
        };
        return copy;
      });
    } catch (e) {
      if (
        vaultGenRef.current !== gen ||
        abort.signal.aborted ||
        (e instanceof Error && e.name === "AbortError")
      ) {
        return;
      }
      setChatMsgs((prev) => {
        if (!prev.length) return prev;
        const copy = [...prev];
        copy[copy.length - 1] = {
          role: "assistant",
          content: `⚠️ 请求失败：${e}\n\n请在「API 设置」中检查协议、地址、密钥和模型。`,
        };
        return copy;
      });
    } finally {
      if (streamAbortRef.current === abort) {
        streamAbortRef.current = null;
      }
      if (vaultGenRef.current === gen && !abort.signal.aborted) {
        setStreaming(false);
      }
    }
  };

  return (
    <aside className="vellum-inspector" data-panel={rightTab} style={{ width: rightTab === "ai" ? 360 : 300 }}>
      <div className="vellum-inspector-tabs">
        {tabs
          .filter((tb) => tb.show)
          .map((tb) => (
            <button
              key={tb.id}
              onClick={() => setRightTab(tb.id)}
              className={`vellum-icon-btn ${rightTab === tb.id ? "active" : ""}`}
              style={{ flex: 1, width: "auto", gap: 4, fontSize: 11.5 }}
              title={tb.label}
              aria-label={tb.label}
              aria-pressed={rightTab===tb.id}
            >
              {rightTab===tb.id && <SlidingHighlight scope={scope}/>}{tb.icon}
            </button>
          ))}
        <button className="vellum-icon-btn close-connections" aria-label="关闭侧栏" onClick={()=>setRightTab(null)}><X size={15}/></button>
      </div>

      {/* 1. OUTLINE TOC */}
      {rightTab === "outline" && (
        <div className="outline-list">
          <div className="vellum-section-label">页面大纲</div>
          {!activeNoteDoc || activeNoteDoc.headings.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)", padding: 8 }}>
              添加标题后，可在这里跳转到对应段落。
            </div>
          ) : (
            activeNoteDoc.headings.map((h, i) => (
              <button
                type="button"
                className="heading-jump"
                aria-current={section === i ? "location" : undefined}
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("vellum:heading", {detail: {path: activeNoteDoc.path, index: i}}));
                  if (matchMedia("(max-width: 1100px)").matches) setRightTab(null);
                }}
                key={`${h.slug}-${i}`}
                style={{ paddingLeft: (h.level - 1) * 12 + 12, fontWeight: h.level === 1 ? 600 : 400 }}
              >
                {h.text}
              </button>
            ))
          )}
        </div>
      )}

      {rightTab === "backlinks" && activeNoteDoc && <PageConnections key={activeNoteDoc.path} doc={activeNoteDoc}/>}
      {/* 3. LOCAL GRAPH */}
      {rightTab === "graph" && (
        <div style={{ flex: 1, overflow: "hidden",display:"flex",flexDirection:"column" }}>
          {corePlugins.backlinks && <button className="vellum-pill-btn" style={{alignSelf:"flex-start", margin:"10px 12px"}} onClick={()=>setRightTab("backlinks")}>← 返回关联列表</button>}
          {activeNoteDoc ? (
            <div style={{minHeight:0,flex:1}}>
              <React.Suspense fallback={<div style={{ padding: 16, fontSize: 12, color: "var(--text-muted)" }}>正在加载局部图谱…</div>}>
                <GraphView key={JSON.stringify([vaultRoot, activeNoteDoc.path])} localPath={activeNoteDoc.path} compact />
              </React.Suspense>
            </div>
          ) : (
            <div style={{ padding: 16, fontSize: 12, color: "var(--text-muted)" }}>
              请先打开一篇笔记查看局部图谱
            </div>
          )}
        </div>
      )}

      {/* 4. YAML FRONTMATTER PROPERTIES */}
      {rightTab === "properties" && (
        <div style={{ flex: 1, overflowY: "auto", padding: 12 }}>
          <div className="vellum-section-label">页面 Frontmatter 属性</div>
          {activeNoteDoc &&
            Object.entries(activeNoteDoc.properties).map(([k, v]) => (
              <div
                key={k}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 0",
                  borderBottom: "1px solid var(--border-subtle)",
                  fontSize: 12,
                }}
              >
                <span style={{ width: 88, color: "var(--text-muted)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {k}
                </span>
                {typeof v==="string" && !["id","created_at","updated_at"].includes(k)?
                  <input className="vellum-input" style={{flex:1,minWidth:0}} key={activeNoteDoc.path+k+v} defaultValue={v} aria-label={k}
                    onBlur={e=>{if(e.currentTarget.value!==v)sessionFor(useWorkspaceStore.getState().vaultInfo?.root_path||"",activeNoteDoc.path).property({[k]:e.currentTarget.value});}}/>:
                  <span style={{flex:1,wordBreak:"break-all"}}>{Array.isArray(v)?v.join(", "):String(v??"")}</span>}
                {!["id","created_at","updated_at"].includes(k) && (
                  <button
                    className="vellum-tab-close"
                    onClick={() => void handleDeleteProperty(k)}
                    title="移除属性"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}

          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              className="vellum-input"
              placeholder="新增属性名（如 status / author）"
              value={newPropKey}
              onChange={(e) => setNewPropKey(e.target.value)}
            />
            <input
              className="vellum-input"
              placeholder="属性值"
              value={newPropVal}
              onChange={(e) => setNewPropVal(e.target.value)}
            />
            <button className="vellum-pill-btn primary" onClick={() => void handleAddProperty()}>
              <Plus size={12} /> 添加 Frontmatter 属性
            </button>
          </div>
        </div>
      )}

      {/* 5. SNAPSHOT HISTORY & GIT SYNC */}
      {rightTab === "history" && (
        <div style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <span className="vellum-section-label" style={{ padding: 0 }}>
                页面版本快照 ({snapshots.length})
              </span>
              {activeNoteDoc && (
                <button
                  className="vellum-pill-btn"
                  style={{ padding: "2px 7px", fontSize: 11 }}
                  onClick={async () => {
                    const label = await promptDialog({
                      title: "创建页面版本快照",
                      label: "快照备注名称",
                      defaultValue: "阶段性备份",
                      placeholder: "例如 初稿定稿",
                      confirmText: "保存快照",
                      allowEmpty: true,
                    });
                    if (label === null) return;
                    await vellumApi.createSnapshot(activeNoteDoc.path, label || "手动快照");
                    const next = await vellumApi.listSnapshots(activeNoteDoc.path);
                    setSnapshots(next);
                    notify("已创建本地快照", "success");
                  }}
                >
                  + 手动快照
                </button>
              )}
            </div>

            {snapshots.slice(0, 12).map((s) => (
              <div
                key={s.id}
                style={{
                  padding: 8,
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-elevated)",
                  marginBottom: 6,
                  fontSize: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontWeight: 500 }}>{s.label || s.created_at.slice(0, 19).replace("T", " ")}</span>
                  <span style={{ color: "var(--text-faint)", fontSize: 11 }}>{s.byte_len}B</span>
                </div>
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                  <button
                    className="vellum-pill-btn"
                    style={{ padding: "2px 7px", fontSize: 11 }}
                    onClick={async () => {
                      if (!activeNoteDoc) return;
                      const d = await vellumApi.diffSnapshot(activeNoteDoc.path, s.id);
                      setSelectedDiff(d);
                    }}
                  >
                    对比 Diff
                  </button>
                  <button
                    className="vellum-pill-btn"
                    style={{ padding: "2px 7px", fontSize: 11 }}
                    onClick={async () => {
                      if (!activeNoteDoc) return;
                      const page=sessionFor(useWorkspaceStore.getState().vaultInfo?.root_path||"",activeNoteDoc.path);
                      if(!await page.flush())return notify("请先核对当前草稿","error");
                      try{
                        await vellumApi.restoreSnapshot(activeNoteDoc.path,s.id);
                        await page.read();
                        await refreshVault();
                        notify("已恢复快照，之前的版本也已备份","success");
                      }catch(e){notify(String(e),"error");}
                    }}
                  >
                    <RotateCcw size={11} /> 恢复
                  </button>
                </div>
              </div>
            ))}

            {selectedDiff && (
              <div
                style={{
                  marginTop: 8,
                  padding: 8,
                  borderRadius: "var(--radius-sm)",
                  background: "var(--bg-code)",
                  border: "1px solid var(--border-subtle)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  maxHeight: 200,
                  overflowY: "auto",
                }}
              >
                <div style={{ marginBottom: 4, color: "var(--text-muted)" }}>
                  +{selectedDiff.added_lines} / -{selectedDiff.removed_lines} 行变更
                </div>
                {selectedDiff.lines.slice(0, 80).map((l, idx) => (
                  <div
                    key={idx}
                    style={{
                      background:
                        l.kind === "insert"
                          ? "var(--success-soft)"
                          : l.kind === "delete"
                            ? "var(--danger-soft)"
                            : "transparent",
                      color:
                        l.kind === "insert"
                          ? "var(--success)"
                          : l.kind === "delete"
                            ? "var(--danger)"
                            : "var(--text-secondary)",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {l.kind === "insert" ? "+ " : l.kind === "delete" ? "- " : "  "}
                    {l.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Native Git Sync Panel */}
          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
              <GitBranch size={14} style={{ color: "var(--accent)" }} />
              <span style={{ fontWeight: 600, fontSize: 13 }}>原生 Git 同步</span>
              <button
                className="vellum-icon-btn"
                style={{ width: 24, height: 24, marginLeft: "auto" }}
                onClick={() => {
                  vellumApi.gitStatus().then(setGitInfo).catch(() => {});
                  vellumApi.gitLog(10).then(setGitLog).catch(() => {});
                }}
              >
                <RefreshCw size={12} />
              </button>
            </div>

            {!gitInfo?.is_repo ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  当前 Vault 尚未初始化 Git 仓库。初始化后将自动生成 `.gitignore` 忽略 SQLite 索引缓存。
                </div>
                <button
                  className="vellum-pill-btn primary"
                  disabled={gitBusy}
                  onClick={async () => {
                    const remoteInput = await promptDialog({
                      title: "初始化本地 Git 仓库",
                      label: "远程仓库 URL（可留空，仅初始化本地 Git）",
                      defaultValue: "",
                      placeholder: "例如 https://github.com/you/my-notes.git",
                      hint: "初始化时会自动写入 .gitignore，忽略 .vellum/index.sqlite 等派生缓存。",
                      confirmText: "初始化仓库",
                      allowEmpty: true,
                    });
                    if (remoteInput === null) return;
                    const remote = remoteInput.trim() || null;
                    setGitBusy(true);
                    const res = await vellumApi.gitInit(remote);
                    setGitBusy(false);
                    notify(res.message, res.ok ? "success" : "error");
                    vellumApi.gitStatus().then(setGitInfo).catch(() => {});
                  }}
                >
                  初始化 Git 仓库
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
                <div>
                  分支：<strong>{gitInfo.branch}</strong> · 待提交变更：<strong>{gitInfo.changed_files.length}</strong>
                </div>
                {gitInfo.last_commit && (
                  <div style={{ color: "var(--text-muted)", fontSize: 11.5 }}>{gitInfo.last_commit}</div>
                )}
                <input
                  className="vellum-input"
                  value={gitMsg}
                  onChange={(e) => setGitMsg(e.target.value)}
                  placeholder="提交说明..."
                />
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    disabled={gitBusy}
                    className="vellum-pill-btn"
                    style={{ flex: 1, justifyContent: "center" }}
                    onClick={async () => {
                      setGitBusy(true);
                      const res = await vellumApi.gitPull();
                      setGitBusy(false);
                      notify(res.message, res.ok ? "success" : "error");
                      await refreshVault();
                    }}
                  >
                    Pull 拉取
                  </button>
                  <button
                    disabled={gitBusy}
                    className="vellum-pill-btn primary"
                    style={{ flex: 1, justifyContent: "center" }}
                    onClick={async () => {
                      setGitBusy(true);
                      const res = await vellumApi.gitCommitPush(gitMsg, Boolean(gitInfo.remote_url));
                      setGitBusy(false);
                      notify(res.message, res.ok ? "success" : "error");
                      vellumApi.gitStatus().then(setGitInfo).catch(() => {});
                      vellumApi.gitLog(10).then(setGitLog).catch(() => {});
                    }}
                  >
                    {gitInfo.remote_url ? "Commit & Push" : "Commit 提交"}
                  </button>
                </div>

                {gitLog.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    {gitLog.slice(0, 6).map((c) => (
                      <div key={c.hash} style={{ fontSize: 11.5, padding: "4px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                        <code style={{ color: "var(--accent)" }}>{c.hash}</code> {c.message}
                        <span style={{ color: "var(--text-faint)", marginLeft: 4 }}>({c.date})</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 6. AI COPILOT (FTS5-RAG + Official/Relay/Ollama Streaming) */}
      {rightTab === "ai" && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div
            style={{
              padding: "10px 12px",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={14} style={{ color: "var(--accent)" }} />
              <span style={{ fontWeight: 600, fontSize: 13 }}>Vellum AI 知识库问答</span>
              <button
                className="vellum-pill-btn"
                style={{ marginLeft: "auto", padding: "3px 8px", fontSize: 11 }}
                onClick={() => openSettings("ai")}
              >
                <Settings size={11} /> API 设置
              </button>
            </div>
            <select
              className="vellum-input"
              style={{ fontSize: 12, padding: "5px 8px" }}
              value={selectedProfileId}
              onChange={(e) => setSelectedProfileId(e.target.value)}
            >
              {(aiSettings?.profiles || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.default_model})
                </option>
              ))}
            </select>
            <div style={{ display: "flex", gap: 12, fontSize: 11.5, color: "var(--text-secondary)" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input type="checkbox" checked={useRag} onChange={(e) => setUseRag(e.target.checked)} />
                检索全库
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input
                  type="checkbox"
                  checked={includeCurrentNote}
                  onChange={(e) => setIncludeCurrentNote(e.target.checked)}
                />
                附带当前页
              </label>
            </div>
          </div>

          <div style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
            {chatMsgs.length === 0 && (
              <div style={{ padding: 14, borderRadius: "var(--radius-md)", background: "var(--bg-elevated)", border: "1px solid var(--border-subtle)", fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.6 }}>
                支持自定义 API
              </div>
            )}
            {chatMsgs.map((m, idx) => (
              <div
                key={idx}
                style={{
                  alignSelf: m.role === "user" ? "flex-end" : "stretch",
                  maxWidth: m.role === "user" ? "88%" : "100%",
                  padding: "9px 12px",
                  borderRadius: "var(--radius-md)",
                  background: m.role === "user" ? "var(--accent)" : "var(--bg-elevated)",
                  color: m.role === "user" ? "#fff" : "var(--text-primary)",
                  border: m.role === "user" ? "none" : "1px solid var(--border-subtle)",
                  fontSize: 12.5,
                  lineHeight: 1.65,
                  whiteSpace: "pre-wrap",
                }}
              >
                {m.content || (streaming && idx === chatMsgs.length - 1 ? <TextShimmer>思考中...</TextShimmer> : "")}
                {m.citations && m.citations.length > 0 && (
                  <div style={{ marginTop: 8, paddingTop: 6, borderTop: "1px solid var(--border-subtle)", display: "flex", flexWrap: "wrap", gap: 4 }}>
                    <span style={{ fontSize: 11, color: "var(--text-muted)", width: "100%" }}>参考知识库出处：</span>
                    {m.citations.map((c) => (
                      <button
                        key={c.path}
                        className="vellum-badge badge-blue"
                        style={{ border: "none", cursor: "pointer" }}
                        onClick={() => openSidePeek(c.path)}
                      >
                        [[{c.title}]]
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div style={{ padding: 10, borderTop: "1px solid var(--border-subtle)", display: "flex", gap: 6 }}>
            <input
              className="vellum-input"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendChat();
                }
              }}
              placeholder="向你的知识库提问..."
            />
            {streaming ? (
              <button
                type="button"
                aria-label="停止生成"
                title="停止当前 AI 回复"
                className="vellum-pill-btn"
                onClick={stopChat}
              >
                <Square size={12} /> 停止
              </button>
            ) : (
              <button
                disabled={!chatInput.trim()}
                aria-label="发送提问"
                className="vellum-pill-btn primary"
                onClick={() => void sendChat()}
              >
                <Send size={13} />
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
