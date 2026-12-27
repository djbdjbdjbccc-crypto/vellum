import type {
  AiSettings,
  BacklinksPanelData,
  BatchConvertItemResult,
  CanvasDocument,
  ChatRequest,
  ChatResponse,
  ConnectionTestResult,
  CssSnippet,
  DatabaseConfig,
  ColumnDef,
  DatabaseQueryResponse,
  DatabaseRow,
  ExportRequest,
  ExportResponse,
  GitCommitEntry,
  GitStatusInfo,
  GitSyncOutput,
  GraphData,
  ImportRequest,
  ImportResponse,
  IndexedTask,
  InlineAiRequest,
  McpIntegrationInfo,
  NoteDocument,
  PluginManifest,
  ProviderProfile,
  PythonRuntimeStatus,
  RagCitation,
  RenameResult,
  SearchHit,
  SnapshotDiff,
  SnapshotMeta,
  TagCount,
  ThemeFile,
  TrashEntry,
  VaultHealthReport,
  VaultInfo,
  VaultTreeNode,
} from "../types/vellum";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

const API_BASE = "";

let cachedSessionToken: string | null = null;
let sessionInFlight: Promise<string | null> | null = null;

async function ensureSessionToken(forceRefresh = false): Promise<string | null> {
  if (isTauriEnv()) return null;
  if (!forceRefresh && cachedSessionToken) return cachedSessionToken;
  if (!forceRefresh && sessionInFlight) return sessionInFlight;
  sessionInFlight = fetch(`${API_BASE}/api/session`, { credentials: "same-origin" })
    .then(async (resp) => {
      if (!resp.ok) return null;
      const data = (await resp.json()) as { token?: string };
      cachedSessionToken = typeof data.token === "string" && data.token ? data.token : null;
      return cachedSessionToken;
    })
    .catch(() => null)
    .finally(() => {
      sessionInFlight = null;
    });
  return sessionInFlight;
}

function authHeaders(token: string | null, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (token) headers["X-Vellum-Token"] = token;
  return headers;
}

async function httpGet<T>(url: string, retried = false): Promise<T> {
  const token = await ensureSessionToken(retried);
  const resp = await fetch(`${API_BASE}${url}`, {
    credentials: "same-origin",
    headers: authHeaders(token),
  });
  if (resp.status === 403 && !retried) {
    const clone = await resp.clone().json().catch(() => null);
    if (typeof clone?.error === "string" && clone.error.includes("会话令牌")) {
      cachedSessionToken = null;
      return httpGet<T>(url, true);
    }
  }
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data?.error || `HTTP ${resp.status}`);
  }
  return data as T;
}

async function httpPost<T>(url: string, body?: unknown, retried = false): Promise<T> {
  const token = await ensureSessionToken(retried);
  const resp = await fetch(`${API_BASE}${url}`, {
    method: "POST",
    credentials: "same-origin",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: body === undefined ? "{}" : JSON.stringify(body),
  });
  if (resp.status === 403 && !retried) {
    const clone = await resp.clone().json().catch(() => null);
    if (typeof clone?.error === "string" && clone.error.includes("会话令牌")) {
      cachedSessionToken = null;
      return httpPost<T>(url, body, true);
    }
  }
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data?.error || `HTTP ${resp.status}`);
  }
  return data as T;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/**
 * Unified backend API client — seamlessly dispatches to Tauri v2 native IPC inside the desktop app
 * or to the local Rust Axum HTTP/SSE server during browser preview.
 */
