pub mod server;
pub mod service;
mod startup;
mod study;
mod knowledge;

#[tauri::command]
async fn cmd_study(s: tauri::State<'_, service::VellumService>, req: study::Request) -> Result<serde_json::Value, String> {
    s.study(req).await
}

use serde_json::Value as JsonValue;
use service::{PythonRuntimeStatus, VellumService};
use std::collections::BTreeMap;
use tauri::{Emitter, State};
use vellum_ai::{AiSettings, ChatRequest, ChatResponse, ConnectionTestResult, InlineAiRequest, ProviderProfile};
use vellum_mcp::{JsonRpcRequest, JsonRpcResponse, McpIntegrationInfo};
use vellum_converter::{BatchConvertItemResult, ExportRequest, ExportResponse, ImportRequest, ImportResponse};
use vellum_core::{CanvasDocument, CssSnippet, NoteDocument, PluginManifest, RenameResult, ThemeFile, TrashEntry, VaultInfo, VaultTreeNode};
use vellum_db::{DatabaseConfig, DatabaseQueryResponse, DatabaseRow};
use vellum_index::{BacklinksPanelData, GraphData, IndexedTask, SearchHit, TagCount};
use vellum_sync::{GitCommitEntry, GitStatusInfo, GitSyncOutput, SnapshotDiff, SnapshotMeta};

// ─── Tauri v2 Commands ──────────────────────────────────────────────────────

#[tauri::command]
fn cmd_vault_info(s: State<'_, VellumService>) -> Result<VaultInfo, String> {
    s.vault_info()
}

#[tauri::command]
fn cmd_switch_vault(s: State<'_, VellumService>, path: String) -> Result<VaultInfo, String> {
    s.switch_vault(&path)
}

#[tauri::command]
fn cmd_get_tree(s: State<'_, VellumService>) -> Result<Vec<VaultTreeNode>, String> {
    s.get_tree()
}

#[tauri::command]
fn cmd_read_note(s: State<'_, VellumService>, path: String) -> Result<NoteDocument, String> {
    s.read_note(&path)
}

#[tauri::command]
fn cmd_save_note(
    s: State<'_, VellumService>,
    path: String,
    body: String,
    properties: Option<BTreeMap<String, JsonValue>>,
    raw_override: Option<String>,
    base_raw: Option<String>,
    vault_root: Option<String>,
) -> Result<NoteDocument, String> {
    s.save_note(&path, &body, properties, raw_override.as_deref(), base_raw.as_deref(), vault_root.as_deref())
}

#[tauri::command]
fn cmd_create_note(
    s: State<'_, VellumService>,
    folder: Option<String>,
    title: String,
    body: Option<String>,
    properties: Option<BTreeMap<String, JsonValue>>,
) -> Result<NoteDocument, String> {
    s.create_note(folder.as_deref(), &title, body.as_deref(), properties)
}

#[tauri::command]
fn cmd_create_folder(s: State<'_, VellumService>, path: String) -> Result<String, String> {
    s.create_folder(&path)
}

#[tauri::command]
fn cmd_rename_note(s: State<'_, VellumService>, old_path: String, new_name: String) -> Result<RenameResult, String> {
    s.rename_note(&old_path, &new_name)
}

#[tauri::command]
fn cmd_nest_page(s: State<'_, VellumService>, source_path: String, target_path: String) -> Result<RenameResult, String> {
    s.nest_page_under(&source_path, &target_path)
}

#[tauri::command]
fn cmd_move_to_trash(s: State<'_, VellumService>, path: String) -> Result<TrashEntry, String> {
    s.move_to_trash(&path)
}

#[tauri::command]
fn cmd_list_trash(s: State<'_, VellumService>) -> Result<Vec<TrashEntry>, String> {
    s.list_trash()
}

#[tauri::command]
fn cmd_restore_trash(s: State<'_, VellumService>, id: String) -> Result<String, String> {
    s.restore_from_trash(&id)
}

#[tauri::command]
fn cmd_open_daily_note(s: State<'_, VellumService>, date: Option<String>) -> Result<NoteDocument, String> {
    s.open_daily_note(date.as_deref())
}

#[tauri::command]
fn cmd_list_templates(s: State<'_, VellumService>) -> Result<Vec<(String, String)>, String> {
    s.list_templates()
}

#[tauri::command]
async fn cmd_read_asset(s: State<'_, VellumService>, path: String) -> Result<tauri::ipc::Response, String> {
    let service = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.read_asset_bytes(&path).map(|(bytes, _)| tauri::ipc::Response::new(bytes))
    }).await.map_err(|err| err.to_string())?
}

