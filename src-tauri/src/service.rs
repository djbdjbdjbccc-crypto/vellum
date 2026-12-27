use serde_json::Value as JsonValue;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Instant;
use tokio::sync::broadcast;
use vellum_ai::{
    AiClient, AiConfigStore, AiSettings, ChatRequest, ChatResponse, ConnectionTestResult,
    InlineAiRequest, ProviderProfile,
};
use vellum_mcp::{JsonRpcRequest, JsonRpcResponse, McpHandler, McpIntegrationInfo};
use vellum_converter::{
    BatchConvertItemResult, DocumentConverter, ExportRequest, ExportResponse, ImportRequest,
    ImportResponse,
};
use vellum_core::{
    CanvasDocument, CssSnippet, NoteDocument, PluginManifest, RenameResult, ThemeFile, TrashEntry,
    Vault, VaultInfo, VaultTreeNode,
};
use vellum_db::{DatabaseConfig, DatabaseEngine, DatabaseQueryResponse, DatabaseRow};
use vellum_index::{
    BacklinksPanelData, GraphData, IndexedTask, SearchHit, TagCount, VaultIndex, VaultWatcher,
};
use vellum_sync::{
    GitCommitEntry, GitStatusInfo, GitSync, GitSyncOutput, HistoryManager, SnapshotDiff,
    SnapshotMeta,
};

struct ActiveVault {
    vault: Vault,
    index: VaultIndex,
    _watcher: Option<VaultWatcher>,
}

/// Shared Rust application backend powering BOTH Tauri v2 desktop IPC and the local Axum HTTP bridge.
#[derive(Clone)]
pub struct VellumService {
    inner: Arc<RwLock<ActiveVault>>,
    ai_store: Arc<AiConfigStore>,
    change_tx: broadcast::Sender<Vec<String>>,
}