export const vellumApi = {
  study<T>(root: string, action: Record<string, unknown>): Promise<T> {
    const req = { ...action, root };
    return isTauriEnv() ? tauriInvoke("cmd_study", { req }) : httpPost("/api/study", req);
  },
  // ─── Vault ──────────────────────────────────────────────────────────
  vaultInfo(): Promise<VaultInfo> {
    return isTauriEnv() ? tauriInvoke("cmd_vault_info") : httpGet("/api/vault/info");
  },
  switchVault(path: string): Promise<VaultInfo> {
    return isTauriEnv()
      ? tauriInvoke("cmd_switch_vault", { path })
      : httpPost("/api/vault/switch", { path });
  },
  getTree(): Promise<VaultTreeNode[]> {
    return isTauriEnv() ? tauriInvoke("cmd_get_tree") : httpGet("/api/vault/tree");
  },

  // ─── Notes ──────────────────────────────────────────────────────────
  readNote(path: string): Promise<NoteDocument> {
    return isTauriEnv()
      ? tauriInvoke("cmd_read_note", { path })
      : httpGet(`/api/notes/read?path=${encodeURIComponent(path)}`);
  },
  saveNote(
    path: string,
    body: string,
    properties?: Record<string, unknown> | null,
    rawOverride?: string | null,
    baseRaw?: string, vaultRoot?: string
  ): Promise<NoteDocument> {
    return isTauriEnv()
      ? tauriInvoke("cmd_save_note", {
          path,
          body,
          properties: properties ?? null,
          rawOverride: rawOverride ?? null, baseRaw, vaultRoot,
        })
      : httpPost("/api/notes/save", {
          path,
          body,
          properties: properties ?? null,
          raw_override: rawOverride ?? null, base_raw: baseRaw, vault_root: vaultRoot,
        });
  },
  createNote(
    folder: string | null,
    title: string,
    body?: string | null,
    properties?: Record<string, unknown> | null
  ): Promise<NoteDocument> {
    return isTauriEnv()
      ? tauriInvoke("cmd_create_note", {
          folder,
          title,
          body: body ?? null,
          properties: properties ?? null,
        })
      : httpPost("/api/notes/create", {
          folder,
          title,
          body: body ?? null,
          properties: properties ?? null,
        });
  },
  createFolder(path: string): Promise<{ path: string }> {
    return isTauriEnv()
      ? tauriInvoke<string>("cmd_create_folder", { path }).then((p) => ({ path: p }))
      : httpPost("/api/notes/folder", { path });
  },
  renameNote(oldPath: string, newName: string): Promise<RenameResult> {
    return isTauriEnv()
      ? tauriInvoke("cmd_rename_note", { oldPath, newName })
      : httpPost("/api/notes/rename", { old_path: oldPath, new_name: newName });
  },
  nestPage(sourcePath: string, targetPath: string): Promise<RenameResult> {
    return isTauriEnv()
      ? tauriInvoke("cmd_nest_page", { sourcePath, targetPath })
      : httpPost("/api/notes/nest", { source_path: sourcePath, target_path: targetPath });
  },
  moveToTrash(path: string): Promise<TrashEntry> {
    return isTauriEnv()
      ? tauriInvoke("cmd_move_to_trash", { path })
      : httpPost("/api/notes/trash", { path });
  },
  listTrash(): Promise<TrashEntry[]> {
    return isTauriEnv() ? tauriInvoke("cmd_list_trash") : httpGet("/api/trash/list");
  },
  restoreTrash(id: string): Promise<{ path: string }> {
    return isTauriEnv()
      ? tauriInvoke<string>("cmd_restore_trash", { id }).then((p) => ({ path: p }))
      : httpPost("/api/trash/restore", { id });
  },
  openDailyNote(date?: string | null): Promise<NoteDocument> {
    return isTauriEnv()
      ? tauriInvoke("cmd_open_daily_note", { date: date ?? null })
      : httpPost("/api/notes/daily", { date: date ?? null });
  },
  listTemplates(): Promise<[string, string][]> {
    return isTauriEnv() ? tauriInvoke("cmd_list_templates") : httpGet("/api/templates/list");
  },
  async readAsset(path: string, retried = false): Promise<ArrayBuffer> {
    if (isTauriEnv()) return tauriInvoke<ArrayBuffer>("cmd_read_asset", { path });
    const token = await ensureSessionToken(retried);
    const response = await fetch("/api/" + path.split("/").map(encodeURIComponent).join("/"), {
      credentials: "same-origin",
      headers: authHeaders(token),
    });
    if (response.status === 403 && !retried) {
      cachedSessionToken = null;
      return this.readAsset(path, true);
    }
    if (!response.ok) throw Error("无法读取附件 " + path);
    return response.arrayBuffer();
  },
  saveAsset(filename: string, dataBase64: string): Promise<{ path: string }> {
    return isTauriEnv()
      ? tauriInvoke<string>("cmd_save_asset", { filename, dataBase64 }).then((p) => ({ path: p }))
      : httpPost("/api/assets/upload", { filename, data_base64: dataBase64 });
  },

  // ─── Search, Backlinks, Graph, Tags, Tasks ──────────────────────────
  search(q: string, limit = 30): Promise<SearchHit[]> {
    return isTauriEnv()
      ? tauriInvoke("cmd_search", { query: q, limit })
      : httpGet(`/api/search?q=${encodeURIComponent(q)}&limit=${limit}`);
  },
  resolveLink(target: string): Promise<string | null> {
    return isTauriEnv()
      ? tauriInvoke("cmd_resolve_link", { target })
      : httpGet<{ path: string | null }>(
          `/api/links/resolve?target=${encodeURIComponent(target)}`
        ).then((r) => r.path);
  },
  getBacklinks(path: string): Promise<BacklinksPanelData> {
    return isTauriEnv()
      ? tauriInvoke("cmd_get_backlinks", { path })
      : httpGet(`/api/backlinks?path=${encodeURIComponent(path)}`);
  },
  getGlobalGraph(includeOrphans = true): Promise<GraphData> {
    return isTauriEnv()
      ? tauriInvoke("cmd_get_global_graph", { includeOrphans })
      : httpGet(`/api/graph/global?orphans=${includeOrphans}`);
  },
  getLocalGraph(path: string, depth = 2): Promise<GraphData> {
    return isTauriEnv()
      ? tauriInvoke("cmd_get_local_graph", { path, depth })
      : httpGet(`/api/graph/local?path=${encodeURIComponent(path)}&depth=${depth}`);
  },
  listTags(): Promise<TagCount[]> {
    return isTauriEnv() ? tauriInvoke("cmd_list_tags") : httpGet("/api/tags");
  },
  listTasks(onlyOpen = false): Promise<IndexedTask[]> {
    return isTauriEnv()
      ? tauriInvoke("cmd_list_tasks", { onlyOpen })
      : httpGet(`/api/tasks?open_only=${onlyOpen}`);
  },

  // ─── Canvas ─────────────────────────────────────────────────────────
  readCanvas(path: string): Promise<CanvasDocument> {
    return isTauriEnv()
      ? tauriInvoke("cmd_read_canvas", { path })
      : httpGet(`/api/canvas/read?path=${encodeURIComponent(path)}`);
  },
  writeCanvas(path: string, canvas: CanvasDocument, createOnly = false): Promise<{ path: string }> {
    return isTauriEnv()
      ? tauriInvoke<string>("cmd_write_canvas", { path, canvas, createOnly }).then((p) => ({ path: p }))
      : httpPost("/api/canvas/write", { path, canvas, create_only: createOnly });
  },

  // ─── Databases ──────────────────────────────────────────────────────
  relationOptions(target: string, records = true): Promise<{columns: ColumnDef[], notes: {path:string;title:string}[]}> {
    return isTauriEnv()
      ? tauriInvoke("cmd_relation_options", { target, records })
      : httpGet(`/api/db/relations?target=${encodeURIComponent(target)}&records=${records}`);
  },
  queryDatabase(path: string, viewId?: string | null): Promise<DatabaseQueryResponse> {
    return isTauriEnv()
      ? tauriInvoke("cmd_query_database", { path, viewId: viewId ?? null })
      : httpGet(
          `/api/db/query?path=${encodeURIComponent(path)}${
            viewId ? `&view=${encodeURIComponent(viewId)}` : ""
          }`
        );
  },
  createDatabase(folder: string, name: string, icon?: string | null): Promise<{ path: string }> {
    return isTauriEnv()
      ? tauriInvoke<string>("cmd_create_database", { folder, name, icon: icon ?? null }).then(
          (p) => ({ path: p })
        )
      : httpPost("/api/db/create", { folder, name, icon: icon ?? null });
  },
  saveDatabaseConfig(path: string, config: DatabaseConfig, expected?: DatabaseConfig, vaultRoot?: string): Promise<DatabaseConfig> {
    return isTauriEnv()
      ? tauriInvoke("cmd_save_database_config", { path, config, expected, vaultRoot })
      : httpPost("/api/db/config", { path, config, expected, vault_root:vaultRoot });
  },
  createDatabaseRow(
    dbPath: string,
    title: string,
    cells?: Record<string, unknown>
  ): Promise<DatabaseRow> {
    return isTauriEnv()
      ? tauriInvoke("cmd_create_database_row", { dbPath, title, cells: cells ?? {} })
      : httpPost("/api/db/row/create", { db_path: dbPath, title, cells: cells ?? {} });
  },
  updateDatabaseCell(
    dbPath: string,
    rowPath: string,
    columnId: string,
    value: unknown, guard?: {root?:string;expected:unknown;column?:ColumnDef}
  ): Promise<void> {
    return isTauriEnv()
      ? tauriInvoke("cmd_update_database_cell", { dbPath, rowPath, columnId, value, guard })
      : httpPost("/api/db/cell/update", {
          db_path: dbPath,
          row_path: rowPath,
          column_id: columnId,
          value, guard,
        }).then(() => undefined);
  },

  // ─── One-Click Document Converter ───────────────────────────────────
  exportNote(req: ExportRequest): Promise<ExportResponse> {
    return isTauriEnv()
      ? tauriInvoke("cmd_export_note", { req })
      : httpPost("/api/convert/export", req);
  },
  importFile(req: ImportRequest): Promise<ImportResponse> {
    return isTauriEnv()
      ? tauriInvoke("cmd_import_file", { req })
      : httpPost("/api/convert/import", req);
  },
  batchExport(
    notePaths: string[],
    format: string,
    outputDir?: string | null
  ): Promise<BatchConvertItemResult[]> {
    return isTauriEnv()
      ? tauriInvoke("cmd_batch_export", { notePaths, format, outputDir: outputDir ?? null })
      : httpPost("/api/convert/batch-export", {
          note_paths: notePaths,
          format,
          output_dir: outputDir ?? null,
        });
  },

  // ─── History & Git Sync ─────────────────────────────────────────────
  listSnapshots(path: string): Promise<SnapshotMeta[]> {
    return isTauriEnv()
      ? tauriInvoke("cmd_list_snapshots", { path })
      : httpGet(`/api/history/list?path=${encodeURIComponent(path)}`);
  },
  diffSnapshot(path: string, snapshotId: string): Promise<SnapshotDiff> {
    return isTauriEnv()
      ? tauriInvoke("cmd_diff_snapshot", { path, snapshotId })
      : httpGet(
          `/api/history/diff?path=${encodeURIComponent(path)}&snapshot_id=${encodeURIComponent(
            snapshotId
          )}`
        );
  },
  restoreSnapshot(path: string, snapshotId: string): Promise<NoteDocument> {
    return isTauriEnv()
      ? tauriInvoke("cmd_restore_snapshot", { path, snapshotId })
      : httpPost("/api/history/restore", { path, snapshot_id: snapshotId });
  },
  createSnapshot(path: string, label: string): Promise<SnapshotMeta | null> {
    return isTauriEnv()
      ? tauriInvoke("cmd_create_snapshot", { path, label })
      : httpPost("/api/history/create", { path, label });
  },
  gitStatus(): Promise<GitStatusInfo> {
    return isTauriEnv() ? tauriInvoke("cmd_git_status") : httpGet("/api/git/status");
  },
  gitInit(remoteUrl?: string | null): Promise<GitSyncOutput> {
    return isTauriEnv()
      ? tauriInvoke("cmd_git_init", { remoteUrl: remoteUrl ?? null })
      : httpPost("/api/git/init", { remote_url: remoteUrl ?? null });
  },
  gitPull(): Promise<GitSyncOutput> {
    return isTauriEnv() ? tauriInvoke("cmd_git_pull") : httpPost("/api/git/pull");
  },
  gitCommitPush(message: string, push: boolean): Promise<GitSyncOutput> {
    return isTauriEnv()
      ? tauriInvoke("cmd_git_commit_push", { message, push })
      : httpPost("/api/git/commit-push", { message, push });
  },
  gitLog(limit = 20): Promise<GitCommitEntry[]> {
    return isTauriEnv()
      ? tauriInvoke("cmd_git_log", { limit })
      : httpGet(`/api/git/log?limit=${limit}`);
  },

  // ─── Plugins, Themes, Snippets ──────────────────────────────────────
  listPlugins(): Promise<PluginManifest[]> {
    return isTauriEnv() ? tauriInvoke("cmd_list_plugins") : httpGet("/api/plugins/list");
  },
  togglePlugin(id: string, enabled: boolean): Promise<void> {
    return isTauriEnv()
      ? tauriInvoke("cmd_toggle_plugin", { id, enabled })
      : httpPost("/api/plugins/toggle", { id, enabled }).then(() => undefined);
  },
  listSnippets(): Promise<CssSnippet[]> {
    return isTauriEnv() ? tauriInvoke("cmd_list_snippets") : httpGet("/api/snippets/list");
  },
  saveSnippet(name: string, content: string, enabled: boolean): Promise<CssSnippet> {
    return isTauriEnv()
      ? tauriInvoke("cmd_save_snippet", { name, content, enabled })
      : httpPost("/api/snippets/save", { name, content, enabled });
  },
  listThemes(): Promise<ThemeFile[]> {
    return isTauriEnv() ? tauriInvoke("cmd_list_themes") : httpGet("/api/themes/list");
  },

  // ─── AI Hub (Official Keys + Relay Stations + Ollama) ───────────────
  getAiSettings(): Promise<AiSettings> {
    return isTauriEnv() ? tauriInvoke("cmd_get_ai_settings") : httpGet("/api/ai/settings");
  },
  saveAiSettings(settings: AiSettings): Promise<AiSettings> {
    return isTauriEnv()
      ? tauriInvoke("cmd_save_ai_settings", { settings })
      : httpPost("/api/ai/settings", settings);
  },
  aiFetchModels(profile: ProviderProfile): Promise<string[]> {
    return isTauriEnv()
      ? tauriInvoke("cmd_ai_fetch_models", { profile })
      : httpPost("/api/ai/models", profile);
  },
  aiTestConnection(profile: ProviderProfile): Promise<ConnectionTestResult> {
    return isTauriEnv()
      ? tauriInvoke("cmd_ai_test_connection", { profile })
      : httpPost("/api/ai/test", profile);
  },
  aiChat(req: ChatRequest): Promise<ChatResponse> {
    return isTauriEnv() ? tauriInvoke("cmd_ai_chat", { req }) : httpPost("/api/ai/chat", req);
  },
  aiInline(req: InlineAiRequest): Promise<ChatResponse> {
    return isTauriEnv() ? tauriInvoke("cmd_ai_inline", { req }) : httpPost("/api/ai/inline", req);
  },

  // ─── MCP Server & Coding IDE Integration ────────────────────────────
  revealInFolder(path:string,root:string){return tauriInvoke<void>("cmd_reveal_in_folder",{path,root})},
  mcpInfo(): Promise<McpIntegrationInfo> {
    return isTauriEnv() ? tauriInvoke("cmd_mcp_info") : httpGet("/api/mcp/info");
  },
  mcpRpc(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const req = { jsonrpc: "2.0", id: Date.now(), method, params: params ?? {} };
    return isTauriEnv() ? tauriInvoke("cmd_mcp_rpc", { req }) : httpPost("/api/mcp/rpc", req);
  },

  // ─── Polyglot Python Extensions (Excel DB Export & Vault Health) ────
  exportDatabase(dbPath: string, format: "xlsx" | "csv"): Promise<ExportResponse> {
    return isTauriEnv()
      ? tauriInvoke("cmd_export_database", { dbPath, format })
      : httpPost("/api/db/export", { db_path: dbPath, format });
  },
  vaultHealth(): Promise<VaultHealthReport> {
    return isTauriEnv() ? tauriInvoke("cmd_vault_health") : httpGet("/api/vault/health");
  },
  pythonStatus(): Promise<PythonRuntimeStatus> {
    return isTauriEnv() ? tauriInvoke("cmd_python_status") : httpGet("/api/python/status");
  },
  subscribeVaultChanges(onChange: (paths: string[]) => void): () => void {
    if (isTauriEnv()) {
      let unlisten: (() => void) | null = null;
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<string[]>("vellum://vault-changed", (ev) => {
            if (Array.isArray(ev.payload)) onChange(ev.payload);
          })
        )
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
      return () => unlisten?.();
    }
    const es = new EventSource(`${API_BASE}/api/events`);
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed?.type === "vault_changed" && Array.isArray(parsed.paths)) {
          onChange(parsed.paths);
        }
      } catch {
        // ignore heartbeat
      }
    };
    return () => es.close();
  },
  async aiChatStream(
    req: ChatRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<{ model: string; latency_ms: number; citations: RagCitation[] }> {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (isTauriEnv()) {
      const { listen } = await import("@tauri-apps/api/event");
      const streamId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let stopped = false;
      const unlisten = await listen<{ stream_id: string; text: string }>(
        "vellum://ai-chunk",
        (ev) => {
          if (!stopped && !signal?.aborted && ev.payload?.stream_id === streamId && ev.payload.text) {
            onDelta(ev.payload.text);
          }
        }
      );
      if (signal?.aborted) {
        unlisten();
        throw new DOMException("Aborted", "AbortError");
      }
      let onAbort: (() => void) | undefined;
      const abortPromise = new Promise<never>((_, reject) => {
        if (!signal) return;
        onAbort = () => {
          stopped = true;
          void tauriInvoke("cmd_cancel_ai_stream", { streamId }).catch(() => {});
          reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        const res = await Promise.race([
          tauriInvoke<ChatResponse>("cmd_ai_chat_stream", { streamId, req }),
          abortPromise,
        ]);
        return { model: res.model, latency_ms: res.latency_ms, citations: res.citations };
      } finally {
        stopped = true;
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        unlisten();
      }
    }

    // HTTP SSE streaming path
    let token = await ensureSessionToken();
    let resp = await fetch(`${API_BASE}/api/ai/chat/stream`, {
      method: "POST",
      credentials: "same-origin",
      headers: authHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify(req),
      signal,
    });
    if (resp.status === 403) {
      cachedSessionToken = null;
      token = await ensureSessionToken(true);
      resp = await fetch(`${API_BASE}/api/ai/chat/stream`, {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify(req),
        signal,
      });
    }
    if (!resp.ok || !resp.body) {
      throw new Error(`Stream HTTP ${resp.status}`);
    }
    const reader = resp.body.getReader();
    const onHttpAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", onHttpAbort, { once: true });
    const decoder = new TextDecoder();
    let buffer = "";
    let meta: { model: string; latency_ms: number; citations: RagCitation[] } | undefined;

    try {
      while (true) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const { done, value } = await reader.read();
        if (done) break;
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          const ev = JSON.parse(payload);
          if (ev.type === "delta" && ev.text) {
            onDelta(ev.text);
          } else if (ev.type === "done") {
            meta = {
              model: ev.model || req.model || "",
              latency_ms: ev.latency_ms || 0,
              citations: ev.citations || [],
            };
          } else if (ev.type === "error") {
            throw new Error(ev.error || "AI stream error");
          }
        }
      }
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (!meta) throw new Error("回答传输中断，请重试");
      return meta;
    } finally {
      signal?.removeEventListener("abort", onHttpAbort);
      if (!meta) void reader.cancel().catch(() => {});
    }
  },
};