#[tauri::command]
fn cmd_save_asset(s: State<'_, VellumService>, filename: String, data_base64: String) -> Result<String, String> {
    s.save_asset_base64(&filename, &data_base64)
}

#[tauri::command]
fn cmd_search(s: State<'_, VellumService>, query: String, limit: Option<usize>) -> Result<Vec<SearchHit>, String> {
    s.search(&query, limit.unwrap_or(30))
}

#[tauri::command]
fn cmd_resolve_link(s: State<'_, VellumService>, target: String) -> Result<Option<String>, String> {
    s.resolve_link(&target)
}

#[tauri::command]
fn cmd_get_backlinks(s: State<'_, VellumService>, path: String) -> Result<BacklinksPanelData, String> {
    s.get_backlinks(&path)
}

#[tauri::command]
fn cmd_get_global_graph(s: State<'_, VellumService>, include_orphans: Option<bool>) -> Result<GraphData, String> {
    s.get_global_graph(include_orphans.unwrap_or(true))
}

#[tauri::command]
fn cmd_get_local_graph(s: State<'_, VellumService>, path: String, depth: Option<usize>) -> Result<GraphData, String> {
    s.get_local_graph(&path, depth.unwrap_or(2))
}

#[tauri::command]
fn cmd_list_tags(s: State<'_, VellumService>) -> Result<Vec<TagCount>, String> {
    s.list_tags()
}

#[tauri::command]
fn cmd_list_tasks(s: State<'_, VellumService>, only_open: Option<bool>) -> Result<Vec<IndexedTask>, String> {
    s.list_tasks(only_open.unwrap_or(false))
}

#[tauri::command]
fn cmd_read_canvas(s: State<'_, VellumService>, path: String) -> Result<CanvasDocument, String> {
    s.read_canvas(&path)
}

#[tauri::command]
fn cmd_write_canvas(s: State<'_, VellumService>, path: String, canvas: CanvasDocument, create_only: Option<bool>) -> Result<String, String> {
    s.write_canvas(&path, &canvas, create_only.unwrap_or(false))
}

#[tauri::command]
fn cmd_relation_options(s: State<'_, VellumService>, target: String, records: bool) -> Result<serde_json::Value, String> {
    s.relation_options(&target, records)
}

#[tauri::command]
fn cmd_query_database(s: State<'_, VellumService>, path: String, view_id: Option<String>) -> Result<DatabaseQueryResponse, String> {
    s.query_database(&path, view_id.as_deref())
}

#[tauri::command]
fn cmd_create_database(s: State<'_, VellumService>, folder: String, name: String, icon: Option<String>) -> Result<String, String> {
    s.create_database(&folder, &name, icon)
}

#[tauri::command]
fn cmd_save_database_config(s: State<'_, VellumService>, path: String, config: DatabaseConfig, expected: Option<DatabaseConfig>, vault_root:Option<String>) -> Result<DatabaseConfig, String> {
    s.save_database_config(&path, &config, expected.as_ref(),vault_root.as_deref())
}

#[tauri::command]
fn cmd_create_database_row(
    s: State<'_, VellumService>,
    db_path: String,
    title: String,
    cells: Option<BTreeMap<String, JsonValue>>,
) -> Result<DatabaseRow, String> {
    s.create_database_row(&db_path, &title, cells.unwrap_or_default())
}

#[tauri::command]
fn cmd_update_database_cell(
    s: State<'_, VellumService>,
    db_path: String,
    row_path: String,
    column_id: String,
    value: JsonValue,
    guard: Option<JsonValue>,
) -> Result<(), String> {
    s.update_database_cell(&db_path, &row_path, &column_id, value, guard)
}

#[tauri::command]
fn cmd_export_note(s: State<'_, VellumService>, req: ExportRequest) -> Result<ExportResponse, String> {
    s.export_note(&req)
}

#[tauri::command]
fn cmd_import_file(s: State<'_, VellumService>, req: ImportRequest) -> Result<ImportResponse, String> {
    s.import_file(&req)
}

#[tauri::command]
fn cmd_batch_export(
    s: State<'_, VellumService>,
    note_paths: Vec<String>,
    format: String,
    output_dir: Option<String>,
) -> Result<Vec<BatchConvertItemResult>, String> {
    s.batch_export(&note_paths, &format, output_dir.as_deref())
}

#[tauri::command]
fn cmd_list_snapshots(s: State<'_, VellumService>, path: String) -> Result<Vec<SnapshotMeta>, String> {
    s.list_snapshots(&path)
}

