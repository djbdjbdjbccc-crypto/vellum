import { diskPath } from "../../lib/locations";
import { Backdrop, ModalPanel } from "../motion/SurfacePresence";
import { flushPages } from "../../lib/drafts";
import React, { useEffect, useState } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Terminal,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { vellumApi } from "../../lib/api";
import { CORE_PLUGINS } from "../../lib/pluginRuntime";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type {
  AiSettings,
  ConnectionTestResult,
  McpIntegrationInfo,
  ProviderProfile,
  ProviderProtocol,
  PythonRuntimeStatus,
  VaultHealthReport,
} from "../../types/vellum";

const protocols: Record<ProviderProtocol, {
  name: string; chat: string; models: string; stream?: string; example: string;
}> = {
  openai_compatible: {
    name: "OpenAI 兼容", chat: "/v1/chat/completions", models: "/v1/models", example: "https://api.openai.com/v1",
  },
  openai_responses: {
    name: "OpenAI Responses", chat: "/v1/responses", models: "/v1/models", example: "https://api.openai.com/v1",
  },
  anthropic: {
    name: "Anthropic Messages", chat: "/v1/messages", models: "/v1/models", example: "https://api.anthropic.com",
  },
  gemini: {
    name: "Google Gemini", chat: "/v1beta/models/{model}:generateContent", models: "/v1beta/models",
    stream: "/v1beta/models/{model}:streamGenerateContent?alt=sse", example: "https://generativelanguage.googleapis.com",
  },
  ollama: {
    name: "Ollama", chat: "/api/chat", models: "/api/tags", example: "http://127.0.0.1:11434",
  },
};