impl VellumService {
    pub(crate) async fn study(&self, req: crate::study::Request) -> Result<JsonValue, String> {
        static WORKERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
        let permit = WORKERS.acquire().await.map_err(|e| e.to_string())?;
        let service = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            service.with_vault(|v, index| crate::study::run(v, index, req))
        }).await.map_err(|e| e.to_string())?
    }
    pub fn new(initial_vault_path: impl AsRef<Path>) -> Result<Self, String> {
        Self::with_ai_store(initial_vault_path, AiConfigStore::default_store())
    }

    pub fn with_ai_store(
        initial_vault_path: impl AsRef<Path>,
        ai_store: AiConfigStore,
    ) -> Result<Self, String> {
        let (change_tx, _) = broadcast::channel(64);
        let active = Self::open_active(initial_vault_path.as_ref(), change_tx.clone())?;
        Ok(Self {
            inner: Arc::new(RwLock::new(active)),
            ai_store: Arc::new(ai_store),
            change_tx,
        })
    }

    fn open_active(path: &Path, tx: broadcast::Sender<Vec<String>>) -> Result<ActiveVault, String> {
        let vault = Vault::open(path).map_err(|e| e.to_string())?;
        let index = VaultIndex::open(&vault).map_err(|e| e.to_string())?;
        index.rebuild_all(&vault).map_err(|e| e.to_string())?;
        let watcher = VaultWatcher::start(vault.clone(), index.clone(), move |changed| {
            let _ = tx.send(changed);
        })
        .ok();
        Ok(ActiveVault {
            vault,
            index,
            _watcher: watcher,
        })
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<Vec<String>> {
        self.change_tx.subscribe()
    }

    fn with_vault<T>(&self, f: impl FnOnce(&Vault, &VaultIndex) -> Result<T, String>) -> Result<T, String> {
        let guard = self.inner.read().map_err(|_| "State lock poisoned".to_string())?;
        f(&guard.vault, &guard.index)
    }

    pub fn switch_vault(&self, new_path: &str) -> Result<VaultInfo, String> {
        let active = Self::open_active(Path::new(new_path), self.change_tx.clone())?;
        let info = active.vault.info().map_err(|e| e.to_string())?;
        let mut guard = self.inner.write().map_err(|_| "State lock poisoned".to_string())?;
        *guard = active;
        Ok(info)
    }

    // ─── Vault & Notes ──────────────────────────────────────────────────

    pub fn vault_info(&self) -> Result<VaultInfo, String> {
        self.with_vault(|v, _| v.info().map_err(|e| e.to_string()))
    }

    pub fn get_tree(&self) -> Result<Vec<VaultTreeNode>, String> {
        self.with_vault(|v, _| v.build_tree().map_err(|e| e.to_string()))
    }

    pub fn read_note(&self, path: &str) -> Result<NoteDocument, String> {
        self.with_vault(|v, _| v.read_note(path).map_err(|e| e.to_string()))
    }

    pub fn save_note(
        &self,
        path: &str,
        body: &str,
        properties: Option<BTreeMap<String, JsonValue>>,
        raw_override: Option<&str>,
        base_raw: Option<&str>,
        vault_root: Option<&str>,
    ) -> Result<NoteDocument, String> {
        self.with_vault(|v, idx| {
            if vault_root.is_some_and(|root| v.root().to_string_lossy()!=root) {
                return Err("CONFLICT: 知识库已切换".into());
            }
            let prev = v.read_note(path).map_err(|e| format!("CONFLICT: {e}"))?;
            HistoryManager::record_snapshot(v, path, &prev.raw, None).map_err(|e|e.to_string())?;
            let doc=v.save_checked(path,base_raw.unwrap_or(&prev.raw),body,properties,raw_override)
                .map_err(|e|e.to_string())?;
            if let Err(e)=idx.upsert_note(v,&doc.path) {
                tracing::warn!("Index refresh failed, retrying: {e}");
                if let Err(retry)=idx.upsert_note(v,&doc.path){tracing::error!("Index stale: {retry}");}
            }
            Ok(doc)
        })
    }

    pub fn create_note(
        &self,
        folder: Option<&str>,
        title: &str,
        body: Option<&str>,
        properties: Option<BTreeMap<String, JsonValue>>,
    ) -> Result<NoteDocument, String> {
        self.with_vault(|v, idx| {
            if let Some(parent)=folder.filter(|p|p.ends_with(".md")){
                let child=v.create_child(parent,title,body,properties).map_err(|e|e.to_string())?;
                idx.rebuild_all(v).map_err(|e|e.to_string())?;
                return Ok(child);
            }
            let doc = v
                .create_note(folder, title, body, properties)
                .map_err(|e| e.to_string())?;
            idx.upsert_note(v, &doc.path).map_err(|e| e.to_string())?;
            Ok(doc)
        })
    }

    pub fn create_folder(&self, path: &str) -> Result<String, String> {
        self.with_vault(|v, _| v.create_folder(path).map_err(|e| e.to_string()))
    }

    pub fn rename_note(&self, old_path: &str, new_name: &str) -> Result<RenameResult, String> {
        self.with_vault(|v, idx| {
            let res = v.rename_note(old_path, new_name).map_err(|e| e.to_string())?;
            idx.rebuild_all(v).map_err(|e| e.to_string())?;
            Ok(res)
        })
    }

    pub fn nest_page_under(&self, source_path: &str, target_path: &str) -> Result<RenameResult, String> {
        self.with_vault(|v, idx| {
            let res = v
                .nest_page_under(source_path, target_path)
                .map_err(|e| e.to_string())?;
            idx.rebuild_all(v).map_err(|e| e.to_string())?;
            Ok(res)
        })
    }

    pub fn move_to_trash(&self, path: &str) -> Result<TrashEntry, String> {
        self.with_vault(|v, idx| {
            let entry = v.move_to_trash(path).map_err(|e| e.to_string())?;
            idx.rebuild_all(v).map_err(|e| e.to_string())?;
            Ok(entry)
        })
    }

    pub fn list_trash(&self) -> Result<Vec<TrashEntry>, String> {
        self.with_vault(|v, _| v.list_trash().map_err(|e| e.to_string()))
    }

    pub fn restore_from_trash(&self, trash_id: &str) -> Result<String, String> {
        self.with_vault(|v, idx| {
            let restored = v.restore_from_trash(trash_id).map_err(|e| e.to_string())?;
            idx.rebuild_all(v).map_err(|e| e.to_string())?;
            Ok(restored)
        })
    }

    pub fn open_daily_note(&self, date: Option<&str>) -> Result<NoteDocument, String> {
        self.with_vault(|v, idx| {
            let doc = v
                .open_or_create_daily_note(date)
                .map_err(|e| e.to_string())?;
            idx.upsert_note(v, &doc.path).map_err(|e| e.to_string())?;
            Ok(doc)
        })
    }

    pub fn list_templates(&self) -> Result<Vec<(String, String)>, String> {
        self.with_vault(|v, _| v.list_templates().map_err(|e| e.to_string()))
    }

    pub fn save_asset_base64(&self, filename: &str, data_base64: &str) -> Result<String, String> {
        self.with_vault(|v, _| {
            v.save_asset_base64(filename, data_base64)
                .map_err(|e| e.to_string())
        })
    }

    // ─── Search, Backlinks, Graph, Tags, Tasks ──────────────────────────

    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>, String> {
        self.with_vault(|_, idx| idx.search(query, limit).map_err(|e| e.to_string()))
    }

    pub fn resolve_link(&self, target: &str) -> Result<Option<String>, String> {
        self.with_vault(|_, idx| idx.resolve_link_target(target).map_err(|e| e.to_string()))
    }

    pub fn get_backlinks(&self, path: &str) -> Result<BacklinksPanelData, String> {
        self.with_vault(|_, idx| idx.get_backlinks(path).map_err(|e| e.to_string()))
    }

    pub fn get_global_graph(&self, include_orphans: bool) -> Result<GraphData, String> {
        self.with_vault(|_, idx| {
            idx.get_global_graph(include_orphans)
                .map_err(|e| e.to_string())
        })
    }

    pub fn get_local_graph(&self, path: &str, depth: usize) -> Result<GraphData, String> {
        self.with_vault(|_, idx| idx.get_local_graph(path, depth).map_err(|e| e.to_string()))
    }

    pub fn list_tags(&self) -> Result<Vec<TagCount>, String> {
        self.with_vault(|_, idx| idx.list_tags().map_err(|e| e.to_string()))
    }

    pub fn list_tasks(&self, only_open: bool) -> Result<Vec<IndexedTask>, String> {
        self.with_vault(|_, idx| idx.list_tasks(only_open).map_err(|e| e.to_string()))
    }

    pub fn rebuild_index(&self) -> Result<usize, String> {
        self.with_vault(|v, idx| idx.rebuild_all(v).map_err(|e| e.to_string()))
    }

    // ─── Canvas ─────────────────────────────────────────────────────────

    pub fn read_canvas(&self, path: &str) -> Result<CanvasDocument, String> {
        self.with_vault(|v, _| v.read_canvas(path).map_err(|e| e.to_string()))
    }

    pub fn write_canvas(&self, path: &str, canvas: &CanvasDocument, create_only: bool) -> Result<String, String> {
        self.with_vault(|v, _| v.write_canvas_checked(path, canvas, create_only).map_err(|e| e.to_string()))
    }

    // ─── Databases (Notion DB + Obsidian Bases) ─────────────────────────

    pub fn relation_options(&self, target: &str, records: bool) -> Result<JsonValue, String> {
        self.with_vault(|v, idx| {
            DatabaseEngine::relation_options(v, idx, target, records).map_err(|e| e.to_string())
        })
    }

    pub fn query_database(
        &self,
        db_path: &str,
        view_id: Option<&str>,
    ) -> Result<DatabaseQueryResponse, String> {
        self.with_vault(|v, idx| {
            DatabaseEngine::query(v, idx, db_path, view_id).map_err(|e| e.to_string())
        })
    }

    pub fn create_database(
        &self,
        folder: &str,
        name: &str,
        icon: Option<String>,
    ) -> Result<String, String> {
        self.with_vault(|v, _| {
            DatabaseEngine::create_database(v, folder, name, icon).map_err(|e| e.to_string())
        })
    }

    pub fn save_database_config(
        &self,
        db_path: &str,
        config: &DatabaseConfig,
        expected: Option<&DatabaseConfig>,
        vault_root: Option<&str>,
    ) -> Result<DatabaseConfig, String> {
        self.with_vault(|v, _| {
            if vault_root.is_some_and(|root| v.root().to_string_lossy()!=root){
                return Err("知识库已切换，请重新打开视图".into());
            }
            DatabaseEngine::save_config_checked(v, db_path, config, expected).map_err(|e| e.to_string())
        })
    }

    pub fn create_database_row(
        &self,
        db_path: &str,
        title: &str,
        initial_cells: BTreeMap<String, JsonValue>,
    ) -> Result<DatabaseRow, String> {
        self.with_vault(|v, idx| {
            DatabaseEngine::create_row(v, idx, db_path, title, initial_cells)
                .map_err(|e| e.to_string())
        })
    }

    pub fn update_database_cell(
        &self,
        db_path: &str,
        row_path: &str,
        column_id: &str,
        value: JsonValue,
    guard: Option<JsonValue>,
    ) -> Result<(), String> {
        self.with_vault(|v, idx| {
            if guard.as_ref().and_then(|g|g["root"].as_str()).is_some_and(|r|r!=v.root().to_string_lossy()) {return Err("知识库已切换".into())}
            DatabaseEngine::update_guarded(
                v, idx, db_path, row_path, column_id, value,
                guard.as_ref().and_then(|g| g.get("expected")),
                guard.as_ref().and_then(|g| g.get("column")),
            )
                .map_err(|e| e.to_string())
        })
    }

    // ─── One-Click Document Converter ───────────────────────────────────

    pub fn export_note(&self, req: &ExportRequest) -> Result<ExportResponse, String> {
        self.with_vault(|v, _| DocumentConverter::export_note(v, req).map_err(|e| e.to_string()))
    }

    /// HTTP-exposed import wrapper: requires any `source_path` to reside strictly inside the active Vault
    /// (preventing browser/HTTP callers from reading arbitrary host `.json`/`.md`/`.txt` files).
    pub fn import_file_http(&self, req: &ImportRequest) -> Result<ImportResponse, String> {
        if let Some(src) = req.source_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            self.with_vault(|v, _| {
                let raw = Path::new(src);
                if std::fs::symlink_metadata(raw)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false)
                {
                    return Err("导入源路径不允许使用符号链接".into());
                }
                let vault_root = v.root().canonicalize().map_err(|e| e.to_string())?;
                let resolved = if raw.is_absolute() {
                    raw.canonicalize()
                        .map_err(|_| "导入源文件不存在或不可读".to_string())?
                } else {
                    v.checked_target(src, true)
                        .map_err(|_| "导入源路径非法或越出知识库边界".to_string())?
                };
                if !resolved.starts_with(&vault_root)
                    || resolved.starts_with(vault_root.join(".vellum"))
                    || !resolved.is_file()
                {
                    return Err(
                        "HTTP 模式下仅允许通过文件选择器上传，或导入当前知识库内部的普通文档"
                            .into(),
                    );
                }
                Ok(())
            })?;
        }
        self.import_file(req)
    }

    pub fn import_file(&self, req: &ImportRequest) -> Result<ImportResponse, String> {
        if let Some(src) = req.source_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let raw = Path::new(src);
            if std::fs::symlink_metadata(raw)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
            {
                return Err("导入源路径不允许使用符号链接".into());
            }
            let canon_src = raw
                .canonicalize()
                .map_err(|_| "导入源路径不存在或不可读".to_string())?;
            if let Ok(canon_ai) = self.ai_store.path().canonicalize() {
                if canon_src == canon_ai {
                    return Err("禁止导入应用密钥配置文件".into());
                }
            }
            let blocked = [
                ".vellum",
                ".git",
                ".ssh",
                ".gnupg",
                ".aws",
                ".azure",
                ".kube",
                ".cursor",
                ".claude",
                ".codex",
                ".docker",
                "ai_config.json",
                ".vellum_ai_config.json",
            ];
            if canon_src.components().any(|c| {
                let s = c.as_os_str().to_string_lossy().to_ascii_lowercase();
                blocked.iter().any(|b| s == *b)
            }) {
                return Err("出于安全隔离保护，禁止导入受保护配置目录下的文件".into());
            }
        }

        let ext = req
            .source_path
            .as_deref()
            .and_then(|s| Path::new(s).canonicalize().ok())
            .or_else(|| req.filename.as_deref().map(PathBuf::from))
            .and_then(|p| p.extension().map(|e| e.to_string_lossy().to_lowercase()))
            .unwrap_or_default();

        if matches!(ext.as_str(), "xlsx" | "pptx" | "epub" | "odt" | "zip") {
            return self.with_vault(|v, idx| {
                if let Some(folder) = req
                    .target_folder
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    v.checked_target(folder, false)
                        .map_err(|_| "导入目标目录非法或越出知识库边界".to_string())?;
                }
                if let Some(src) = req.source_path.as_deref() {
                    if !Path::new(src).is_file() {
                        return Err("导入源路径不是可读文件".into());
                    }
                }
                let payload = serde_json::json!({
                    "vault_root": v.root().display().to_string(),
                    "source_path": req.source_path,
                    "filename": req.filename,
                    "data_base64": req.data_base64,
                    "target_folder": req.target_folder,
                    "csv_as_database": req.csv_as_database,
                });
                let out = run_python_bridge("import", &payload)?;
                let res: ImportResponse = serde_json::from_value(out)
                    .map_err(|e| format!("Invalid Python import payload: {e}"))?;
                idx.rebuild_all(v).map_err(|e| e.to_string())?;
                Ok(res)
            });
        }

        self.with_vault(|v, idx| {
            let res = DocumentConverter::import_file(v, req).map_err(|e| e.to_string())?;
            idx.rebuild_all(v).map_err(|e| e.to_string())?;
            Ok(res)
        })
    }

    /// Export a Vellum multi-view database (with computed Rust formulas & rollups) to Excel (.xlsx) or CSV.
    pub fn export_database(&self, db_path: &str, format: &str) -> Result<ExportResponse, String> {
        self.with_vault(|v, idx| {
            let queried = DatabaseEngine::query(v, idx, db_path, None).map_err(|e| e.to_string())?;
            let headers: Vec<String> = queried
                .config
                .columns
                .iter()
                .map(|c| c.name.clone())
                .collect();
            let rows: Vec<Vec<JsonValue>> = queried
                .rows
                .iter()
                .map(|r| {
                    queried
                        .config
                        .columns
                        .iter()
                        .map(|c| r.cells.get(&c.id).cloned().unwrap_or(JsonValue::Null))
                        .collect()
                })
                .collect();

            let payload = serde_json::json!({
                "vault_root": v.root().display().to_string(),
                "name": queried.config.name,
                "format": format,
                "headers": headers,
                "rows": rows,
            });
            let out = run_python_bridge("export-db", &payload)?;
            serde_json::from_value::<ExportResponse>(out)
                .map_err(|e| format!("Invalid Python export-db payload: {e}"))
        })
    }

    /// Run deep Vault Health audit (broken wikilinks, orphans, unused assets, hubs) via Python sidecar.
    pub fn vault_health(&self) -> Result<JsonValue, String> {
        self.with_vault(|v, _| {
            let payload = serde_json::json!({
                "vault_root": v.root().display().to_string()
            });
            run_python_bridge("health", &payload)
        })
    }

    /// Read a static attachment file inside `<vault>/assets/` safely.
    pub fn read_asset_bytes(&self, rel_asset: &str) -> Result<(Vec<u8>, String), String> {
        self.with_vault(|v, _| {
            let rel = if rel_asset.starts_with("assets/") {
                rel_asset.to_string()
            } else {
                format!("assets/{rel_asset}")
            };
            let abs = v.checked_target(&rel, true).map_err(|e| e.to_string())?;
            let assets_root = v
                .root()
                .join("assets")
                .canonicalize()
                .map_err(|_| format!("Asset not found: {rel}"))?;
            if !abs.starts_with(&assets_root) || !abs.is_file() {
                return Err(format!("Asset not found: {rel}"));
            }
            let bytes = std::fs::read(&abs).map_err(|e| e.to_string())?;
            let ext = abs
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let mime = match ext.as_str() {
                "png" => "image/png",
                "jpg" | "jpeg" => "image/jpeg",
                "gif" => "image/gif",
                "webp" => "image/webp",
                "svg" => "image/svg+xml",
                "pdf" => "application/pdf",
                _ => "application/octet-stream",
            };
            Ok((bytes, mime.to_string()))
        })
    }

    pub fn batch_export(
        &self,
        note_paths: &[String],
        format: &str,
        output_dir: Option<&str>,
    ) -> Result<Vec<BatchConvertItemResult>, String> {
        self.with_vault(|v, _| {
            Ok(DocumentConverter::batch_export(
                v, note_paths, format, output_dir,
            ))
        })
    }

    // ─── Snapshots & Git Sync ───────────────────────────────────────────

    pub fn list_snapshots(&self, path: &str) -> Result<Vec<SnapshotMeta>, String> {
        self.with_vault(|v, _| HistoryManager::list_snapshots(v, path).map_err(|e| e.to_string()))
    }

    pub fn diff_snapshot(&self, path: &str, snapshot_id: &str) -> Result<SnapshotDiff, String> {
        self.with_vault(|v, _| {
            HistoryManager::diff_with_current(v, path, snapshot_id).map_err(|e| e.to_string())
        })
    }

    pub fn restore_snapshot(&self, path: &str, snapshot_id: &str) -> Result<NoteDocument, String> {
        self.with_vault(|v, idx| {
            HistoryManager::restore_snapshot(v, path, snapshot_id).map_err(|e| e.to_string())?;
            idx.upsert_note(v, path).map_err(|e| e.to_string())?;
            v.read_note(path).map_err(|e| e.to_string())
        })
    }

    pub fn create_manual_snapshot(
        &self,
        path: &str,
        label: &str,
    ) -> Result<Option<SnapshotMeta>, String> {
        self.with_vault(|v, _| {
            let doc = v.read_note(path).map_err(|e| e.to_string())?;
            HistoryManager::record_snapshot(v, path, &doc.raw, Some(label))
                .map_err(|e| e.to_string())
        })
    }

    pub fn git_status(&self) -> Result<GitStatusInfo, String> {
        self.with_vault(|v, _| Ok(GitSync::status(v.root())))
    }

    pub fn git_init(&self, remote_url: Option<&str>) -> Result<GitSyncOutput, String> {
        self.with_vault(|v, _| GitSync::init(v.root(), remote_url).map_err(|e| e.to_string()))
    }

    pub fn git_pull(&self) -> Result<GitSyncOutput, String> {
        self.with_vault(|v, idx| {
            let out = GitSync::pull(v.root()).map_err(|e| e.to_string())?;
            let _ = idx.rebuild_all(v);
            Ok(out)
        })
    }

    pub fn git_commit_and_push(&self, message: &str, push: bool) -> Result<GitSyncOutput, String> {
        self.with_vault(|v, _| {
            GitSync::commit_and_push(v.root(), message, push).map_err(|e| e.to_string())
        })
    }

    pub fn git_log(&self, limit: usize) -> Result<Vec<GitCommitEntry>, String> {
        self.with_vault(|v, _| Ok(GitSync::log(v.root(), limit)))
    }

    // ─── Plugins, Themes & CSS Snippets ─────────────────────────────────

    pub fn list_plugins(&self) -> Result<Vec<PluginManifest>, String> {
        self.with_vault(|v, _| v.list_external_plugins().map_err(|e| e.to_string()))
    }

    pub fn toggle_plugin(&self, plugin_id: &str, enabled: bool) -> Result<(), String> {
        self.with_vault(|v, _| {
            v.set_external_plugin_enabled(plugin_id, enabled)
                .map_err(|e| e.to_string())
        })
    }

    pub fn list_css_snippets(&self) -> Result<Vec<CssSnippet>, String> {
        self.with_vault(|v, _| v.list_css_snippets().map_err(|e| e.to_string()))
    }

    pub fn save_css_snippet(
        &self,
        name: &str,
        content: &str,
        enabled: bool,
    ) -> Result<CssSnippet, String> {
        self.with_vault(|v, _| {
            v.save_css_snippet(name, content, enabled)
                .map_err(|e| e.to_string())
        })
    }

    pub fn list_themes(&self) -> Result<Vec<ThemeFile>, String> {
        self.with_vault(|v, _| v.list_themes().map_err(|e| e.to_string()))
    }

    // ─── AI Hub (Official Keys + Relay Stations + Ollama) ───────────────

    pub fn get_ai_settings(&self) -> AiSettings {
        self.ai_store.load().masked()
    }

    pub fn save_ai_settings(&self, settings: &AiSettings) -> Result<AiSettings, String> {
        self.ai_store
            .save_preserving_masked(settings)
            .map_err(|e| e.to_string())?;
        Ok(self.ai_store.load().masked())
    }

    pub async fn ai_fetch_models(&self, profile: &ProviderProfile) -> Result<Vec<String>, String> {
        let resolved = self
            .ai_store
            .resolve_profile_secret(profile)
            .map_err(|e| e.to_string())?;
        AiClient::fetch_models(&resolved)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ai_test_connection(&self, profile: &ProviderProfile) -> ConnectionTestResult {
        match self.ai_store.resolve_profile_secret(profile) {
            Ok(resolved) => AiClient::test_connection(&resolved).await,
            Err(e) => ConnectionTestResult {
                ok: false,
                latency_ms: 0,
                status_code: None,
                model_used: profile.default_model.clone(),
                reply_preview: None,
                error: Some(e.to_string()),
            },
        }
    }

    fn resolve_profile(
        &self,
        profile_id: Option<&str>,
        is_inline: bool,
    ) -> Result<(AiSettings, ProviderProfile), String> {
        let settings = self.ai_store.load();
        if !settings.enabled {
            return Err("AI 插件当前已关闭，请在设置中开启".into());
        }
        let target_id = profile_id
            .map(|s| s.to_string())
            .or_else(|| {
                if is_inline {
                    settings.active_inline_profile_id.clone()
                } else {
                    settings.active_chat_profile_id.clone()
                }
            })
            .or_else(|| settings.profiles.first().map(|p| p.id.clone()));

        let profile = target_id
            .and_then(|id| settings.profiles.iter().find(|p| p.id == id).cloned())
            .ok_or_else(|| "未找到可用的 API，请在「AI 接口」中添加配置".to_string())?;

        Ok((settings, profile))
    }

    pub async fn ai_chat(&self, req: &ChatRequest) -> Result<ChatResponse, String> {
        let (settings, profile) = self.resolve_profile(req.profile_id.as_deref(), false)?;
        let model = req
            .model
            .clone()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| profile.default_model.clone());

        let (messages, citations) = self.with_vault(|_, idx| {
            Ok(AiClient::build_rag_messages(
                idx,
                &settings.system_prompt,
                req,
                settings.rag_top_k,
            ))
        })?;

        let start = Instant::now();
        let temp = req.temperature.unwrap_or(settings.temperature);
        let content = AiClient::chat_complete(&profile, &model, &messages, temp)
            .await
            .map_err(|e| e.to_string())?;

        Ok(ChatResponse {
            content,
            model,
            latency_ms: start.elapsed().as_millis() as u64,
            citations,
        })
    }

    pub async fn ai_chat_stream<F, Fut>(
        &self,
        req: &ChatRequest,
        on_chunk: F,
    ) -> Result<ChatResponse, String>
    where
        F: FnMut(String) -> Fut + Send,
        Fut: std::future::Future<Output = ()> + Send,
    {
        let (settings, profile) = self.resolve_profile(req.profile_id.as_deref(), false)?;
        let model = req
            .model
            .clone()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| profile.default_model.clone());

        let (messages, citations) = self.with_vault(|_, idx| {
            Ok(AiClient::build_rag_messages(
                idx,
                &settings.system_prompt,
                req,
                settings.rag_top_k,
            ))
        })?;

        let start = Instant::now();
        let temp = req.temperature.unwrap_or(settings.temperature);
        let content = AiClient::chat_stream(&profile, &model, &messages, temp, on_chunk)
            .await
            .map_err(|e| e.to_string())?;

        Ok(ChatResponse {
            content,
            model,
            latency_ms: start.elapsed().as_millis() as u64,
            citations,
        })
    }

    pub async fn ai_inline(&self, req: &InlineAiRequest) -> Result<ChatResponse, String> {
        let (settings, profile) = self.resolve_profile(req.profile_id.as_deref(), true)?;
        let model = req
            .model
            .clone()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| profile.default_model.clone());

        let messages = AiClient::build_inline_messages(req);
        let start = Instant::now();
        let content = AiClient::chat_complete(&profile, &model, &messages, settings.temperature)
            .await
            .map_err(|e| e.to_string())?;

        Ok(ChatResponse {
            content,
            model,
            latency_ms: start.elapsed().as_millis() as u64,
            citations: vec![],
        })
    }

    // ─── MCP Integration (Stdio & Streamable HTTP for Coding IDEs) ──────

    pub fn reveal_in_folder(&self,path:&str,root:&str)->Result<(),String>{
        self.with_vault(|v,_|{
            if root!=v.root().to_string_lossy(){return Err("知识库已切换".into())}
            let target=v.checked_target(path,true).map_err(|e|e.to_string())?;
            #[cfg(windows)]
            let mut cmd={
                use std::os::windows::process::CommandExt;
                let mut cmd=std::process::Command::new("explorer.exe");
                let raw_arg=windows_explorer_raw_arg(&target.to_string_lossy(),target.is_file())?;
                cmd.raw_arg(raw_arg);
                cmd
            };
            #[cfg(target_os="macos")]
            let mut cmd={let mut c=std::process::Command::new("open");if target.is_file(){c.arg("-R");}c.arg(target);c};
            #[cfg(not(any(windows,target_os="macos")))]
            let mut cmd={let mut c=std::process::Command::new("xdg-open");c.arg(if target.is_file(){target.parent().unwrap()}else{&target});c};
            cmd.spawn().map(|_|()).map_err(|e|e.to_string())
        })
    }

    pub fn mcp_info(&self) -> Result<McpIntegrationInfo, String> {
        let http_port: u16 = std::env::var("VELLUM_PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(3847);

        let bin_name = if cfg!(windows) {
            "vellum-mcp.exe"
        } else {
            "vellum-mcp"
        };

        let bin_path = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|dir| dir.join(bin_name)))
            .filter(|p| p.exists())
            .or_else(|| {
                std::env::current_dir().ok().map(|cwd| {
                    let root = if cwd.ends_with("src-tauri") {
                        cwd.parent().unwrap_or(&cwd).to_path_buf()
                    } else {
                        cwd
                    };
                    let release = root.join("target").join("release").join(bin_name);
                    if release.exists() {
                        release
                    } else {
                        root.join("target").join("debug").join(bin_name)
                    }
                })
            })
            .unwrap_or_else(|| PathBuf::from(bin_name));

        self.with_vault(|v, _| {
            Ok(McpHandler::build_integration_info(
                v.root(),
                &bin_path,
                http_port,
            ))
        })
    }

    pub fn mcp_handle(&self, req: &JsonRpcRequest) -> Result<Option<JsonRpcResponse>, String> {
        self.with_vault(|v, idx| Ok(McpHandler::handle(v, idx, req)))
    }

    pub fn python_status(&self) -> PythonRuntimeStatus {
        detect_python_runtime_status()
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PythonRuntimeStatus {
    pub available: bool,
    pub version: Option<String>,
    pub command: Option<String>,
    pub script_found: bool,
    pub script_path: Option<String>,
    pub extended_formats: Vec<String>,
    pub native_formats: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProbedPython {
    program: String,
    args: Vec<String>,
    version: String,
}

impl ProbedPython {
    fn display_command(&self) -> String {
        if self.args.is_empty() {
            self.program.clone()
        } else {
            format!("{} {}", self.program, self.args.join(" "))
        }
    }
}

fn configure_hidden_process(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd;
}

fn default_python_candidates() -> Vec<(String, Vec<String>)> {
    if let Some(raw) = std::env::var_os("VELLUM_PYTHON") {
        let trimmed = raw.to_string_lossy().trim().to_string();
        if !trimmed.is_empty() {
            if matches!(
                trimmed.to_ascii_lowercase().as_str(),
                "0" | "off" | "none" | "false" | "disabled"
            ) {
                return Vec::new();
            }
            return vec![(trimmed, Vec::new())];
        }
    }
    if cfg!(windows) {
        vec![
            ("py".into(), vec!["-3".into()]),
            ("python".into(), Vec::new()),
            ("python3".into(), Vec::new()),
        ]
    } else {
        vec![("python3".into(), Vec::new()), ("python".into(), Vec::new())]
    }
}

fn probe_python_candidates(candidates: &[(String, Vec<String>)]) -> Result<ProbedPython, String> {
    use std::process::{Command, Stdio};

    if candidates.is_empty() {
        return Err("Python 扩展已被禁用或未配置可用解释器".into());
    }

    const PROBE_CODE: &str = "import sys; sys.exit(2) if sys.version_info < (3, 9) else print(f'Python {sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')";

    let mut reasons = Vec::new();
    for (bin, extra_args) in candidates {
        let mut cmd = Command::new(bin);
        configure_hidden_process(&mut cmd);
        for a in extra_args {
            cmd.arg(a);
        }
        cmd.arg("-c")
            .arg(PROBE_CODE)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        match cmd.output() {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let first_line = stdout.lines().next().unwrap_or("").trim();
                if out.status.success() && first_line.starts_with("Python 3.") {
                    return Ok(ProbedPython {
                        program: bin.clone(),
                        args: extra_args.clone(),
                        version: first_line.to_string(),
                    });
                }
                let detail = if !stderr.is_empty() {
                    stderr.lines().next().unwrap_or("").trim().to_string()
                } else if !first_line.is_empty() {
                    first_line.to_string()
                } else {
                    format!("exit {}", out.status)
                };
                reasons.push(format!("{}: {}", bin, detail));
            }
            Err(e) => {
                reasons.push(format!("{}: {}", bin, e));
            }
        }
    }

    let _ = reasons;
    Err("未检测到可用的 Python 3.9+ 运行时".into())
}

fn is_regular_non_symlink_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| !m.file_type().is_symlink() && m.is_file())
}

