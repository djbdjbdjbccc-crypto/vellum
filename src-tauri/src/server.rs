use crate::service::{PythonRuntimeStatus, VellumService};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use std::collections::BTreeMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::ServeDir;
use uuid::Uuid;
use vellum_ai::{AiSettings, ChatRequest, InlineAiRequest, ProviderProfile};
use vellum_mcp::{JsonRpcRequest, McpIntegrationInfo};
use vellum_converter::{ExportRequest, ImportRequest};
use vellum_core::CanvasDocument;
use vellum_db::DatabaseConfig;

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<JsonValue>)>;

#[derive(Clone)]
struct ServerGuard {
    session_token: String,
    strict_token: Option<String>,
    allow_dev_origin: bool,
}

fn env_truthy(name: &str) -> bool {
    std::env::var(name)
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
}

impl ServerGuard {
    fn new(strict_token: Option<String>, allow_dev_origin: bool) -> Self {
        let session_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let strict_token = strict_token.and_then(|s| {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
        Self {
            session_token,
            strict_token,
            allow_dev_origin,
        }
    }
}

fn err_resp(msg: String) -> (StatusCode, Json<JsonValue>) {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": msg })))
}

pub fn build_router(service: VellumService, static_dir: Option<PathBuf>) -> Router {
    let strict_token = std::env::var("VELLUM_API_TOKEN").ok();
    let allow_dev_origin = cfg!(debug_assertions) || env_truthy("VELLUM_ALLOW_DEV_ORIGIN");
    build_router_with_options(service, static_dir, strict_token, allow_dev_origin)
}

pub fn build_router_with_token(
    service: VellumService,
    static_dir: Option<PathBuf>,
    strict_token: Option<String>,
) -> Router {
    build_router_with_options(
        service,
        static_dir,
        strict_token,
        cfg!(debug_assertions) || env_truthy("VELLUM_ALLOW_DEV_ORIGIN"),
    )
}

pub fn build_router_with_options(
    service: VellumService,
    static_dir: Option<PathBuf>,
    strict_token: Option<String>,
    allow_dev_origin: bool,
) -> Router {
    let guard = ServerGuard::new(strict_token, allow_dev_origin);
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, parts| {
            let Ok(origin_str) = origin.to_str() else {
                return false;
            };
            let host = parts.headers.get(header::HOST).and_then(|h| h.to_str().ok());
            api_origin_allowed(origin_str, host, allow_dev_origin)
        }))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::ACCEPT,
            header::AUTHORIZATION,
            HeaderName::from_static("x-vellum-token"),
            HeaderName::from_static("mcp-protocol-version"),
        ])
        .expose_headers([HeaderName::from_static("mcp-protocol-version")])
        .allow_credentials(true);

    let session_guard = guard.clone();
    let mut router = Router::new()
        // Local session handshake
        .route(
            "/api/session",
            get(move |req: axum::extract::Request| {
                let g = session_guard.clone();
                async move { session_handshake(req, g) }
            }),
        )
        // Vault & Tree
        .route("/api/vault/info", get(vault_info))
        .route("/api/vault/switch", post(switch_vault))
        .route("/api/vault/tree", get(get_tree))
        .route("/api/vault/rebuild-index", post(rebuild_index))
        .route("/api/vault/health", get(vault_health))
        .route("/api/python/status", get(python_status))
        .route("/api/events", get(vault_events_sse))
        .route("/api/assets/{*path}", get(serve_asset))
        // Notes
        .route("/api/notes/read", get(read_note))
        .route("/api/notes/save", post(save_note))
        .route("/api/notes/create", post(create_note))
        .route("/api/notes/folder", post(create_folder))
        .route("/api/notes/rename", post(rename_note))
        .route("/api/notes/nest", post(nest_page))
        .route("/api/notes/trash", post(move_to_trash))
        .route("/api/trash/list", get(list_trash))
        .route("/api/trash/restore", post(restore_trash))
        .route("/api/notes/daily", post(open_daily_note))
        .route("/api/templates/list", get(list_templates))
        .route("/api/assets/upload", post(upload_asset).layer(axum::extract::DefaultBodyLimit::max(45 * 1024 * 1024)))
        // Search, Backlinks, Graph, Tags, Tasks
        .route("/api/search", get(search_notes))
        .route("/api/links/resolve", get(resolve_link))
        .route("/api/backlinks", get(get_backlinks))
        .route("/api/graph/global", get(get_global_graph))
        .route("/api/graph/local", get(get_local_graph))
        .route("/api/tags", get(list_tags))
        .route("/api/tasks", get(list_tasks))
        // Canvas
        .route("/api/canvas/read", get(read_canvas))
        .route("/api/canvas/write", post(write_canvas))
        // Database
        .route("/api/db/query", get(query_db))
        .route("/api/db/relations", get(relation_options))
        .route("/api/db/create", post(create_db))
        .route("/api/db/config", post(save_db_config))
        .route("/api/db/row/create", post(create_db_row))
        .route("/api/db/cell/update", post(update_db_cell))
        .route("/api/db/export", post(export_db))
        // One-Click Document Converter
        .route("/api/convert/export", post(export_note))
        .route("/api/convert/import", post(import_file))
        .route("/api/study", post(study))
        .route("/api/convert/batch-export", post(batch_export))
        // History & Git Sync
        .route("/api/history/list", get(list_snapshots))
        .route("/api/history/diff", get(diff_snapshot))
        .route("/api/history/restore", post(restore_snapshot))
        .route("/api/history/create", post(create_snapshot))
        .route("/api/git/status", get(git_status))
        .route("/api/git/init", post(git_init))
        .route("/api/git/pull", post(git_pull))
        .route("/api/git/commit-push", post(git_commit_push))
        .route("/api/git/log", get(git_log))
        // Plugins, Themes & Snippets
        .route("/api/plugins/list", get(list_plugins))
        .route("/api/plugins/toggle", post(toggle_plugin))
        .route("/api/snippets/list", get(list_snippets))
        .route("/api/snippets/save", post(save_snippet))
        .route("/api/themes/list", get(list_themes))
        // AI Provider/Relay Hub & Copilot
        .route("/api/ai/settings", get(get_ai_settings).post(save_ai_settings))
        .route("/api/ai/models", post(ai_fetch_models))
        .route("/api/ai/test", post(ai_test_connection))
        .route("/api/ai/chat", post(ai_chat))
        .route("/api/ai/chat/stream", post(ai_chat_stream))
        .route("/api/ai/inline", post(ai_inline))
        // MCP Streamable HTTP & IDE Adapter Info
        .route("/mcp", post(mcp_rpc))
        .route("/api/mcp/rpc", post(mcp_rpc))
        .route("/api/mcp/info", get(mcp_info))
        .with_state(service);

    if let Some(dir) = static_dir.filter(|d| has_valid_web_index(d)) {
        router = router.fallback_service(ServeDir::new(dir));
    } else {
        router = router.fallback(missing_web_dist_fallback);
    }

    router
        .layer(cors)
        .layer(axum::middleware::from_fn_with_state(guard, guard_local_request))
        .layer(axum::middleware::from_fn(check_mcp))
}