function parseHeaders(text: string) {
  const headers: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return headers;
}

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    settingsTab,
    setSettingsOpen,
    setAiSettings,
    corePlugins,
    toggleCorePlugin,
    externalPlugins,
    snippets,
    customThemes,
    activeCustomThemeId,
    setActiveCustomThemeId,
    refreshPluginsAndCss,
    theme,
    setTheme,
    locale,
    setLocale,
    vaultInfo,
    refreshVault,
    notify,
  } = useWorkspaceStore();

  const [tab, setTab] = useState<"ai" | "mcp" | "plugins" | "appearance" | "general">(settingsTab);
  // Wait for this dialog's fresh settings. A late read must never overwrite typed credentials.
  const [draftAi, setDraftAi] = useState<AiSettings | null>(null);
  const [aiLoadFailed, setAiLoadFailed] = useState(false);
  const [savingAi, setSavingAi] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [showKey, setShowKey] = useState(false);
  const [customHeaderText, setCustomHeaderText] = useState("");
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  // MCP Integration Hub State
  const [mcpInfo, setMcpInfo] = useState<McpIntegrationInfo | null>(null);
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [selectedIdeId, setSelectedIdeId] = useState("deepseek-harness");
  const [copiedIde, setCopiedIde] = useState<string | null>(null);
  const [mcpPingResult, setMcpPingResult] = useState<string | null>(null);

  // CSS Snippet Editor State
  const [snippetName, setSnippetName] = useState("");
  const [snippetCss, setSnippetCss] = useState("");
  const [vaultPathInput, setVaultPathInput] = useState("");
  const [switching, setSwitching] = useState(false);
  const [healthReport, setHealthReport] = useState<VaultHealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [pythonStatus, setPythonStatus] = useState<PythonRuntimeStatus | null>(null);

  // The settings surface is keyed by vault. Ignore late replies, including A → B → A.
  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrentVault = () =>
    mounted.current && useWorkspaceStore.getState().vaultInfo?.root_path === vaultInfo?.root_path;

  useEffect(() => {
    if (!settingsOpen) return;
    let cancelled = false;
    setTab(settingsTab);
    setVaultPathInput(diskPath(vaultInfo?.root_path || ""));
    setShowKey(false);
    setDraftAi(null);
    setAiLoadFailed(false);
    vellumApi
      .getAiSettings()
      .then((s) => {
        if (cancelled || !isCurrentVault()) return;
        setDraftAi(s);
        setAiSettings(s);
        setSelectedProfileId(s.active_chat_profile_id || s.profiles[0]?.id || "");
      })
      .catch(() => {
        if (!cancelled && isCurrentVault()) setAiLoadFailed(true);
      });
    vellumApi
      .mcpInfo()
      .then((info) => {
        if (!cancelled && isCurrentVault()) setMcpInfo(info);
      })
      .catch(() => {});
    vellumApi
      .pythonStatus()
      .then((status) => {
        if (!cancelled && isCurrentVault()) setPythonStatus(status);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [settingsOpen, settingsTab, vaultInfo?.root_path]);

  const activeProfile =
    draftAi?.profiles.find((p) => p.id === selectedProfileId) || draftAi?.profiles[0] || null;

  const protocol = activeProfile && protocols[activeProfile.protocol];
  const currentProfile = React.useRef(activeProfile);
  currentProfile.current = activeProfile;

  useEffect(() => {
    if (activeProfile) {
      setCustomHeaderText(
        Object.entries(activeProfile.custom_headers || {})
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n"),
      );
      setTestResult(null);
      setShowKey(false);
    }
  }, [activeProfile?.id]);

  const updateProfile = (patch: Partial<ProviderProfile>) => {
    setTestResult(null);
    if (!draftAi || !activeProfile) return;
    setDraftAi({
      ...draftAi,
      profiles: draftAi.profiles.map((p) => (p.id === activeProfile.id ? { ...p, ...patch } : p)),
    });
  };

  const addCustomProfile = () => {
    if (!draftAi) return;
    const id = `relay-${Date.now()}`;
    const newProfile: ProviderProfile = {
      id,
      name: "新建 API",
      preset: "relay",
      protocol: "openai_compatible",
      base_url: "",
      api_key: "",
      default_model: "gpt-4o-mini",
      models: ["gpt-4o-mini", "gpt-4o", "claude-3-7-sonnet-20250219", "deepseek-chat"],
      custom_headers: {},
      proxy_url: null,
      enabled: true,
    };
    setDraftAi({ ...draftAi, profiles: [...draftAi.profiles, newProfile] });
    setSelectedProfileId(id);
  };

  const deleteProfile = (id: string) => {
    if (!draftAi || draftAi.profiles.length <= 1) return;
    const next = draftAi.profiles.filter((p) => p.id !== id);
    setDraftAi({ ...draftAi, profiles: next });
    setSelectedProfileId(next[0].id);
  };

  const saveAiConfig = async () => {
    if (!draftAi || savingAi) return;
    setSavingAi(true);
    try {
      const saved = await vellumApi.saveAiSettings(draftAi);
      if (!isCurrentVault()) return;
      setDraftAi(saved);
      const profile = saved.profiles.find(p => p.id === activeProfile?.id);
      setCustomHeaderText(Object.entries(profile?.custom_headers ?? {}).map(([k, v]) => k + ": " + v).join("\n"));
      setAiSettings(saved);
      setShowKey(false);
      notify("API 配置已安全保存到本机", "success");
    } catch (e) {
      if (isCurrentVault()) notify(`保存失败: ${e}`, "error");
    } finally {
      if (isCurrentVault()) setSavingAi(false);
    }
  };

  const handleFetchModels = async () => {
    if (!activeProfile) return;
    setFetchingModels(true);
    try {
      const models = await vellumApi.aiFetchModels(activeProfile);
      if (!isCurrentVault() || currentProfile.current !== activeProfile) return;
      if (models.length > 0) {
        updateProfile({
          models,
          default_model: models.includes(activeProfile.default_model)
            ? activeProfile.default_model
            : models[0],
        });
        notify(`成功从接口拉取 ${models.length} 个可用模型`, "success");
      } else {
        notify("接口返回空模型列表，可手动输入模型 ID", "info");
      }
    } catch (e) {
      if (isCurrentVault()) notify(`拉取模型失败: ${e}`, "error");
    } finally {
      if (isCurrentVault()) setFetchingModels(false);
    }
  };

  const handleTestConnection = async () => {
    if (!activeProfile) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await vellumApi.aiTestConnection(activeProfile);
      if (!isCurrentVault() || currentProfile.current !== activeProfile) return;
      setTestResult(res);
      notify(
        res.ok ? `连接成功 (${res.latency_ms}ms)` : `连接失败: ${res.error}`,
        res.ok ? "success" : "error",
      );
    } catch (e) {
      if (isCurrentVault()) notify(String(e), "error");
    } finally {
      if (isCurrentVault()) setTesting(false);
    }
  };

  const copyTimer = React.useRef<number>();
  React.useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (!isCurrentVault()) return;
      window.clearTimeout(copyTimer.current);
      setCopiedIde(id);
      copyTimer.current = window.setTimeout(() => setCopiedIde(null), 1800);
    } catch {
      if (isCurrentVault()) notify("无法访问剪贴板，请选中内容手动复制", "error");
    }
  };

  const handleMcpSelfCheck = async () => {
    try {
      setMcpPingResult("正在检验本机 MCP…");
      const rpc = async (method: string, params?: Record<string, unknown>) => {
        if (!isCurrentVault()) throw Error("知识库已切换");
        const r = (await vellumApi.mcpRpc(method, params)) as {
          result?: {
            protocolVersion?: string;
            tools?: { annotations?: { readOnlyHint?: boolean } }[];
            resourceTemplates?: { uriTemplate: string }[];
            isError?: boolean;
            content?: { text: string }[];
          };
          error?: { message: string };
        };
        if (!r?.result || r.error || r.result.isError)
          throw Error(r?.error?.message || r?.result?.content?.[0]?.text || method);
        return r.result;
      };
      for (const protocolVersion of ["2025-06-18", "2025-03-26", "2024-11-05"]) {
        const init = await rpc("initialize", {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "vellum-check", version: "1" },
        });
        if (init.protocolVersion !== protocolVersion) throw Error("版本协商失败 " + protocolVersion);
      }
      const tools = (await rpc("tools/list")).tools || [];
      const readonly = tools.filter((t) => t.annotations?.readOnlyHint).length;
      if (!readonly || tools.some((t) => typeof t.annotations?.readOnlyHint !== "boolean"))
        throw Error("工具安全标注缺失");
      const templates = (await rpc("resources/templates/list")).resourceTemplates || [];
      if (
        !["note", "database"].every((k) =>
          templates.some((t) => t.uriTemplate === "vellum://" + k + "/{path}"),
        )
      )
        throw Error("资源模板缺失");
      const search = await rpc("tools/call", {
        name: "search_notes",
        arguments: { query: "Vellum", limit: 1 },
      });
      if (!Array.isArray(JSON.parse(search.content?.[0].text || "null"))) throw Error("搜索结果异常");
      if (!isCurrentVault()) return;
      setMcpPingResult(
        "✅ 三版协议协商通过 · 2025-06-18 · " +
          tools.length +
          " 个工具 · " +
          readonly +
          " 个只读 · " +
          templates.length +
          " 个资源模板 · search_notes 成功",
      );
    } catch (e) {
      if (isCurrentVault()) setMcpPingResult(`❌ MCP 自检异常：${e}`);
    }
  };

  const selectedIde = mcpInfo?.clients.find((c) => c.id === selectedIdeId) || mcpInfo?.clients[0];
  const snippet = transport === "http" ? selectedIde?.http_snippet : selectedIde?.snippet;
  const serverFields = !mcpInfo ? [] : [
    ["服务名", "vellum"],
    ...(transport === "stdio"
      ? [["命令", mcpInfo.binary_path], ["参数 1", "--vault"], ["参数 2", mcpInfo.vault_path]]
      : [["URL", mcpInfo.http_endpoint]]),
  ];
  const cli = transport === "http" ? selectedIde?.http_command : selectedIde?.command;

  return (
    <Backdrop className="vellum-modal-backdrop" onClick={() => setSettingsOpen(false)}>
      <ModalPanel
        className="vellum-modal"
        style={{ maxWidth: 920, height: "82vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 15 }}>
            工作空间设置
          </div>
          <button className="vellum-icon-btn" onClick={() => setSettingsOpen(false)}>
            <X size={16} />
          </button>
        </div>

        <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
          {/* Left Settings Nav */}
          <div
            style={{
              width: 196,
              background: "var(--bg-sidebar)",
              borderRight: "1px solid var(--border-subtle)",
              padding: 10,
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            {[
              { id: "ai", label: "AI 接口", icon: <KeyRound size={14} /> },
              { id: "mcp", label: "MCP 连接", icon: <Terminal size={14} /> },
              { id: "plugins", label: "核心与第三方插件", icon: <Plug size={14} /> },
              { id: "appearance", label: "外观与 CSS 片段", icon: <Palette size={14} /> },
              { id: "general", label: "知识库与索引", icon: <FolderOpen size={14} /> },
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id as typeof tab)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: "var(--radius-sm)",
                  border: "none",
                  background: tab === item.id ? "var(--accent-soft)" : "transparent",
                  color: tab === item.id ? "var(--accent)" : "var(--text-secondary)",
                  fontWeight: tab === item.id ? 600 : 400,
                  fontSize: 13,
                  textAlign: "left",
                }}
              >
                {item.icon} {item.label}
              </button>
            ))}
          </div>

          {/* Right Settings Content */}
          <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 20 }}>
            {tab === "ai" && !draftAi && (
              <div role="status" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                {aiLoadFailed ? "未能读取 API 配置，请重新打开设置。" : "正在读取 API 配置…"}
              </div>
            )}
            {tab === "ai" && draftAi && (
              <fieldset disabled={savingAi} style={{ margin: 0, padding: 0, minWidth: 0, border: 0, display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>API 设置</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      支持自定义 API，密钥仅保存在本机，不写入笔记库。
                    </div>
                  </div>
                  <button className="vellum-pill-btn primary" disabled={fetchingModels || testing} onClick={() => void saveAiConfig()}>
                    <Save size={13} /> 保存全部配置
                  </button>
                </div>

                {/* Profile Selector Strip */}
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {draftAi.profiles.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setSelectedProfileId(p.id)}
                      className={`vellum-pill-btn ${activeProfile?.id === p.id ? "primary" : ""}`}
                    >
                      {p.name}
                      {p.api_key && (
                        <span style={{ width: 6, height: 6, borderRadius: 99, background: "#34d399" }} />
                      )}
                    </button>
                  ))}
                  <button className="vellum-pill-btn" onClick={addCustomProfile}>
                    <Plus size={12} /> 添加 API
                  </button>
                </div>

                {activeProfile && protocol && (
                  <div
                    style={{
                      padding: 16,
                      borderRadius: "var(--radius-md)",
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-sidebar)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))", gap: 10 }}>
                      <div>
                        <label
                          style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                        >
                          配置名称
                        </label>
                        <input
                          className="vellum-input"
                          value={activeProfile.name}
                          onChange={(e) => updateProfile({ name: e.target.value })}
                        />
                      </div>
                      <div>
                        <label
                          style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                        >
                          接口协议
                        </label>
                        <select
                          aria-label="接口协议"
                          className="vellum-input"
                          value={activeProfile.protocol}
                          onChange={(e) => updateProfile({ protocol: e.target.value as ProviderProtocol })}
                        >
                          {Object.entries(protocols).map(([value, item]) => (
                            <option key={value} value={value}>{item.name}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label
                        style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                      >
                        接口地址（Base URL）
                      </label>
                      <input
                        className="vellum-input"
                        style={{ fontFamily: "var(--font-mono)" }}
                        value={activeProfile.base_url}
                        onChange={(e) => updateProfile({ base_url: e.target.value })}
                        aria-label="接口地址"
                        placeholder={protocol.example}
                      />
                      <div aria-live="polite" style={{ marginTop: 6, color: "var(--text-secondary)", fontSize: 11.5, lineHeight: 1.65, overflowWrap: "anywhere" }}>
                        <div>对话　<code>POST {protocol.chat}</code></div>
                        {protocol.stream && <div>流式　<code>POST {protocol.stream}</code></div>}
                        <div>模型　<code>GET {protocol.models}</code></div>
                      </div>
                    </div>

                    <div>
                      <label
                        style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                      >
                        API Key{activeProfile.protocol === "ollama" && "（本地可留空）"}
                      </label>
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          className="vellum-input"
                          type={
                            activeProfile.api_key.includes("••••") || showKey ? "text" : "password"
                          }
                          readOnly={activeProfile.api_key.includes("••••")}
                          style={{
                            fontFamily: "var(--font-mono)",
                            opacity: activeProfile.api_key.includes("••••") ? 0.85 : 1,
                          }}
                          value={activeProfile.api_key}
                          onChange={(e) => updateProfile({ api_key: e.target.value })}
                          placeholder="sk-..."
                        />
                        {activeProfile.api_key.includes("••••") ? (
                          <button
                            type="button"
                            className="vellum-pill-btn"
                            onClick={() => {
                              updateProfile({ api_key: "" });
                              setShowKey(false);
                            }}
                            title="清除当前占位并输入新密钥"
                          >
                            更换/清除
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="vellum-pill-btn"
                            onClick={() => setShowKey((v) => !v)}
                            title="显示/隐藏密钥"
                          >
                            {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        )}
                      </div>
                      {activeProfile.api_key.includes("••••") && (
                        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                          已保留本机密钥。切换协议或服务地址时，请重新输入密钥。
                        </div>
                      )}
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr auto",
                        gap: 8,
                        alignItems: "end",
                      }}
                    >
                      <div>
                        <label
                          style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                        >
                          模型 ID
                        </label>
                        <input
                          className="vellum-input"
                          list="vellum-model-datalist"
                          style={{ fontFamily: "var(--font-mono)" }}
                          value={activeProfile.default_model}
                          onChange={(e) => updateProfile({ default_model: e.target.value })}
                        />
                        <datalist id="vellum-model-datalist">
                          {activeProfile.models.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                      </div>
                      <button
                        disabled={fetchingModels}
                        className="vellum-pill-btn"
                        onClick={() => void handleFetchModels()}
                      >
                        <RefreshCw size={12} /> {fetchingModels ? "拉取中..." : "一键拉取模型列表"}
                      </button>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))", gap: 10 }}>
                      <div>
                        <label
                          style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                        >
                          可选网络代理 (HTTP / SOCKS5)
                        </label>
                        <input
                          className="vellum-input"
                          style={{ fontFamily: "var(--font-mono)" }}
                          value={activeProfile.proxy_url || ""}
                          onChange={(e) => updateProfile({ proxy_url: e.target.value || null })}
                          placeholder="例如 http://127.0.0.1:7890"
                        />
                      </div>
                      <div>
                        <label
                          style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                        >
                          自定义请求头（每行一个）
                        </label>
                        <textarea
                          className="vellum-input"
                          rows={2}
                          style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}
                          value={customHeaderText}
                          onChange={(e) => {
                            setCustomHeaderText(e.target.value);
                            updateProfile({ custom_headers: parseHeaders(e.target.value) });
                          }}
                          placeholder="X-Title: Vellum"
                        />
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <button
                        disabled={testing}
                        className="vellum-pill-btn"
                        onClick={() => void handleTestConnection()}
                      >
                        <Wifi size={13} /> {testing ? "测试连通性..." : "一键测试连通性与延迟"}
                      </button>
                      <button
                        className="vellum-pill-btn"
                        onClick={() =>
                          setDraftAi({
                            ...draftAi,
                            active_chat_profile_id: activeProfile.id,
                            active_inline_profile_id: activeProfile.id,
                          })
                        }
                      >
                        <CheckCircle2 size={13} /> 设为默认对话与 /ai 模型
                      </button>
                      {draftAi.profiles.length > 1 && (
                        <button
                          className="vellum-pill-btn danger"
                          style={{ marginLeft: "auto" }}
                          onClick={() => deleteProfile(activeProfile.id)}
                        >
                          <Trash2 size={12} /> 删除此配置
                        </button>
                      )}
                    </div>

                    {testResult && (
                      <div
                        style={{
                          padding: 10,
                          borderRadius: "var(--radius-sm)",
                          background: testResult.ok ? "var(--success-soft)" : "var(--danger-soft)",
                          color: testResult.ok ? "var(--success)" : "var(--danger)",
                          fontSize: 12,
                        }}
                      >
                        {testResult.ok
                          ? `✅ 连通成功！模型：${testResult.model_used} · 延迟：${testResult.latency_ms}ms · 回复：${testResult.reply_preview}`
                          : `❌ 连接失败 (${testResult.latency_ms}ms)：${testResult.error}`}
                      </div>
                    )}
                  </div>
                )}
              </fieldset>
            )}

            {/* TAB 2: MCP CODING IDE ADAPTER HUB */}
            {tab === "mcp" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>连接 AI 客户端</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      接入后，客户端可以读取和修改笔记。请只连接信任的客户端，并保留操作确认。
                    </div>
                  </div>
                  <button className="vellum-pill-btn primary" onClick={() => void handleMcpSelfCheck()}>
                    <Cpu size={13} /> 实时自检 MCP
                  </button>
                </div>

                {mcpPingResult && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: "var(--radius-sm)",
                      background: mcpPingResult.startsWith("✅")
                        ? "var(--success-soft)"
                        : "var(--danger-soft)",
                      fontSize: 12,
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {mcpPingResult}
                  </div>
                )}

                {mcpInfo && (
                  <>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                      <label htmlFor="mcp-client" style={{ fontSize: 12, fontWeight: 600 }}>MCP 客户端</label>
                      <select id="mcp-client" className="vellum-input"
                        style={{ flex: "1 1 190px", minWidth: 0 }}
                        value={selectedIde?.id}
                        onChange={e => {
                          const client = mcpInfo.clients.find(c => c.id === e.target.value);
                          if (!client) return;
                          setSelectedIdeId(client.id);
                          setTransport(client.snippet ? "stdio" : "http");
                          setCopiedIde(null);
                        }}>
                        {mcpInfo.clients.map(c => (
                          <option key={c.id} value={c.id}>{c.id === "streamable-http" ? "通用 HTTP" : c.name}</option>
                        ))}
                      </select>
                    </div>

                    {selectedIde && (
                      <div
                        style={{
                          border: "1px solid var(--border-subtle)",
                          borderRadius: "var(--radius-md)",
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            padding: "8px 12px",
                            flexWrap: "wrap",
                            gap: 8,
                            overflowWrap: "anywhere",
                            background: "var(--bg-sidebar)",
                            borderBottom: "1px solid var(--border-subtle)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            fontSize: 12,
                          }}
                        >
                          <span>
                            <strong>{selectedIde.name}</strong> · {selectedIde.config_path_hint}
                          </span>
                          <button
                            className="vellum-pill-btn"
                            onClick={() => void handleCopy(snippet || "", selectedIde.id)}
                          >
                            {copiedIde === selectedIde.id ? (
                              <Check size={12} className="icon-pop" />
                            ) : (
                              <Copy size={12} />
                            )}
                            {copiedIde === selectedIde.id ? "已复制" : "复制 " + selectedIde.format.toUpperCase()}
                          </button>
                        </div>
                        <div style={{ padding: 12, display: "flex", flexWrap: "wrap", gap: 8 }}>
                          {(["stdio", "http"] as const).map(
                            (mode) =>
                              (mode === "stdio" ? selectedIde.snippet : selectedIde.http_snippet) && (
                                <button
                                  key={mode}
                                  className={"vellum-pill-btn " + (mode === transport ? "primary" : "")}
                                  aria-pressed={mode === transport}
                                  onClick={() => {
                                    setTransport(mode);
                                    setCopiedIde(null);
                                  }}
                                >
                                  {mode === "stdio" ? "Stdio" : "Streamable HTTP"}
                                </button>
                              ),
                          )}
                        </div>
                        <div style={{ padding: "0 12px 10px", fontSize: 12, lineHeight: 1.65, overflowWrap: "anywhere" }}>
                          {transport === "http"
                            ? "请先运行 vellum-server，确认其端口和当前笔记库。启用令牌时，请在客户端另配 X-Vellum-Token。"
                            : "使用本地程序，固定连接 " + mcpInfo.vault_path}
                          <div style={{ color: "var(--text-secondary)" }}>{selectedIde.notes}</div>
                        </div>
                        {selectedIde.id === "deepseek-harness" && (
                          <div style={{ display: "grid", gap: 6, padding: "0 12px 12px" }}>
                            {serverFields.map(([label, value]) => (
                              <div key={label} style={{ display: "grid", gridTemplateColumns: "50px minmax(0,1fr) auto", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <span>{label}</span>
                                <code style={{ userSelect: "text", overflowWrap: "anywhere" }}>{value}</code>
                                <button className="vellum-icon-btn" aria-label={"复制" + label} title={"复制" + label}
                                  onClick={() => void handleCopy(value, label)}>
                                  {copiedIde === label ? <Check size={13} /> : <Copy size={13} />}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        {cli && (
                          <div style={{ padding: 12, overflowWrap: "anywhere" }}>
                            <code>{cli}</code>{" "}
                            <button
                              className="vellum-pill-btn"
                              onClick={() => void handleCopy(cli, "cli")}
                            >
                              {copiedIde === "cli" ? "已复制" : "复制命令"}
                            </button>
                          </div>
                        )}
                        <pre
                          style={{
                            margin: 0,
                            padding: 14,
                            background: "var(--bg-code)",
                            fontFamily: "var(--font-mono)",
                            fontSize: 12,
                            whiteSpace: "pre-wrap",
                            overflowWrap: "anywhere",
                            userSelect: "text",
                            lineHeight: 1.55,
                          }}
                        >
                          {snippet}
                        </pre>
                        <div style={{ padding: "10px 12px", fontSize: 12, color: "var(--text-secondary)" }}>
                          保存后，在客户端试问「用 Vellum 搜索一篇笔记，只返回标题」。
                          自检只验证 Vellum 本机服务。
                        </div>
                      </div>
                    )}

                    {/* Exposed MCP Tools Summary */}
                    <div>
                      <div className="vellum-section-label" style={{ paddingLeft: 0 }}>
                        可用工具（{mcpInfo.tools_count}）
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                        {mcpInfo.tools.map((tool) => (
                          <div
                            key={tool.name}
                            style={{
                              padding: "8px 10px",
                              borderRadius: "var(--radius-sm)",
                              border: "1px solid var(--border-subtle)",
                              background: "var(--bg-app)",
                              fontSize: 12,
                            }}
                          >
                            <code style={{ color: "var(--accent)", fontWeight: 600 }}>{tool.name}</code>{" "}
                            <small>{tool.annotations?.readOnlyHint ? "只读" : "可写入"}</small>
                            <div style={{ color: "var(--text-muted)", fontSize: 11, marginTop: 3 }}>
                              {tool.description}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 3: CORE & EXTERNAL PLUGINS */}
            {tab === "plugins" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
                    内置核心插件（按需开关）
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {CORE_PLUGINS.map((p) => (
                      <div
                        key={p.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "10px 12px",
                          borderRadius: "var(--radius-md)",
                          border: "1px solid var(--border-subtle)",
                          background: "var(--bg-sidebar)",
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>
                            {locale === "zh" ? p.nameZh : p.nameEn}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {locale === "zh" ? p.descZh : p.descEn}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={Boolean(corePlugins[p.id])}
                          onChange={(e) => toggleCorePlugin(p.id, e.target.checked)}
                          style={{ width: 16, height: 16, accentColor: "var(--accent)" }}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
                    外部 JS/TS 插件 (`.vellum/plugins/`)
                  </div>
                  {externalPlugins.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      暂无外部插件。在 Vault 的 `.vellum/plugins/&lt;id&gt;/manifest.json`
                      放置插件即可自动加载。
                    </div>
                  ) : (
                    externalPlugins.map((pl) => (
                      <div
                        key={pl.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "10px 12px",
                          borderRadius: "var(--radius-md)",
                          border: "1px solid var(--border-subtle)",
                          marginBottom: 6,
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>
                            {pl.name} <span className="vellum-badge badge-gray">v{pl.version}</span>
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {pl.description}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={pl.enabled}
                          onChange={async (e) => {
                            await vellumApi.togglePlugin(pl.id, e.target.checked);
                            await refreshPluginsAndCss();
                            notify(`插件「${pl.name}」已${e.target.checked ? "启用" : "停用"}`, "info");
                          }}
                          style={{ width: 16, height: 16, accentColor: "var(--accent)" }}
                        />
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: APPEARANCE & CSS SNIPPETS */}
            {tab === "appearance" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ display: "flex", gap: 16 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>界面主题</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className={`vellum-pill-btn ${theme === "light" ? "primary" : ""}`}
                        onClick={() => setTheme("light")}
                      >
                        浅色模式
                      </button>
                      <button
                        className={`vellum-pill-btn ${theme === "dark" ? "primary" : ""}`}
                        onClick={() => setTheme("dark")}
                      >
                        深色模式
                      </button>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>界面语言 (i18n)</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className={`vellum-pill-btn ${locale === "zh" ? "primary" : ""}`}
                        onClick={() => setLocale("zh")}
                      >
                        简体中文
                      </button>
                      <button
                        className={`vellum-pill-btn ${locale === "en" ? "primary" : ""}`}
                        onClick={() => setLocale("en")}
                      >
                        English
                      </button>
                    </div>
                  </div>
                </div>

                {customThemes.length > 0 && (
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                      自定义主题 (`.vellum/themes/`)
                    </div>
                    <select
                      className="vellum-input"
                      value={activeCustomThemeId || ""}
                      onChange={(e) => setActiveCustomThemeId(e.target.value || null)}
                    >
                      <option value="">默认 Linear/Notion 极简主题</option>
                      {customThemes.map((th) => (
                        <option key={th.id} value={th.id}>
                          {th.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                    CSS 代码片段热重载 (`.vellum/snippets/`)
                  </div>
                  {snippets.map((sn) => (
                    <div
                      key={sn.name}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "8px 10px",
                        border: "1px solid var(--border-subtle)",
                        borderRadius: "var(--radius-sm)",
                        marginBottom: 6,
                      }}
                    >
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5 }}>
                        {sn.name}.css
                      </span>
                      <input
                        type="checkbox"
                        checked={sn.enabled}
                        onChange={async (e) => {
                          await vellumApi.saveSnippet(sn.name, sn.content, e.target.checked);
                          await refreshPluginsAndCss();
                        }}
                      />
                    </div>
                  ))}
                  <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                    <input
                      className="vellum-input"
                      placeholder="新建 CSS 片段名称（如 custom-font）"
                      value={snippetName}
                      onChange={(e) => setSnippetName(e.target.value)}
                    />
                    <textarea
                      className="vellum-input"
                      rows={4}
                      style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
                      placeholder=".vellum-editor-prose h1 { color: var(--accent); }"
                      value={snippetCss}
                      onChange={(e) => setSnippetCss(e.target.value)}
                    />
                    <button
                      className="vellum-pill-btn primary"
                      style={{ alignSelf: "flex-start" }}
                      onClick={async () => {
                        if (!snippetName.trim()) return;
                        await vellumApi.saveSnippet(snippetName.trim(), snippetCss, true);
                        await refreshPluginsAndCss();
                        setSnippetName("");
                        setSnippetCss("");
                        notify("CSS 代码片段已保存并热加载", "success");
                      }}
                    >
                      保存并启用 CSS 片段
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: GENERAL, VAULT SWITCHER & PYTHON HEALTH DOCTOR */}
            {tab === "general" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
                    本地 Vault 目录切换（完全兼容现有 Obsidian Vault）
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
                    填入任意包含 `.md` 文件的本机文件夹路径，Vellum 会自动建立 SQLite
                    派生索引而绝不破坏原始文件。
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="vellum-input"
                      style={{ fontFamily: "var(--font-mono)" }}
                      value={vaultPathInput}
                      disabled={switching}
                      onChange={(e) => setVaultPathInput(e.target.value)}
                    />
                    <button
                      className="vellum-pill-btn primary"
                      style={{ whiteSpace: "nowrap" }}
                      disabled={switching || !vaultPathInput.trim()}
                      onClick={async () => {
                        if (switching || !vaultPathInput.trim()) return;
                        setSwitching(true);
                        try {
                          await flushPages(
                            useWorkspaceStore.getState().vaultInfo?.root_path || "",
                            true,
                          );
                          const nextVault = await vellumApi.switchVault(vaultPathInput.trim());
                          await refreshVault(nextVault);
                          notify("已切换本地 Vault 并完成索引重建", "success");
                        } catch (e) {
                          notify(`切换失败: ${e}`, "error");
                        } finally {
                          setSwitching(false);
                        }
                      }}
                    >
                      {switching ? "正在切换…" : "切换 Vault"}
                    </button>
                  </div>
                </div>

                {/* Python Polyglot Vault Health Doctor */}
                <div
                  style={{
                    padding: 16,
                    borderRadius: "var(--radius-md)",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-sidebar)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontWeight: 700,
                          fontSize: 14,
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <Activity size={15} style={{ color: "var(--accent)" }} />
                        知识库健康体检医生（
                        {pythonStatus === null
                          ? "正在检测 Python 扩展…"
                          : pythonStatus.available && pythonStatus.script_found
                            ? `${pythonStatus.version || "Python 3"} 已就绪`
                            : "未检测到 Python 3 · 可选扩展未启用"}
                        ）
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        一键扫描全库断链、孤立页面、未引用图片附件、重名笔记与核心知识枢纽排名
                      </div>
                      {pythonStatus && (!pythonStatus.available || !pythonStatus.script_found) && (
                        <div
                          role="status"
                          style={{
                            marginTop: 6,
                            fontSize: 11.5,
                            color: "var(--text-secondary)",
                            lineHeight: 1.55,
                          }}
                        >
                          {pythonStatus.message}
                        </div>
                      )}
                    </div>
                    <button
                      disabled={
                        healthLoading ||
                        Boolean(pythonStatus && (!pythonStatus.available || !pythonStatus.script_found))
                      }
                      className="vellum-pill-btn primary"
                      onClick={async () => {
                        setHealthLoading(true);
                        try {
                          const r = await vellumApi.vaultHealth();
                          if (isCurrentVault()) setHealthReport(r);
                        } catch (e) {
                          if (isCurrentVault()) notify(`体检失败: ${e}`, "error");
                        } finally {
                          if (isCurrentVault()) setHealthLoading(false);
                        }
                      }}
                    >
                      <Activity size={13} /> {healthLoading ? "体检中..." : "一键体检"}
                    </button>
                  </div>

                  {healthReport && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
                        {[
                          {
                            label: "健康评分",
                            value: `${healthReport.health_score} / 100`,
                            color: "var(--success)",
                          },
                          {
                            label: "笔记 / 数据库",
                            value: `${healthReport.summary.total_notes} / ${healthReport.summary.total_databases}`,
                            color: "var(--text-primary)",
                          },
                          {
                            label: "总字数",
                            value: `${healthReport.summary.total_words}`,
                            color: "var(--accent)",
                          },
                          {
                            label: "断链 / 孤立页",
                            value: `${healthReport.summary.broken_links_count} / ${healthReport.summary.orphan_notes_count}`,
                            color:
                              healthReport.summary.broken_links_count > 0
                                ? "var(--warning)"
                                : "var(--success)",
                          },
                        ].map((stat) => (
                          <div
                            key={stat.label}
                            style={{
                              padding: 10,
                              borderRadius: "var(--radius-sm)",
                              background: "var(--bg-app)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{stat.label}</div>
                            <div
                              style={{ fontSize: 17, fontWeight: 700, color: stat.color, marginTop: 2 }}
                            >
                              {stat.value}
                            </div>
                          </div>
                        ))}
                      </div>

                      {healthReport.broken_links.length > 0 && (
                        <div style={{ fontSize: 12 }}>
                          <div style={{ fontWeight: 600, color: "var(--warning)", marginBottom: 4 }}>
                            检测到 {healthReport.broken_links.length} 处未解析双链：
                          </div>
                          {healthReport.broken_links.slice(0, 6).map((bl, idx) => (
                            <div
                              key={idx}
                              style={{
                                color: "var(--text-secondary)",
                                fontFamily: "var(--font-mono)",
                                fontSize: 11.5,
                              }}
                            >
                              {bl.source}:{bl.line} → [[{bl.target}]]
                            </div>
                          ))}
                        </div>
                      )}

                      {healthReport.top_hubs.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            核心知识枢纽：
                          </span>
                          {healthReport.top_hubs.slice(0, 5).map((h) => (
                            <span key={h.target} className="vellum-badge badge-purple">
                              {h.target} ({h.inbound_links} 入链)
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </ModalPanel>
    </Backdrop>
  );
};