#[tauri::command]
fn cmd_diff_snapshot(s: State<'_, VellumService>, path: String, snapshot_id: String) -> Result<SnapshotDiff, String> {
    s.diff_snapshot(&path, &snapshot_id)
}

#[tauri::command]
fn cmd_restore_snapshot(s: State<'_, VellumService>, path: String, snapshot_id: String) -> Result<NoteDocument, String> {
    s.restore_snapshot(&path, &snapshot_id)
}

#[tauri::command]
fn cmd_create_snapshot(s: State<'_, VellumService>, path: String, label: String) -> Result<Option<SnapshotMeta>, String> {
    s.create_manual_snapshot(&path, &label)
}

#[tauri::command]
fn cmd_git_status(s: State<'_, VellumService>) -> Result<GitStatusInfo, String> {
    s.git_status()
}

#[tauri::command]
fn cmd_git_init(s: State<'_, VellumService>, remote_url: Option<String>) -> Result<GitSyncOutput, String> {
    s.git_init(remote_url.as_deref())
}

#[tauri::command]
fn cmd_git_pull(s: State<'_, VellumService>) -> Result<GitSyncOutput, String> {
    s.git_pull()
}

#[tauri::command]
fn cmd_git_commit_push(s: State<'_, VellumService>, message: String, push: bool) -> Result<GitSyncOutput, String> {
    s.git_commit_and_push(&message, push)
}

#[tauri::command]
fn cmd_git_log(s: State<'_, VellumService>, limit: Option<usize>) -> Result<Vec<GitCommitEntry>, String> {
    s.git_log(limit.unwrap_or(20))
}

#[tauri::command]
fn cmd_list_plugins(s: State<'_, VellumService>) -> Result<Vec<PluginManifest>, String> {
    s.list_plugins()
}

#[tauri::command]
fn cmd_toggle_plugin(s: State<'_, VellumService>, id: String, enabled: bool) -> Result<(), String> {
    s.toggle_plugin(&id, enabled)
}

#[tauri::command]
fn cmd_list_snippets(s: State<'_, VellumService>) -> Result<Vec<CssSnippet>, String> {
    s.list_css_snippets()
}

#[tauri::command]
fn cmd_save_snippet(s: State<'_, VellumService>, name: String, content: String, enabled: bool) -> Result<CssSnippet, String> {
    s.save_css_snippet(&name, &content, enabled)
}

#[tauri::command]
fn cmd_list_themes(s: State<'_, VellumService>) -> Result<Vec<ThemeFile>, String> {
    s.list_themes()
}

#[tauri::command]
fn cmd_get_ai_settings(s: State<'_, VellumService>) -> AiSettings {
    s.get_ai_settings()
}

#[tauri::command]
fn cmd_save_ai_settings(s: State<'_, VellumService>, settings: AiSettings) -> Result<AiSettings, String> {
    s.save_ai_settings(&settings)
}

#[tauri::command]
async fn cmd_ai_fetch_models(s: State<'_, VellumService>, profile: ProviderProfile) -> Result<Vec<String>, String> {
    s.ai_fetch_models(&profile).await
}

#[tauri::command]
async fn cmd_ai_test_connection(s: State<'_, VellumService>, profile: ProviderProfile) -> Result<ConnectionTestResult, String> {
    Ok(s.ai_test_connection(&profile).await)
}

#[tauri::command]
async fn cmd_ai_chat(s: State<'_, VellumService>, req: ChatRequest) -> Result<ChatResponse, String> {
    s.ai_chat(&req).await
}

#[derive(Default)]
struct AiStreams(std::sync::Mutex<BTreeMap<String, tokio::sync::oneshot::Sender<()>>>);

#[tauri::command]
fn cmd_cancel_ai_stream(streams: State<'_, AiStreams>, stream_id: String) {
    if let Some(cancel) = streams.0.lock().unwrap().remove(&stream_id) {
        let _ = cancel.send(());
    }
}

#[tauri::command]
async fn cmd_ai_chat_stream(
    app: tauri::AppHandle,
    s: State<'_, VellumService>,
    streams: State<'_, AiStreams>,
    stream_id: String,
    req: ChatRequest,
) -> Result<ChatResponse, String> {
    let (cancel, stopped) = tokio::sync::oneshot::channel();
    {
        let mut active = streams.0.lock().unwrap();
        if active.contains_key(&stream_id) {
            return Err("重复的问答请求".into());
        }
        active.insert(stream_id.clone(), cancel);
    }
    // Dropping the provider future stops the upstream request even if it is
    // currently waiting for its first token.
    let result = tokio::select! {
        biased;
        _ = stopped => Err("已停止生成".into()),
        result = s.ai_chat_stream(&req, |delta| {
            let _ = app.emit(
                "vellum://ai-chunk",
                serde_json::json!({ "stream_id": stream_id, "text": delta }),
            );
            std::future::ready(())
        }) => result,
    };
    streams.0.lock().unwrap().remove(&stream_id);
    result
}