pub async fn start_http_server(
    service: VellumService,
    port: u16,
    static_dir: Option<PathBuf>,
) -> Result<(), String> {
    let app = build_router(service, static_dir);
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed binding {addr}: {e}"))?;
    tracing::info!("Vellum Rust backend listening on http://{addr}");
    axum::serve(listener, app)
        .await
        .map_err(|e| e.to_string())
}

// ─── Handler implementations ────────────────────────────────────────────────

#[derive(Deserialize)]
struct PathQuery {
    path: String,
}

async fn vault_info(State(s): State<VellumService>) -> ApiResult<vellum_core::VaultInfo> {
    s.vault_info().map(Json).map_err(err_resp)
}

async fn study(State(s): State<VellumService>, Json(req): Json<crate::study::Request>) -> ApiResult<JsonValue> {
    s.study(req).await.map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct SwitchVaultReq {
    path: String,
}
async fn switch_vault(
    State(s): State<VellumService>,
    Json(req): Json<SwitchVaultReq>,
) -> ApiResult<vellum_core::VaultInfo> {
    s.switch_vault(&req.path).map(Json).map_err(err_resp)
}

async fn get_tree(State(s): State<VellumService>) -> ApiResult<Vec<vellum_core::VaultTreeNode>> {
    s.get_tree().map(Json).map_err(err_resp)
}

async fn rebuild_index(State(s): State<VellumService>) -> ApiResult<JsonValue> {
    s.rebuild_index()
        .map(|n| Json(json!({ "indexed": n })))
        .map_err(err_resp)
}

async fn read_note(
    State(s): State<VellumService>,
    Query(q): Query<PathQuery>,
) -> ApiResult<vellum_core::NoteDocument> {
    s.read_note(&q.path).map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct SaveNoteReq {
    path: String,
    body: String,
    properties: Option<BTreeMap<String, JsonValue>>,
    raw_override: Option<String>,
    base_raw: Option<String>,
    vault_root: Option<String>,
}
async fn save_note(
    State(s): State<VellumService>,
    Json(req): Json<SaveNoteReq>,
) -> ApiResult<vellum_core::NoteDocument> {
    s.save_note(&req.path, &req.body, req.properties, req.raw_override.as_deref(), req.base_raw.as_deref(), req.vault_root.as_deref())
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct CreateNoteReq {
    folder: Option<String>,
    title: String,
    body: Option<String>,
    properties: Option<BTreeMap<String, JsonValue>>,
}
async fn create_note(
    State(s): State<VellumService>,
    Json(req): Json<CreateNoteReq>,
) -> ApiResult<vellum_core::NoteDocument> {
    s.create_note(req.folder.as_deref(), &req.title, req.body.as_deref(), req.properties)
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct CreateFolderReq {
    path: String,
}
async fn create_folder(
    State(s): State<VellumService>,
    Json(req): Json<CreateFolderReq>,
) -> ApiResult<JsonValue> {
    s.create_folder(&req.path)
        .map(|p| Json(json!({ "path": p })))
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct RenameReq {
    old_path: String,
    new_name: String,
}
async fn rename_note(
    State(s): State<VellumService>,
    Json(req): Json<RenameReq>,
) -> ApiResult<vellum_core::RenameResult> {
    s.rename_note(&req.old_path, &req.new_name)
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct NestReq {
    source_path: String,
    target_path: String,
}
async fn nest_page(
    State(s): State<VellumService>,
    Json(req): Json<NestReq>,
) -> ApiResult<vellum_core::RenameResult> {
    s.nest_page_under(&req.source_path, &req.target_path)
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct TrashReq {
    path: String,
}
async fn move_to_trash(
    State(s): State<VellumService>,
    Json(req): Json<TrashReq>,
) -> ApiResult<vellum_core::TrashEntry> {
    s.move_to_trash(&req.path).map(Json).map_err(err_resp)
}

async fn list_trash(State(s): State<VellumService>) -> ApiResult<Vec<vellum_core::TrashEntry>> {
    s.list_trash().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct RestoreTrashReq {
    id: String,
}
async fn restore_trash(
    State(s): State<VellumService>,
    Json(req): Json<RestoreTrashReq>,
) -> ApiResult<JsonValue> {
    s.restore_from_trash(&req.id)
        .map(|p| Json(json!({ "path": p })))
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct DailyReq {
    date: Option<String>,
}
async fn open_daily_note(
    State(s): State<VellumService>,
    Json(req): Json<DailyReq>,
) -> ApiResult<vellum_core::NoteDocument> {
    s.open_daily_note(req.date.as_deref())
        .map(Json)
        .map_err(err_resp)
}

async fn list_templates(State(s): State<VellumService>) -> ApiResult<Vec<(String, String)>> {
    s.list_templates().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct UploadAssetReq {
    filename: String,
    data_base64: String,
}
async fn upload_asset(
    State(s): State<VellumService>,
    Json(req): Json<UploadAssetReq>,
) -> ApiResult<JsonValue> {
    s.save_asset_base64(&req.filename, &req.data_base64)
        .map(|p| Json(json!({ "path": p })))
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
    limit: Option<usize>,
}
async fn search_notes(
    State(s): State<VellumService>,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Vec<vellum_index::SearchHit>> {
    s.search(q.q.as_deref().unwrap_or(""), q.limit.unwrap_or(30))
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct TargetQuery {
    target: String,
}
async fn resolve_link(
    State(s): State<VellumService>,
    Query(q): Query<TargetQuery>,
) -> ApiResult<JsonValue> {
    s.resolve_link(&q.target)
        .map(|p| Json(json!({ "path": p })))
        .map_err(err_resp)
}

async fn get_backlinks(
    State(s): State<VellumService>,
    Query(q): Query<PathQuery>,
) -> ApiResult<vellum_index::BacklinksPanelData> {
    s.get_backlinks(&q.path).map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct GlobalGraphQuery {
    orphans: Option<bool>,
}
async fn get_global_graph(
    State(s): State<VellumService>,
    Query(q): Query<GlobalGraphQuery>,
) -> ApiResult<vellum_index::GraphData> {
    s.get_global_graph(q.orphans.unwrap_or(true))
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct LocalGraphQuery {
    path: String,
    depth: Option<usize>,
}
async fn get_local_graph(
    State(s): State<VellumService>,
    Query(q): Query<LocalGraphQuery>,
) -> ApiResult<vellum_index::GraphData> {
    s.get_local_graph(&q.path, q.depth.unwrap_or(2))
        .map(Json)
        .map_err(err_resp)
}

async fn list_tags(State(s): State<VellumService>) -> ApiResult<Vec<vellum_index::TagCount>> {
    s.list_tags().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct TasksQuery {
    open_only: Option<bool>,
}
async fn list_tasks(
    State(s): State<VellumService>,
    Query(q): Query<TasksQuery>,
) -> ApiResult<Vec<vellum_index::IndexedTask>> {
    s.list_tasks(q.open_only.unwrap_or(false))
        .map(Json)
        .map_err(err_resp)
}

async fn read_canvas(
    State(s): State<VellumService>,
    Query(q): Query<PathQuery>,
) -> ApiResult<CanvasDocument> {
    s.read_canvas(&q.path).map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct WriteCanvasReq {
    path: String,
    canvas: CanvasDocument,
    #[serde(default)]
    create_only: bool,
}
async fn write_canvas(
    State(s): State<VellumService>,
    Json(req): Json<WriteCanvasReq>,
) -> ApiResult<JsonValue> {
    s.write_canvas(&req.path, &req.canvas, req.create_only)
        .map(|p| Json(json!({ "path": p })))
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct RelationParams {
    target: String,
    records: bool,
}
async fn relation_options(
    State(s): State<VellumService>,
    Query(q): Query<RelationParams>,
) -> ApiResult<JsonValue> {
    s.relation_options(&q.target, q.records).map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct DbQueryParams {
    path: String,
    view: Option<String>,
}
async fn query_db(
    State(s): State<VellumService>,
    Query(q): Query<DbQueryParams>,
) -> ApiResult<vellum_db::DatabaseQueryResponse> {
    s.query_database(&q.path, q.view.as_deref())
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct CreateDbReq {
    folder: String,
    name: String,
    icon: Option<String>,
}
async fn create_db(
    State(s): State<VellumService>,
    Json(req): Json<CreateDbReq>,
) -> ApiResult<JsonValue> {
    s.create_database(&req.folder, &req.name, req.icon)
        .map(|p| Json(json!({ "path": p })))
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct SaveDbCfgReq {
    path: String,
    expected: Option<DatabaseConfig>,
    vault_root: Option<String>,
    config: DatabaseConfig,
}
async fn save_db_config(
    State(s): State<VellumService>,
    Json(req): Json<SaveDbCfgReq>,
) -> ApiResult<DatabaseConfig> {
    s.save_database_config(&req.path, &req.config,req.expected.as_ref(),req.vault_root.as_deref())
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct CreateRowReq {
    db_path: String,
    title: String,
    cells: Option<BTreeMap<String, JsonValue>>,
}
async fn create_db_row(
    State(s): State<VellumService>,
    Json(req): Json<CreateRowReq>,
) -> ApiResult<vellum_db::DatabaseRow> {
    s.create_database_row(&req.db_path, &req.title, req.cells.unwrap_or_default())
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct UpdateCellReq {
    db_path: String,
    row_path: String,
    column_id: String,
    value: JsonValue,
    guard: Option<JsonValue>,
}
async fn update_db_cell(
    State(s): State<VellumService>,
    Json(req): Json<UpdateCellReq>,
) -> ApiResult<JsonValue> {
    s.update_database_cell(&req.db_path, &req.row_path, &req.column_id, req.value, req.guard)
        .map(|_| Json(json!({ "ok": true })))
        .map_err(err_resp)
}

async fn export_note(
    State(s): State<VellumService>,
    Json(req): Json<ExportRequest>,
) -> ApiResult<vellum_converter::ExportResponse> {
    s.export_note(&req).map(Json).map_err(err_resp)
}

async fn import_file(
    State(s): State<VellumService>,
    Json(req): Json<ImportRequest>,
) -> ApiResult<vellum_converter::ImportResponse> {
    s.import_file_http(&req).map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct BatchExportReq {
    note_paths: Vec<String>,
    format: String,
    output_dir: Option<String>,
}
async fn batch_export(
    State(s): State<VellumService>,
    Json(req): Json<BatchExportReq>,
) -> ApiResult<Vec<vellum_converter::BatchConvertItemResult>> {
    s.batch_export(&req.note_paths, &req.format, req.output_dir.as_deref())
        .map(Json)
        .map_err(err_resp)
}

async fn list_snapshots(
    State(s): State<VellumService>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Vec<vellum_sync::SnapshotMeta>> {
    s.list_snapshots(&q.path).map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct DiffQuery {
    path: String,
    snapshot_id: String,
}
async fn diff_snapshot(
    State(s): State<VellumService>,
    Query(q): Query<DiffQuery>,
) -> ApiResult<vellum_sync::SnapshotDiff> {
    s.diff_snapshot(&q.path, &q.snapshot_id)
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct RestoreSnapReq {
    path: String,
    snapshot_id: String,
}
async fn restore_snapshot(
    State(s): State<VellumService>,
    Json(req): Json<RestoreSnapReq>,
) -> ApiResult<vellum_core::NoteDocument> {
    s.restore_snapshot(&req.path, &req.snapshot_id)
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct CreateSnapReq {
    path: String,
    label: String,
}
async fn create_snapshot(
    State(s): State<VellumService>,
    Json(req): Json<CreateSnapReq>,
) -> ApiResult<Option<vellum_sync::SnapshotMeta>> {
    s.create_manual_snapshot(&req.path, &req.label)
        .map(Json)
        .map_err(err_resp)
}

async fn git_status(State(s): State<VellumService>) -> ApiResult<vellum_sync::GitStatusInfo> {
    s.git_status().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct GitInitReq {
    remote_url: Option<String>,
}
async fn git_init(
    State(s): State<VellumService>,
    Json(req): Json<GitInitReq>,
) -> ApiResult<vellum_sync::GitSyncOutput> {
    s.git_init(req.remote_url.as_deref())
        .map(Json)
        .map_err(err_resp)
}

async fn git_pull(State(s): State<VellumService>) -> ApiResult<vellum_sync::GitSyncOutput> {
    s.git_pull().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct GitCommitPushReq {
    message: String,
    push: bool,
}
async fn git_commit_push(
    State(s): State<VellumService>,
    Json(req): Json<GitCommitPushReq>,
) -> ApiResult<vellum_sync::GitSyncOutput> {
    s.git_commit_and_push(&req.message, req.push)
        .map(Json)
        .map_err(err_resp)
}

#[derive(Deserialize)]
struct LimitQuery {
    limit: Option<usize>,
}
async fn git_log(
    State(s): State<VellumService>,
    Query(q): Query<LimitQuery>,
) -> ApiResult<Vec<vellum_sync::GitCommitEntry>> {
    s.git_log(q.limit.unwrap_or(20)).map(Json).map_err(err_resp)
}

async fn list_plugins(State(s): State<VellumService>) -> ApiResult<Vec<vellum_core::PluginManifest>> {
    s.list_plugins().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct TogglePluginReq {
    id: String,
    enabled: bool,
}
async fn toggle_plugin(
    State(s): State<VellumService>,
    Json(req): Json<TogglePluginReq>,
) -> ApiResult<JsonValue> {
    s.toggle_plugin(&req.id, req.enabled)
        .map(|_| Json(json!({ "ok": true })))
        .map_err(err_resp)
}

async fn list_snippets(State(s): State<VellumService>) -> ApiResult<Vec<vellum_core::CssSnippet>> {
    s.list_css_snippets().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct SaveSnippetReq {
    name: String,
    content: String,
    enabled: bool,
}
async fn save_snippet(
    State(s): State<VellumService>,
    Json(req): Json<SaveSnippetReq>,
) -> ApiResult<vellum_core::CssSnippet> {
    s.save_css_snippet(&req.name, &req.content, req.enabled)
        .map(Json)
        .map_err(err_resp)
}

async fn list_themes(State(s): State<VellumService>) -> ApiResult<Vec<vellum_core::ThemeFile>> {
    s.list_themes().map(Json).map_err(err_resp)
}

async fn get_ai_settings(State(s): State<VellumService>) -> Json<AiSettings> {
    Json(s.get_ai_settings())
}

async fn save_ai_settings(
    State(s): State<VellumService>,
    Json(settings): Json<AiSettings>,
) -> ApiResult<AiSettings> {
    s.save_ai_settings(&settings).map(Json).map_err(err_resp)
}

async fn ai_fetch_models(
    State(s): State<VellumService>,
    Json(profile): Json<ProviderProfile>,
) -> ApiResult<Vec<String>> {
    s.ai_fetch_models(&profile).await.map(Json).map_err(err_resp)
}

async fn ai_test_connection(
    State(s): State<VellumService>,
    Json(profile): Json<ProviderProfile>,
) -> Json<vellum_ai::ConnectionTestResult> {
    Json(s.ai_test_connection(&profile).await)
}

async fn ai_chat(
    State(s): State<VellumService>,
    Json(req): Json<ChatRequest>,
) -> ApiResult<vellum_ai::ChatResponse> {
    s.ai_chat(&req).await.map(Json).map_err(err_resp)
}

async fn ai_chat_stream(
    State(s): State<VellumService>,
    Json(req): Json<ChatRequest>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(64);
    tokio::spawn(async move {
        // Backpressure must reach the provider. A full queue is not a reason
        // to discard tokens, and dropping the SSE reader cancels the HTTP call.
        let tx_chunk = &tx;
        let res = tokio::select! {
            biased;
            _ = tx.closed() => return,
            result = s.ai_chat_stream(&req, |delta| async move {
                let payload = json!({ "type": "delta", "text": delta }).to_string();
                let _ = tx_chunk.send(Ok(Event::default().data(payload))).await;
            }) => result,
        };

        match res {
            Ok(done) => {
                let payload = json!({
                    "type": "done",
                    "model": done.model,
                    "latency_ms": done.latency_ms,
                    "citations": done.citations
                })
                .to_string();
                let _ = tx.send(Ok(Event::default().data(payload))).await;
            }
            Err(err) => {
                let payload = json!({ "type": "error", "error": err }).to_string();
                let _ = tx.send(Ok(Event::default().data(payload))).await;
            }
        }
    });

    let stream = ReceiverStream::new(rx);
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn ai_inline(
    State(s): State<VellumService>,
    Json(req): Json<InlineAiRequest>,
) -> ApiResult<vellum_ai::ChatResponse> {
    s.ai_inline(&req).await.map(Json).map_err(err_resp)
}

async fn mcp_info(State(s): State<VellumService>) -> ApiResult<McpIntegrationInfo> {
    s.mcp_info().map(Json).map_err(err_resp)
}

async fn python_status(State(s): State<VellumService>) -> Json<PythonRuntimeStatus> {
    Json(s.python_status())
}

async fn mcp_rpc(State(s):State<VellumService>,Json(req):Json<JsonRpcRequest>)->axum::response::Response{
    let version=(req.method=="initialize").then(||vellum_mcp::negotiate(req.params.as_ref().and_then(|p|p["protocolVersion"].as_str())));
    let mut response=match s.mcp_handle(&req){
        Ok(Some(r))=>Json(r).into_response(),
        Ok(None)=>StatusCode::ACCEPTED.into_response(),
        Err(e)=>err_resp(e).into_response()
    };
    if let Some(v)=version{response.headers_mut().insert("mcp-protocol-version",axum::http::HeaderValue::from_static(v));}
    response
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn split_host_port(host: &str) -> Option<(&str, Option<u16>)> {
    if host.starts_with('[') {
        let end = host.find(']')?;
        let addr = &host[..=end];
        let rest = &host[end + 1..];
        if rest.is_empty() {
            return Some((addr, None));
        }
        let port_str = rest.strip_prefix(':')?;
        if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let port = port_str.parse::<u16>().ok()?;
        return Some((addr, Some(port)));
    }
    if let Some((addr, port_str)) = host.rsplit_once(':') {
        if addr.contains(':') || port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let port = port_str.parse::<u16>().ok()?;
        Some((addr, Some(port)))
    } else {
        Some((host, None))
    }
}

fn local_host(host: &str) -> bool {
    let Some((addr, _)) = split_host_port(host) else {
        return false;
    };
    addr.eq_ignore_ascii_case("localhost") || addr == "127.0.0.1" || addr == "[::1]"
}

fn local_origin(origin: &str) -> bool {
    if matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    let Some((scheme, host)) = origin.split_once("://") else {
        return false;
    };
    if !matches!(scheme, "http" | "https") || host.contains(['/', '?', '#', '@']) {
        return false;
    }
    local_host(host)
}

fn api_origin_allowed(origin: &str, req_host: Option<&str>, allow_dev_origin: bool) -> bool {
    if !local_origin(origin) {
        return false;
    }
    if matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    let Some((_, origin_host)) = origin.split_once("://") else {
        return false;
    };
    let Some((_, origin_port)) = split_host_port(origin_host) else {
        return false;
    };
    // Allow Vite local dev server (:1420) ONLY in debug builds or when VELLUM_ALLOW_DEV_ORIGIN=1.
    if allow_dev_origin && origin_port == Some(1420) {
        return true;
    }
    // Otherwise require the origin port to match the server's own Host port (isolating other local apps).
    match req_host.and_then(split_host_port) {
        Some((_, req_port)) => origin_port == req_port,
        None => true,
    }
}

fn referer_origin(referer: &str) -> Option<&str> {
    let (scheme, rest) = referer.split_once("://")?;
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    Some(&referer[..scheme.len() + 3 + authority_end])
}

fn extract_request_token(headers: &axum::http::HeaderMap) -> Option<String> {
    if let Some(tok) = headers
        .get("x-vellum-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(tok.to_string());
    }
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(bearer) = auth
            .strip_prefix("Bearer ")
            .or_else(|| auth.strip_prefix("bearer "))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(bearer.to_string());
        }
    }
    for cookie_hdr in headers.get_all(header::COOKIE) {
        if let Ok(raw) = cookie_hdr.to_str() {
            for part in raw.split(';') {
                if let Some((k, v)) = part.trim().split_once('=') {
                    if k.trim() == "vellum_session" && !v.trim().is_empty() {
                        return Some(v.trim().to_string());
                    }
                }
            }
        }
    }
    None
}

fn session_handshake(
    req: axum::extract::Request,
    guard: ServerGuard,
) -> axum::response::Response {
    if let Some(ref strict) = guard.strict_token {
        let ok = extract_request_token(req.headers())
            .is_some_and(|tok| ct_eq(tok.as_bytes(), strict.as_bytes()));
        if !ok {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({
                    "error": "需要有效的 VELLUM_API_TOKEN 令牌",
                    "token_required": true
                })),
            )
                .into_response();
        }
        return Json(json!({ "token_required": true, "authenticated": true })).into_response();
    }

    let cookie = format!(
        "vellum_session={}; HttpOnly; SameSite=Strict; Path=/api",
        guard.session_token
    );
    let mut resp = Json(json!({
        "token": guard.session_token,
        "token_required": false,
        "authenticated": true
    }))
    .into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, hv);
    }
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn is_symlink_entry(path: &std::path::Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

pub fn has_valid_web_index(dir: &std::path::Path) -> bool {
    !is_symlink_entry(dir)
        && dir.is_dir()
        && !is_symlink_entry(&dir.join("index.html"))
        && dir.join("index.html").is_file()
}

/// Locate the Web frontend `dist` directory containing `index.html`.
/// Priority:
/// 1. Explicit path (`--web-dist` or `VELLUM_WEB_DIST`); fails immediately if invalid.
/// 2. Packaged directory alongside `vellum-server` (`<exe_dir>/dist`, `<exe_dir>/resources/dist`, `<exe_dir>/_up_/dist`).
/// 3. Source-checkout fallback (`<exe_dir>/../../dist` or `<cwd>/dist`) ONLY when not running inside a packaged portable folder.
pub fn resolve_web_dist_dir(
    explicit: Option<&std::path::Path>,
    exe_path: Option<&std::path::Path>,
    cwd: Option<&std::path::Path>,
) -> Result<PathBuf, String> {
    if let Some(raw) = explicit.filter(|p| !p.as_os_str().is_empty()) {
        let candidate = if raw.is_absolute() {
            raw.to_path_buf()
        } else if let Some(base) = cwd {
            base.join(raw)
        } else {
            raw.to_path_buf()
        };
        if has_valid_web_index(&candidate) {
            return Ok(candidate);
        }
        return Err(format!(
            "指定的 Web 前端静态资源目录无效或缺少 index.html：{}",
            candidate.display()
        ));
    }

    let mut checked = Vec::new();
    let exe_dir = exe_path.and_then(|p| p.parent());
    if let Some(dir) = exe_dir {
        for sub in [
            dir.join("dist"),
            dir.join("resources").join("dist"),
            dir.join("_up_").join("dist"),
        ] {
            if has_valid_web_index(&sub) {
                return Ok(sub);
            }
            checked.push(sub);
        }
    }

    let is_packaged_dir = exe_dir.is_some_and(|dir| {
        let is_cargo_profile = dir.join(".fingerprint").is_dir() && dir.join("deps").is_dir();
        !is_cargo_profile
            && (dir.join("WebView2Loader.dll").exists() || dir.join("Vellum.exe").exists())
    });
    if !is_packaged_dir {
        if let Some(target_root_dist) = exe_dir
            .and_then(|d| d.parent())
            .filter(|p| p.file_name().is_some_and(|n| n == "target"))
            .and_then(|p| p.parent())
            .map(|r| r.join("dist"))
        {
            if has_valid_web_index(&target_root_dist) {
                return Ok(target_root_dist);
            }
            checked.push(target_root_dist);
        }
        if let Some(cwd_dist) = cwd.map(|c| c.join("dist")) {
            if has_valid_web_index(&cwd_dist) {
                return Ok(cwd_dist);
            }
            checked.push(cwd_dist);
        }
    }

    let searched = if checked.is_empty() {
        "（未提供可用路径）".to_string()
    } else {
        checked
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join("；")
    };
    Err(format!(
        "未找到 Web 前端静态资源 (dist/index.html)。已检查：{searched}。便携包请保留与 vellum-server.exe 同目录的 dist 文件夹；源码运行请先执行 npm run build 或通过 VELLUM_WEB_DIST 指定目录。"
    ))
}

async fn missing_web_dist_fallback(
    uri: axum::http::Uri,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    if uri.path().starts_with("/api/") {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("未找到接口：{}", uri.path()) })),
        )
            .into_response();
    }
    let msg = "未找到随包 Web 前端静态资源 (dist/index.html)。若使用便携包，请保留与 vellum-server.exe 同级的 dist 文件夹；若从源码运行，请先执行 npm run build 或通过 VELLUM_WEB_DIST 指定静态资源目录。当前本机 /api 与 /mcp 接口仍正常在线。";
    let wants_json = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.contains("application/json") && !a.contains("text/html"));
    if wants_json {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": msg, "api_available": true })),
        )
            .into_response();
    }
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>Vellum Web 静态资源缺失</title>\
         <style>body{{font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:8vh auto;padding:0 24px;line-height:1.65;color:#1f2328}}code{{background:#f3f4f6;padding:2px 6px;border-radius:4px}}</style></head>\
         <body><h1>未找到 Web 前端静态资源</h1><p>{msg}</p>\
         <ul><li>便携包：请完整解压压缩包，保留与 <code>vellum-server.exe</code> 同目录的 <code>dist</code> 文件夹。</li>\
         <li>源码开发：请先运行 <code>npm run build</code>，或使用 <code>.\\scripts\\start-vellum.ps1 -Mode web</code> 启动。</li></ul></body></html>"
    );
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        html,
    )
        .into_response()
}

const WEB_UI_CSP: &str = "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";

fn apply_security_headers(resp: &mut axum::response::Response, path: &str) {
    let headers = resp.headers_mut();
    headers
        .entry(header::X_CONTENT_TYPE_OPTIONS)
        .or_insert(HeaderValue::from_static("nosniff"));
    headers
        .entry(header::REFERRER_POLICY)
        .or_insert(HeaderValue::from_static("no-referrer"));
    if !path.starts_with("/api/assets/") {
        headers
            .entry(header::X_FRAME_OPTIONS)
            .or_insert(HeaderValue::from_static("DENY"));
    }
    if !path.starts_with("/api/") && path != "/mcp" {
        headers
            .entry(header::CONTENT_SECURITY_POLICY)
            .or_insert(HeaderValue::from_static(WEB_UI_CSP));
    }
}

fn forbidden_json(msg: &str) -> axum::response::Response {
    (StatusCode::FORBIDDEN, Json(json!({ "error": msg }))).into_response()
}

async fn guard_local_request(
    State(guard): State<ServerGuard>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let is_api = path.starts_with("/api/");
    let is_mcp = path == "/mcp";

    // 1. Anti-DNS-rebinding: require exactly ONE valid loopback Host header on every route.
    let raw_host_count = req.headers().get_all(header::HOST).iter().count();
    let hosts: Vec<&str> = req
        .headers()
        .get_all(header::HOST)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .collect();
    if raw_host_count != 1 || hosts.len() != 1 || !local_host(hosts[0]) {
        let mut resp = forbidden_json("已拒绝缺失或非本机 Host 请求（防止 DNS 重绑定）");
        apply_security_headers(&mut resp, &path);
        return resp;
    }
    let req_host = Some(hosts[0]);
    let has_sfs = req.headers().contains_key("sec-fetch-site");

    if is_api || is_mcp {
        // 2. Strict Origin validation on every /api/* and /mcp request.
        //    When `Sec-Fetch-Site` is present on `/mcp`, it is a real browser request, so enforce
        //    the same port-isolated `api_origin_allowed` check as `/api/*`!
        let origin_hdrs = req.headers().get_all(header::ORIGIN);
        let origin_count = origin_hdrs.iter().count();
        let origin_bad = origin_count > 1
            || origin_hdrs.iter().any(|h| {
                let Ok(val) = h.to_str() else {
                    return true;
                };
                if is_mcp && !has_sfs {
                    !local_origin(val)
                } else {
                    !api_origin_allowed(val, req_host, guard.allow_dev_origin)
                }
            });
        if origin_bad {
            let mut resp = forbidden_json("已拒绝来自外部或非授权端口的跨域请求");
            apply_security_headers(&mut resp, &path);
            return resp;
        }

        // 3. Strict Sec-Fetch-Site validation against cross-site browser requests.
        if let Some(sfs) = req.headers().get("sec-fetch-site") {
            let valid_sfs = sfs.to_str().ok().is_some_and(|v| {
                if path == "/api/session" {
                    matches!(v, "same-origin" | "none")
                } else {
                    matches!(v, "same-origin" | "same-site" | "none")
                }
            });
            if !valid_sfs {
                let mut resp = forbidden_json("已拒绝跨站点浏览器请求（Sec-Fetch-Site）");
                apply_security_headers(&mut resp, &path);
                return resp;
            }
        }

        // 4. Referer origin validation (covers GET/EventSource/img where Origin may be omitted).
        if let Some(ref_hdr) = req.headers().get(header::REFERER) {
            let valid_ref = ref_hdr
                .to_str()
                .ok()
                .and_then(referer_origin)
                .is_some_and(|orig| {
                    if is_mcp && !has_sfs {
                        local_origin(orig)
                    } else {
                        api_origin_allowed(orig, req_host, guard.allow_dev_origin)
                    }
                });
            if !valid_ref {
                let mut resp = forbidden_json("已拒绝来自外部来源页面的请求（Referer）");
                apply_security_headers(&mut resp, &path);
                return resp;
            }
        }

        if method != Method::OPTIONS {
            // 5. Enforce application/json on mutating POST requests (blocks simple-form CSRF).
            if method == Method::POST {
                let is_json = req
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|ct| {
                        let base = ct.split(';').next().unwrap_or("").trim();
                        base.eq_ignore_ascii_case("application/json")
                    });
                if !is_json {
                    let mut resp = (
                        StatusCode::UNSUPPORTED_MEDIA_TYPE,
                        Json(json!({ "error": "POST 请求必须使用 application/json" })),
                    )
                        .into_response();
                    apply_security_headers(&mut resp, &path);
                    return resp;
                }
            }

            // 6. Token enforcement:
            //    - Strict mode (VELLUM_API_TOKEN set): every /api/* and /mcp request requires matching token.
            //    - Default mode: browser-originated POST to /api/* (and browser-originated POST to /mcp
            //      carrying Sec-Fetch-Site) requires per-process session token/cookie.
            if let Some(ref strict) = guard.strict_token {
                if path != "/api/session" {
                    let ok = extract_request_token(req.headers())
                        .is_some_and(|tok| ct_eq(tok.as_bytes(), strict.as_bytes()));
                    if !ok {
                        let mut resp = (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": "未授权访问：缺少或无效的本地访问令牌" })),
                        )
                            .into_response();
                        apply_security_headers(&mut resp, &path);
                        return resp;
                    }
                }
            } else if method == Method::POST {
                let is_browser_req = if is_api {
                    req.headers().contains_key(header::ORIGIN) || has_sfs
                } else {
                    is_mcp && has_sfs
                };
                if is_browser_req {
                    let ok = extract_request_token(req.headers())
                        .is_some_and(|tok| ct_eq(tok.as_bytes(), guard.session_token.as_bytes()));
                    if !ok {
                        let mut resp = forbidden_json("本地会话令牌缺失或已失效，请刷新页面重试");
                        apply_security_headers(&mut resp, &path);
                        return resp;
                    }
                }
            }
        }
    }

    let mut resp = next.run(req).await;
    apply_security_headers(&mut resp, &path);
    resp
}

async fn check_mcp(req:axum::extract::Request,next:axum::middleware::Next)->axum::response::Response{
    if !matches!(req.uri().path(),"/mcp"|"/api/mcp/rpc"|"/api/mcp/info"){return next.run(req).await}
    let origins=req.headers().get_all(header::ORIGIN);
    let version="mcp-protocol-version";
    let requested=req.headers().get(version).and_then(|v|v.to_str().ok());
    let negotiated=vellum_mcp::negotiate(requested);
    let mut response=if origins.iter().count()>1 || origins.iter().any(|h|!h.to_str().is_ok_and(local_origin)){
        StatusCode::FORBIDDEN.into_response()
    } else if req.headers().contains_key(version) && requested!=Some(negotiated){
        StatusCode::BAD_REQUEST.into_response()
    }else{next.run(req).await};
    response.headers_mut().entry(version).or_insert(axum::http::HeaderValue::from_static(negotiated));
    response
}

async fn vault_health(State(s): State<VellumService>) -> ApiResult<JsonValue> {
    s.vault_health().map(Json).map_err(err_resp)
}

#[derive(Deserialize)]
struct ExportDbReq {
    db_path: String,
    format: String,
}
async fn export_db(
    State(s): State<VellumService>,
    Json(req): Json<ExportDbReq>,
) -> ApiResult<vellum_converter::ExportResponse> {
    s.export_database(&req.db_path, &req.format)
        .map(Json)
        .map_err(err_resp)
}

async fn serve_asset(
    State(s): State<VellumService>,
    AxumPath(asset_path): AxumPath<String>,
) -> impl IntoResponse {
    match s.read_asset_bytes(&asset_path) {
        Ok((bytes, mime)) => {
            let mut resp = (StatusCode::OK, [(header::CONTENT_TYPE, mime.clone())], bytes)
                .into_response();
            if mime == "image/svg+xml" || mime == "application/octet-stream" {
                resp.headers_mut().insert(
                    header::CONTENT_SECURITY_POLICY,
                    HeaderValue::from_static("sandbox"),
                );
            }
            resp
        }
        Err(e) => (StatusCode::NOT_FOUND, e).into_response(),
    }
}

async fn vault_events_sse(
    State(s): State<VellumService>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let mut rx = s.subscribe_changes();
    let (tx, stream_rx) = mpsc::channel::<Result<Event, Infallible>>(32);
    tokio::spawn(async move {
        while let Ok(changed) = rx.recv().await {
            let payload = json!({ "type": "vault_changed", "paths": changed }).to_string();
            if tx.send(Ok(Event::default().data(payload))).await.is_err() {
                break;
            }
        }
    });
    Sse::new(ReceiverStream::new(stream_rx)).keep_alive(KeepAlive::default())
}
#[cfg(test)]
mod mcp_http_tests{
    use super::*;
    use axum::{body::{Body,to_bytes},http::Request};
    use tower::ServiceExt;
    #[tokio::test]
    async fn transport(){
        let dir=tempfile::tempdir().unwrap();
        let app=build_router(VellumService::new(dir.path()).unwrap(),None);
        for (method,origin,code) in [
            ("POST","",202),("POST","http://localhost:1420",202),("POST","https://127.0.0.1",202),("POST","http://[::1]:80",202),("POST","tauri://localhost",202),
            ("POST","https://localhost.evil",403),("POST","null",403),("GET","http://localhost@evil",403),("GET","",405),("DELETE","",405)
        ]{
            let mut req=Request::builder().method(method).uri("/mcp").header("host","127.0.0.1:3847").header("content-type","application/json");
            if !origin.is_empty(){req=req.header("origin",origin);}
            let response=app.clone().oneshot(req.body(Body::from(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)).unwrap()).await.unwrap();
            assert_eq!(response.status(),code);
            assert_eq!(response.headers()["mcp-protocol-version"],"2025-06-18");
            if code==202{assert!(to_bytes(response.into_body(),100).await.unwrap().is_empty());}
        }
        let response=app.oneshot(Request::post("/mcp").header("host","127.0.0.1:3847").header("content-type","application/json").body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#)).unwrap()).await.unwrap();
        assert_eq!(response.headers()["mcp-protocol-version"],"2025-03-26");
    }

    #[tokio::test]
    async fn api_security_lockdown_and_session_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let ai_cfg = dir.path().join("isolated_ai_config.json");
        let svc = VellumService::with_ai_store(
            dir.path().join("vault"),
            vellum_ai::AiConfigStore::with_path(ai_cfg.clone()),
        )
        .unwrap();
        std::fs::create_dir_all(dir.path().join("vault").join("assets")).unwrap();
        std::fs::write(
            dir.path().join("vault").join("assets").join("icon.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
        )
        .unwrap();

        let app = build_router_with_token(svc, None, None);

        // 1. External Origin rejected on /api/* with NO CORS allow-origin header
        let ext = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "https://evil.example")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ext.status(), StatusCode::FORBIDDEN);
        assert!(ext.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
        assert_eq!(ext.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(ext.headers()[header::X_FRAME_OPTIONS], "DENY");
        assert_eq!(ext.headers()[header::REFERRER_POLICY], "no-referrer");

        // 2. Untrusted sibling localhost port rejected on /api/*
        let sibling = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://localhost:9999")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sibling.status(), StatusCode::FORBIDDEN);

        // 3. DNS rebinding Host rejected + missing Host rejected (HTTP/1.0 bypass blocked)
        let missing_host = app
            .clone()
            .oneshot(Request::get("/api/vault/info").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(missing_host.status(), StatusCode::FORBIDDEN);

        let rebind = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "evil.example:3847")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rebind.status(), StatusCode::FORBIDDEN);

        // 3b. Cross-port browser request to /mcp rejected (prevents sibling localhost port bypass via MCP)
        let mcp_cross_port = app
            .clone()
            .oneshot(
                Request::post("/mcp")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://localhost:9999")
                    .header("sec-fetch-site", "same-site")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mcp_cross_port.status(), StatusCode::FORBIDDEN);

        let mcp_browser_no_tok = app
            .clone()
            .oneshot(
                Request::post("/mcp")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("sec-fetch-site", "same-origin")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mcp_browser_no_tok.status(), StatusCode::FORBIDDEN);

        // 4. Sec-Fetch-Site: cross-site and external Referer rejected
        let sfs = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("sec-fetch-site", "cross-site")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sfs.status(), StatusCode::FORBIDDEN);

        let bad_ref = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("referer", "https://evil.example/pwn.html")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_ref.status(), StatusCode::FORBIDDEN);

        // 5. Simple-form POST with text/plain rejected with 415
        let form_post = app
            .clone()
            .oneshot(
                Request::post("/api/notes/create")
                    .header("host", "127.0.0.1:3847")
                    .header("content-type", "text/plain")
                    .body(Body::from(r#"{"title":"x"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(form_post.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

        // 6. Browser POST without session token rejected with 403; works after /api/session handshake
        let no_tok = app
            .clone()
            .oneshot(
                Request::post("/api/notes/create")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"folder":null,"title":"Denied"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_tok.status(), StatusCode::FORBIDDEN);

        // /api/session refuses same-site (only same-origin / none allowed)
        let bad_sess = app
            .clone()
            .oneshot(
                Request::get("/api/session")
                    .header("host", "127.0.0.1:3847")
                    .header("sec-fetch-site", "same-site")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_sess.status(), StatusCode::FORBIDDEN);

        let sess = app
            .clone()
            .oneshot(
                Request::get("/api/session")
                    .header("host", "127.0.0.1:3847")
                    .header("sec-fetch-site", "same-origin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sess.status(), StatusCode::OK);
        let cookie_hdr = sess.headers()[header::SET_COOKIE].to_str().unwrap().to_string();
        assert!(cookie_hdr.contains("HttpOnly"));
        assert!(cookie_hdr.contains("SameSite=Strict"));
        let sess_body: JsonValue =
            serde_json::from_slice(&to_bytes(sess.into_body(), 4096).await.unwrap()).unwrap();
        let token = sess_body["token"].as_str().unwrap().to_string();
        assert!(token.len() >= 32);

        let with_tok = app
            .clone()
            .oneshot(
                Request::post("/api/notes/create")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("x-vellum-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"folder":null,"title":"Allowed"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(with_tok.status(), StatusCode::OK);
        assert_eq!(
            with_tok.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "http://127.0.0.1:3847"
        );

        // 7. SVG asset served with sandbox CSP + nosniff
        let svg_resp = app
            .clone()
            .oneshot(
                Request::get("/api/assets/icon.svg")
                    .header("host", "127.0.0.1:3847")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(svg_resp.status(), StatusCode::OK);
        assert_eq!(svg_resp.headers()[header::CONTENT_SECURITY_POLICY], "sandbox");
        assert_eq!(svg_resp.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");

        // 8. AI API key + auth header masking roundtrip & base_url swap exfiltration blocked
        let mut settings = vellum_ai::AiSettings::default();
        settings.profiles[0].api_key = "synth-token-secretvalue9876".into();
        settings.profiles[0]
            .custom_headers
            .insert("X-Api-Key".into(), "hdr-super-secret-5555".into());
        let save_resp = app
            .clone()
            .oneshot(
                Request::post("/api/ai/settings")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("x-vellum-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&settings).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(save_resp.status(), StatusCode::OK);
        let masked_resp: vellum_ai::AiSettings =
            serde_json::from_slice(&to_bytes(save_resp.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(masked_resp.profiles[0].api_key, "synt••••9876");
        assert_eq!(
            masked_resp.profiles[0].custom_headers["X-Api-Key"],
            "hdr-••••5555"
        );

        // Attempting to swap base_url while keeping masked api_key MUST be rejected (prevents key exfiltration)
        let mut hijacked = masked_resp.clone();
        hijacked.profiles[0].base_url = "http://127.0.0.1:9999/steal".into();
        let hijack_save = app
            .clone()
            .oneshot(
                Request::post("/api/ai/settings")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("x-vellum-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&hijacked).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hijack_save.status(), StatusCode::BAD_REQUEST);

        let hijack_models = app
            .clone()
            .oneshot(
                Request::post("/api/ai/models")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("x-vellum-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&hijacked.profiles[0]).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hijack_models.status(), StatusCode::BAD_REQUEST);

        // Attempting to import host ai_config.json via HTTP /api/convert/import MUST be rejected
        let steal_import = app
            .clone()
            .oneshot(
                Request::post("/api/convert/import")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("x-vellum-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "source_path": ai_cfg.display().to_string(),
                            "csv_as_database": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(steal_import.status(), StatusCode::BAD_REQUEST);

        // Re-save returned masked settings with tweaked temperature (same base_url) -> disk keeps real key & header!
        let mut edited = masked_resp.clone();
        edited.temperature = 0.25;
        let resave = app
            .clone()
            .oneshot(
                Request::post("/api/ai/settings")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:3847")
                    .header("x-vellum-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&edited).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resave.status(), StatusCode::OK);
        let disk_store = vellum_ai::AiConfigStore::with_path(ai_cfg);
        let on_disk = disk_store.load();
        assert_eq!(on_disk.profiles[0].api_key, "synth-token-secretvalue9876");
        assert_eq!(
            on_disk.profiles[0].custom_headers["X-Api-Key"],
            "hdr-super-secret-5555"
        );
        assert!((on_disk.temperature - 0.25).abs() < 0.001);
        let resolved = disk_store
            .resolve_profile_secret(&masked_resp.profiles[0])
            .unwrap();
        assert_eq!(resolved.api_key, "synth-token-secretvalue9876");
    }

    #[tokio::test]
    async fn web_dist_locator_and_missing_dist_diagnostic() {
        let tmp = tempfile::tempdir().unwrap();
        let pkg_dir = tmp.path().join("pkg");
        let pkg_dist = pkg_dir.join("dist");
        let cwd_dir = tmp.path().join("cwd");
        let cwd_dist = cwd_dir.join("dist");
        std::fs::create_dir_all(&pkg_dist).unwrap();
        std::fs::create_dir_all(&cwd_dist).unwrap();
        std::fs::write(pkg_dist.join("index.html"), "<!doctype html><title>PKG</title>").unwrap();
        std::fs::write(cwd_dist.join("index.html"), "<!doctype html><title>CWD</title>").unwrap();

        let fake_exe = pkg_dir.join("vellum-server.exe");
        std::fs::write(&fake_exe, b"bin").unwrap();
        std::fs::write(pkg_dir.join("WebView2Loader.dll"), b"dll").unwrap();

        // 1. Packaged exe_dir/dist takes priority over cwd/dist
        let chosen = resolve_web_dist_dir(None, Some(&fake_exe), Some(&cwd_dir)).unwrap();
        assert_eq!(chosen, pkg_dist);

        // 2. When packaged dist is removed, packaged dir does NOT fall back to unrelated cwd/dist
        std::fs::remove_dir_all(&pkg_dist).unwrap();
        let err_missing = resolve_web_dist_dir(None, Some(&fake_exe), Some(&cwd_dir)).unwrap_err();
        assert!(err_missing.contains("dist/index.html"));

        // 3. Unpackaged Cargo dev binary (even with tauri-build WebView2Loader.dll) falls back to cwd/dist
        let dev_exe = tmp.path().join("build-cache").join("debug").join("vellum-server.exe");
        let dev_dir = dev_exe.parent().unwrap();
        std::fs::create_dir_all(dev_dir.join(".fingerprint")).unwrap();
        std::fs::create_dir_all(dev_dir.join("deps")).unwrap();
        std::fs::write(dev_dir.join("WebView2Loader.dll"), b"loader").unwrap();
        let dev_chosen = resolve_web_dist_dir(None, Some(&dev_exe), Some(&cwd_dir)).unwrap();
        assert_eq!(dev_chosen, cwd_dist);

        // 4. Router without dist serves 503 diagnostic HTML on / while /api/vault/info & /mcp stay 200/202
        let svc = VellumService::new(tmp.path().join("vault")).unwrap();
        let app_no_dist = build_router_with_token(svc, None, None);

        let root_resp = app_no_dist
            .clone()
            .oneshot(
                Request::get("/")
                    .header("host", "127.0.0.1:3847")
                    .header("accept", "text/html")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(root_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(root_resp.headers().contains_key(header::CONTENT_SECURITY_POLICY));
        let html = String::from_utf8(to_bytes(root_resp.into_body(), 16384).await.unwrap().to_vec()).unwrap();
        assert!(html.contains("dist/index.html"));

        let api_ok = app_no_dist
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api_ok.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn strict_api_token_locks_all_routes() {
        let dir = tempfile::tempdir().unwrap();
        let svc = VellumService::new(dir.path()).unwrap();
        let app = build_router_with_token(svc, None, Some("vellum-strict-secret".into()));

        let unauth_api = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_api.status(), StatusCode::UNAUTHORIZED);

        let unauth_sess = app
            .clone()
            .oneshot(
                Request::get("/api/session")
                    .header("host", "127.0.0.1:3847")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_sess.status(), StatusCode::UNAUTHORIZED);

        let unauth_mcp = app
            .clone()
            .oneshot(
                Request::post("/mcp")
                    .header("host", "127.0.0.1:3847")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_mcp.status(), StatusCode::UNAUTHORIZED);

        let auth_api = app
            .clone()
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("authorization", "Bearer vellum-strict-secret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_api.status(), StatusCode::OK);

        let auth_mcp = app
            .oneshot(
                Request::post("/mcp")
                    .header("host", "127.0.0.1:3847")
                    .header("x-vellum-token", "vellum-strict-secret")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_mcp.status(), StatusCode::ACCEPTED);
    }

    #[tokio::test]
    async fn release_mode_rejects_dev_port_1420_origin() {
        let dir = tempfile::tempdir().unwrap();
        let svc = VellumService::new(dir.path()).unwrap();
        let app_prod = build_router_with_options(svc.clone(), None, None, false);
        let app_dev = build_router_with_options(svc, None, None, true);

        let prod_resp = app_prod
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:1420")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(prod_resp.status(), StatusCode::FORBIDDEN);

        let dev_resp = app_dev
            .oneshot(
                Request::get("/api/vault/info")
                    .header("host", "127.0.0.1:3847")
                    .header("origin", "http://127.0.0.1:1420")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dev_resp.status(), StatusCode::OK);
    }
}