/// Locate packaged `tools/vellum_py_bridge.py` relative to the executable first.
/// Never falls back to untrusted `cwd` when running from a packaged portable folder.
fn find_python_bridge_script_from(exe: Option<&Path>, cwd: Option<&Path>) -> Option<PathBuf> {
    let exe_dir = exe.and_then(|p| p.parent());
    if let Some(dir) = exe_dir {
        for cand in [
            dir.join("tools").join("vellum_py_bridge.py"),
            dir.join("resources").join("tools").join("vellum_py_bridge.py"),
            dir.join("_up_").join("tools").join("vellum_py_bridge.py"),
        ] {
            if is_regular_non_symlink_file(&cand) {
                return Some(cand);
            }
        }

        let is_cargo_profile = dir.join(".fingerprint").is_dir() && dir.join("deps").is_dir();
        let is_packaged_dir = !is_cargo_profile
            && (dir.join("WebView2Loader.dll").exists() || dir.join("Vellum.exe").exists());
        if is_packaged_dir {
            return None;
        }

        if let Some(workspace_cand) = dir
            .parent()
            .filter(|p| p.file_name().is_some_and(|n| n == "target"))
            .and_then(|p| p.parent())
            .map(|r| r.join("tools").join("vellum_py_bridge.py"))
        {
            if is_regular_non_symlink_file(&workspace_cand) {
                return Some(workspace_cand);
            }
        }
    }

    if let Some(c) = cwd {
        for base in [Some(c), c.parent()].into_iter().flatten() {
            let cand = base.join("tools").join("vellum_py_bridge.py");
            if is_regular_non_symlink_file(&cand) {
                return Some(cand);
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        let manifest_cand = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|r| r.join("tools").join("vellum_py_bridge.py"));
        if let Some(cand) = manifest_cand {
            if is_regular_non_symlink_file(&cand) {
                return Some(cand);
            }
        }
    }

    None
}

fn find_python_bridge_script() -> Option<PathBuf> {
    find_python_bridge_script_from(
        std::env::current_exe().ok().as_deref(),
        std::env::current_dir().ok().as_deref(),
    )
}

fn detect_python_runtime_status_with(
    candidates: &[(String, Vec<String>)],
    script: Option<PathBuf>,
) -> PythonRuntimeStatus {
    let extended_formats = vec![
        "xlsx".into(),
        "pptx".into(),
        "epub".into(),
        "odt".into(),
        "zip".into(),
    ];
    let native_formats = vec![
        "md".into(),
        "txt".into(),
        "docx".into(),
        "html".into(),
        "csv".into(),
        "json".into(),
        "pdf".into(),
    ];

    let Some(script_buf) = script else {
        return PythonRuntimeStatus {
            available: false,
            version: None,
            command: None,
            script_found: false,
            script_path: None,
            extended_formats,
            native_formats,
            message: "未找到随包 Python 桥接脚本 (tools/vellum_py_bridge.py)；基础写作与原生 DOCX/MD/TXT/HTML/CSV/JSON/PDF 转换仍可正常使用。".into(),
        };
    };

    let script_str = script_buf.display().to_string();
    match probe_python_candidates(candidates) {
        Ok(probed) => PythonRuntimeStatus {
            available: true,
            version: Some(probed.version.clone()),
            command: Some(probed.display_command()),
            script_found: true,
            script_path: Some(script_str),
            extended_formats,
            native_formats,
            message: format!("{} 已就绪（支持知识库健康体检与 XLSX/PPTX/EPUB/ODT/Notion ZIP 扩展转换）", probed.version),
        },
        Err(_) => PythonRuntimeStatus {
            available: false,
            version: None,
            command: None,
            script_found: true,
            script_path: Some(script_str),
            extended_formats,
            native_formats,
            message: "未检测到可用的 Python 3.9+ 运行时：健康体检与 XLSX/PPTX/EPUB/ODT/Notion ZIP 扩展转换暂未启用；基础写作、数据库、白板与 DOCX/MD/TXT/HTML/CSV/JSON/PDF 原生转换无需 Python 仍可正常使用。".into(),
        },
    }
}

pub fn detect_python_runtime_status() -> PythonRuntimeStatus {
    let candidates = default_python_candidates();
    let script = find_python_bridge_script();
    detect_python_runtime_status_with(&candidates, script)
}

/// Probe a working Python 3.9+ interpreter FIRST (zero side effects), then execute the business
/// task on `tools/vellum_py_bridge.py` strictly ONCE so business errors never cause duplicate writes.
fn run_python_bridge_with(
    candidates: &[(String, Vec<String>)],
    script: Option<PathBuf>,
    subcmd: &str,
    payload: &JsonValue,
) -> Result<JsonValue, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let script = script.ok_or_else(|| {
        "找不到随包 Python 扩展脚本 (tools/vellum_py_bridge.py)，请保留安装目录中的 tools 文件夹".to_string()
    })?;
    let probed = probe_python_candidates(candidates).map_err(|_| {
        "未检测到可用的 Python 3.9+ 运行时（健康体检与 XLSX/PPTX/EPUB/ODT/Notion ZIP 扩展转换需安装 Python 3.9+；基础编辑与 DOCX/MD/TXT/HTML/CSV/JSON/PDF 原生导入导出仍可正常使用）".to_string()
    })?;
    let input_json = serde_json::to_string(payload).map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&probed.program);
    configure_hidden_process(&mut cmd);
    for a in &probed.args {
        cmd.arg(a);
    }
    cmd.arg(&script)
        .arg(subcmd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 {} 失败：{e}", probed.display_command()))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input_json.as_bytes());
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if let Ok(val) = serde_json::from_str::<JsonValue>(&stdout) {
        if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
            return Err(err.to_string());
        }
        if output.status.success() {
            return Ok(val);
        }
    }
    Err(if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("Python 扩展任务退出状态异常 ({})", output.status)
    })
}