#[tauri::command]
async fn cmd_ai_inline(s: State<'_, VellumService>, req: InlineAiRequest) -> Result<ChatResponse, String> {
    s.ai_inline(&req).await
}

#[tauri::command]
fn cmd_reveal_in_folder(s: State<'_, VellumService>, path: String, root:String) -> Result<(),String>{
    s.reveal_in_folder(&path,&root)
}

#[tauri::command]
fn cmd_mcp_info(s: State<'_, VellumService>) -> Result<McpIntegrationInfo, String> {
    s.mcp_info()
}

#[tauri::command]
fn cmd_mcp_rpc(s: State<'_, VellumService>, req: JsonRpcRequest) -> Result<Option<JsonRpcResponse>, String> {
    s.mcp_handle(&req)
}

#[tauri::command]
fn cmd_export_database(s: State<'_, VellumService>, db_path: String, format: String) -> Result<ExportResponse, String> {
    s.export_database(&db_path, &format)
}

#[tauri::command]
fn cmd_vault_health(s: State<'_, VellumService>) -> Result<JsonValue, String> {
    s.vault_health()
}

#[tauri::command]
fn cmd_python_status(s: State<'_, VellumService>) -> PythonRuntimeStatus {
    s.python_status()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Err(message) = run_desktop() {
        startup::report_error(&message);
        std::process::exit(1);
    }
}

fn run_desktop() -> Result<(), String> {
    let vault_path = vellum_core::default_vault_path()?;
    let service = VellumService::new(&vault_path)
        .map_err(|err| format!("无法打开笔记库\n{}\n\n{}\n\n请检查目录是否可用并允许写入，或通过 VELLUM_VAULT 指定可写的笔记库。", vault_path.display(), err))?;

    tauri::Builder::default()
        .manage(service.clone())
        .manage(AiStreams::default())
        .setup(move |app| {
            let handle = app.handle().clone();
            let mut rx = service.subscribe_changes();
            tauri::async_runtime::spawn(async move {
                while let Ok(changed) = rx.recv().await {
                    let _ = handle.emit("vellum://vault-changed", changed);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            cmd_vault_info,
            cmd_switch_vault,
            cmd_get_tree,
            cmd_read_note,
            cmd_save_note,
            cmd_create_note,
            cmd_create_folder,
            cmd_rename_note,
            cmd_nest_page,
            cmd_move_to_trash,
            cmd_list_trash,
            cmd_restore_trash,
            cmd_open_daily_note,
            cmd_list_templates,
            cmd_save_asset,
            cmd_read_asset,
            cmd_search,
            cmd_resolve_link,
            cmd_get_backlinks,
            cmd_get_global_graph,
            cmd_get_local_graph,
            cmd_list_tags,
            cmd_list_tasks,
            cmd_read_canvas,
            cmd_write_canvas,
            cmd_query_database,
            cmd_relation_options,
            cmd_create_database,
            cmd_save_database_config,
            cmd_create_database_row,
            cmd_update_database_cell,
            cmd_export_note,
            cmd_import_file,
            cmd_study,
            cmd_batch_export,
            cmd_list_snapshots,
            cmd_diff_snapshot,
            cmd_restore_snapshot,
            cmd_create_snapshot,
            cmd_git_status,
            cmd_git_init,
            cmd_git_pull,
            cmd_git_commit_push,
            cmd_git_log,
            cmd_list_plugins,
            cmd_toggle_plugin,
            cmd_list_snippets,
            cmd_save_snippet,
            cmd_list_themes,
            cmd_get_ai_settings,
            cmd_save_ai_settings,
            cmd_ai_fetch_models,
            cmd_ai_test_connection,
            cmd_ai_chat,
            cmd_ai_chat_stream,
            cmd_cancel_ai_stream,
            cmd_ai_inline,
            cmd_reveal_in_folder,
            cmd_mcp_info,
            cmd_mcp_rpc,
            cmd_export_database,
            cmd_vault_health,
            cmd_python_status,
        ])
        .run(tauri::generate_context!())
        .map_err(|err| {
            format!(
                "无法启动桌面窗口。请确认系统已安装 Microsoft Edge WebView2 Runtime，且与 Vellum.exe 同目录的 WebView2Loader.dll 完整存在。\n\n{err}"
            )
        })
}