fn run_python_bridge(subcmd: &str, payload: &JsonValue) -> Result<JsonValue, String> {
    let candidates = default_python_candidates();
    let script = find_python_bridge_script();
    run_python_bridge_with(&candidates, script, subcmd, payload)
}

pub(crate) fn windows_explorer_raw_arg(raw_path: &str, is_file: bool) -> Result<String, String> {
    let clean = if let Some(net) = raw_path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{net}")
    } else {
        raw_path.strip_prefix(r"\\?\").unwrap_or(raw_path).to_string()
    };
    if clean.trim().is_empty() || clean.contains('"') || clean.contains('\0') {
        return Err("无效的目标路径".into());
    }
    Ok(if is_file {
        format!("/select,\"{clean}\"")
    } else {
        format!("\"{clean}\"")
    })
}

#[cfg(test)]
mod reveal_tests {
    use super::windows_explorer_raw_arg;

    #[test]
    fn builds_explorer_select_args_for_spaces_cjk_commas_and_unc() {
        assert_eq!(
            windows_explorer_raw_arg(r"\\?\C:\Users\Alice\VellumVault\欢迎使用 Vellum.md", true).unwrap(),
            r#"/select,"C:\Users\Alice\VellumVault\欢迎使用 Vellum.md""#
        );
        assert_eq!(
            windows_explorer_raw_arg(r"\\?\D:\Workspace Projects\笔记, 阶段一\会议纪要, 初稿.md", true).unwrap(),
            r#"/select,"D:\Workspace Projects\笔记, 阶段一\会议纪要, 初稿.md""#
        );
        assert_eq!(
            windows_explorer_raw_arg(r"\\?\D:\Workspace Projects\VellumVault\研发路线图", false).unwrap(),
            r#""D:\Workspace Projects\VellumVault\研发路线图""#
        );
        assert_eq!(
            windows_explorer_raw_arg(r"\\?\UNC\server\notes\项目, 2026\index.md", true).unwrap(),
            r#"/select,"\\server\notes\项目, 2026\index.md""#
        );
        assert!(windows_explorer_raw_arg(r#"C:\bad"quote\note.md"#, true).is_err());
    }

    #[test]
    fn python_locator_and_probe_skip_broken_launcher_and_execute_task_once() {
        use super::{
            detect_python_runtime_status_with, find_python_bridge_script_from,
            run_python_bridge_with,
        };
        use serde_json::json;

        let tmp = tempfile::tempdir().unwrap();

        // 1. Packaged script locator prioritizes <exe_dir>/tools over <cwd>/tools and refuses CWD hijack
        let pkg_dir = tmp.path().join("portable");
        let pkg_tools = pkg_dir.join("tools");
        let cwd_dir = tmp.path().join("untrusted_cwd");
        let cwd_tools = cwd_dir.join("tools");
        std::fs::create_dir_all(&pkg_tools).unwrap();
        std::fs::create_dir_all(&cwd_tools).unwrap();
        let pkg_script = pkg_tools.join("vellum_py_bridge.py");
        let cwd_script = cwd_tools.join("vellum_py_bridge.py");
        std::fs::write(&pkg_script, "# packaged").unwrap();
        std::fs::write(&cwd_script, "# cwd").unwrap();
        let pkg_exe = pkg_dir.join("Vellum.exe");
        std::fs::write(&pkg_exe, b"exe").unwrap();

        assert_eq!(
            find_python_bridge_script_from(Some(&pkg_exe), Some(&cwd_dir)).unwrap(),
            pkg_script
        );
        std::fs::remove_file(&pkg_script).unwrap();
        assert!(
            find_python_bridge_script_from(Some(&pkg_exe), Some(&cwd_dir)).is_none(),
            "packaged directory must never fall back to untrusted cwd tools/"
        );

        let cargo_debug = tmp.path().join("target").join("debug");
        std::fs::create_dir_all(cargo_debug.join(".fingerprint")).unwrap();
        std::fs::create_dir_all(cargo_debug.join("deps")).unwrap();
        std::fs::write(cargo_debug.join("WebView2Loader.dll"), b"loader").unwrap();
        let cargo_exe = cargo_debug.join("vellum-server.exe");
        assert_eq!(
            find_python_bridge_script_from(Some(&cargo_exe), Some(&cwd_dir)).unwrap(),
            cwd_script,
            "cargo profile build dir with WebView2Loader.dll must still locate workspace tools/"
        );

        // 2. Environment A: No Python installed -> available = false, clear guidance, zero task execution
        let fake_script = tmp.path().join("bridge_stub.py");
        std::fs::write(&fake_script, "print('{}')").unwrap();
        let no_py_candidates = vec![(
            tmp.path()
                .join("definitely_missing_python_bin")
                .display()
                .to_string(),
            Vec::new(),
        )];
        let status_none =
            detect_python_runtime_status_with(&no_py_candidates, Some(fake_script.clone()));
        assert!(!status_none.available);
        assert!(status_none.script_found);
        assert!(status_none.message.contains("DOCX"));
        assert!(
            run_python_bridge_with(&no_py_candidates, Some(fake_script.clone()), "health", &json!({}))
                .is_err()
        );

        // 3. Environment B & C: Broken launcher (spawns Ok, exits 103) followed by working Python ->
        //    selects working Python, and a business error executes the bridge script strictly ONCE!
        #[cfg(windows)]
        {
            let broken_py = tmp.path().join("broken_py_launcher.cmd");
            std::fs::write(
                &broken_py,
                "@echo off\r\necho No suitable Python runtime found 1>&2\r\nexit /b 103\r\n",
            )
            .unwrap();

            let real_py_status = super::detect_python_runtime_status();
            if real_py_status.available {
                // Build a wrapper .cmd around real Python or cmd mock to prove probe fallback + single execution
                let counter_file = tmp.path().join("run_count.txt");
                let mock_good_py = tmp.path().join("working_python.cmd");
                std::fs::write(
                    &mock_good_py,
                    format!(
                        "@echo off\r\nif \"%~1\"==\"-c\" (\r\n  echo Python 3.12.99\r\n  exit /b 0\r\n)\r\necho run>>\"{}\"\r\necho {{\"error\":\"模拟业务格式错误\"}}\r\nexit /b 1\r\n",
                        counter_file.display()
                    ),
                )
                .unwrap();

                let candidates = vec![
                    (broken_py.display().to_string(), vec!["-3".to_string()]),
                    (mock_good_py.display().to_string(), Vec::new()),
                    (mock_good_py.display().to_string(), Vec::new()),
                ];

                let st = detect_python_runtime_status_with(&candidates, Some(fake_script.clone()));
                assert!(st.available);
                assert_eq!(st.version.as_deref(), Some("Python 3.12.99"));

                let err = run_python_bridge_with(
                    &candidates,
                    Some(fake_script),
                    "import",
                    &json!({"vault_root": tmp.path().display().to_string()}),
                )
                .unwrap_err();
                assert!(err.contains("模拟业务格式错误"), "unexpected err: {err}");
                let runs = std::fs::read_to_string(&counter_file).unwrap();
                assert_eq!(
                    runs.lines().count(),
                    1,
                    "business script must execute strictly ONCE even when it fails"
                );
            }
        }
    }
}
