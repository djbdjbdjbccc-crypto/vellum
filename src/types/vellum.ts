export interface PageAppearance {
  icon?: string | null;
  cover?: string | null;
  font?: "sans" | "serif" | "mono" | string | null;
  full_width?: boolean | null;
  small_text?: boolean | null;
}

export interface HeadingInfo {
  level: number;
  text: string;
  slug: string;
  line: number;
}

export interface WikiLink {
  target: string;
  heading?: string | null;
  block_id?: string | null;
  alias?: string | null;
  is_embed: boolean;
  line: number;
  context: string;
}

export interface TaskItem {
  line: number;
  text: string;
  completed: boolean;
  due_date?: string | null;
}

export interface BlockRef {
  id: string;
  line: number;
  text: string;
}

export interface NoteDocument {
  path: string;
  id: string;
  title: string;
  properties: Record<string, unknown>;
  appearance: PageAppearance;
  body: string;
  raw: string;
  headings: HeadingInfo[];
  links: WikiLink[];
  tags: string[];
  tasks: TaskItem[];
  block_ids: BlockRef[];
  word_count: number;
  updated_at: string;
}

export type TreeNodeKind = "file" | "folder" | "folder_note" | "database" | "base" | "canvas";

export interface VaultTreeNode {
  path: string;
  folder_path?: string | null;
  name: string;
  kind: TreeNodeKind;
  icon?: string | null;
  children: VaultTreeNode[];
}

export interface VaultInfo {
  root_path: string;
  name: string;
  note_count: number;
  database_count: number;
  canvas_count: number;
}

export interface RenameResult {
  old_path: string;
  new_path: string;
  updated_files: string[];
  moved: Record<string,string>;
}

export interface TrashEntry {
  id: string;
  original_path: string;
  deleted_at: string;
  name: string;
}

export interface SearchHit {
  path: string;
  title: string;
  icon?: string | null;
  snippet: string;
  score: number;
  tags: string[];
  updated_at: string;
}

export interface BacklinkItem {
  target_raw: string;
  source_path: string;
  source_title: string;
  line: number;
  context: string;
  is_embed: boolean;
  alias?: string | null;
}

export interface UnlinkedMention {
  source_path: string;
  source_title: string;
  line: number;
  context: string;
  matched_term: string;
}

export interface OutgoingLinkItem {
  heading?: string | null;
  block_id?: string | null;
  target_raw: string;
  target_path?: string | null;
  target_title: string;
  exists: boolean;
  is_embed: boolean;
  line: number;
}

export interface BacklinksPanelData {
  linked: BacklinkItem[];
  unlinked: UnlinkedMention[];
  outgoing: OutgoingLinkItem[];
}

export interface GraphNode {
  id: string;
  title: string;
  icon?: string | null;
  group: string;
  tags: string[];
  degree: number;
  exists: boolean;
  word_count: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  is_embed: boolean;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface IndexedTask {
  path: string;
  note_title: string;
  line: number;
  text: string;
  completed: boolean;
  due_date?: string | null;
}

// ─── Database Types ──────────────────────────────────────────────────────────

export interface SelectOption {
  label: string;
  color: string;
}

export interface ColumnDef {
  id: string;
  name: string;
  col_type:
    | "title"
    | "text"
    | "number"
    | "select"
    | "multi_select"
    | "status"
    | "date"
    | "checkbox"
    | "url"
    | "email"
    | "relation"
    | "rollup"
    | "formula"
    | "created_time"
    | "updated_time"
    | string;
  width?: number | null;
  options?: SelectOption[];
  relation_target?: string | null;
  relation_reverse_column?: string | null;
  rollup_relation?: string | null;
  rollup_property?: string | null;
  rollup_aggregation?: string | null;
  formula?: string | null;
}

export interface FilterRule {
  column: string;
  op: string;
  value: unknown;
}

export interface SortRule {
  column: string;
  direction: "asc" | "desc" | string;
}

export interface ViewConfig {
  id: string;
  name: string;
  view_type: "table" | "board" | "gallery" | "calendar" | "list" | string;
  filters: FilterRule[];
  sorts: SortRule[];
  group_by?: string | null;
  date_property?: string | null;
  cover_property?: string | null;
  hidden_columns?: string[];
}

export interface DatabaseConfig {
  id: string;
  name: string;
  icon?: string | null;
  description?: string | null;
  mode: "folder" | "query" | string;
  source: {
    folder?: string | null;
    tags: string[];
    all_vault: boolean;
  };
  columns: ColumnDef[];
  views: ViewConfig[];
}

export interface DatabaseRow {
  path: string;
  id: string;
  title: string;
  icon?: string | null;
  cover?: string | null;
  cells: Record<string, unknown>;
  updated_at: string;
  body_preview: string;
}

export interface DatabaseGroup {
  key: string;
  color?: string | null;
  rows: DatabaseRow[];
}

export interface DatabaseQueryResponse {
  relation_titles: Record<string, string>;
  path: string;
  config: DatabaseConfig;
  active_view_id: string;
  rows: DatabaseRow[];
  groups: DatabaseGroup[];
  total_count: number;
}

// ─── Canvas Types ────────────────────────────────────────────────────────────

export interface CanvasNode {
  id: string;
  type: "text" | "file" | "link" | "group" | "database" | string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string | null;
  text?: string | null;
  file?: string | null;
  subpath?: string | null;
  url?: string | null;
  label?: string | null;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: "top" | "right" | "bottom" | "left" | string | null;
  fromEnd?: string | null;
  toNode: string;
  toSide?: "top" | "right" | "bottom" | "left" | string | null;
  toEnd?: string | null;
  color?: string | null;
  label?: string | null;
}

export interface CanvasDocument {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

// ─── Converter Types ─────────────────────────────────────────────────────────

export interface ExportRequest {
  note_path: string;
  format: "md" | "txt" | "docx" | "html" | "pdf" | "json";
  output_path?: string | null;
  resolve_wikilinks?: boolean;
  dark_theme?: boolean;
}

export interface ExportResponse {
  format: string;
  output_path: string;
  filename: string;
  bytes_written: number;
  content_base64: string;
  mime_type: string;
  message: string;
}

export interface ImportRequest {
  source_path?: string | null;
  filename?: string | null;
  data_base64?: string | null;
  target_folder?: string | null;
  csv_as_database?: boolean;
}

export interface ImportResponse {
  source_name: string;
  detected_format: string;
  created_paths: string[];
  extracted_assets: string[];
  message: string;
}

export interface BatchConvertItemResult {
  source: string;
  ok: boolean;
  output_path?: string | null;
  error?: string | null;
}

// ─── History & Git Sync Types ────────────────────────────────────────────────

export interface SnapshotMeta {
  id: string;
  note_path: string;
  created_at: string;
  hash: string;
  byte_len: number;
  label?: string | null;
}

export interface DiffLine {
  kind: "equal" | "insert" | "delete" | string;
  text: string;
}

export interface SnapshotDiff {
  snapshot_id: string;
  created_at: string;
  added_lines: number;
  removed_lines: number;
  lines: DiffLine[];
}

export interface GitStatusInfo {
  is_repo: boolean;
  git_available: boolean;
  branch: string;
  remote_url?: string | null;
  changed_files: string[];
  ahead: number;
  behind: number;
  last_commit?: string | null;
}

export interface GitSyncOutput {
  ok: boolean;
  message: string;
  stdout: string;
  stderr: string;
}

export interface GitCommitEntry {
  hash: string;
  date: string;
  author: string;
  message: string;
}

// ─── Plugins & Themes ────────────────────────────────────────────────────────

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | null;
  main: string;
  enabled: boolean;
  code?: string | null;
}

export interface CssSnippet {
  name: string;
  path: string;
  enabled: boolean;
  content: string;
}

export interface ThemeFile {
  id: string;
  name: string;
  path: string;
  css: string;
}

// ─── AI Provider / Relay Hub Types ───────────────────────────────────────────

export type ProviderProtocol = "openai_compatible" | "openai_responses" | "anthropic" | "gemini" | "ollama";

export interface ProviderProfile {
  id: string;
  name: string;
  preset: string;
  protocol: ProviderProtocol;
  base_url: string;
  api_key: string;
  default_model: string;
  models: string[];
  custom_headers: Record<string, string>;
  proxy_url?: string | null;
  enabled: boolean;
}

export interface AiSettings {
  enabled: boolean;
  profiles: ProviderProfile[];
  active_chat_profile_id?: string | null;
  active_inline_profile_id?: string | null;
  rag_top_k: number;
  temperature: number;
  system_prompt: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface RagCitation {
  path: string;
  title: string;
  snippet: string;
}

export interface ChatRequest {
  profile_id?: string | null;
  model?: string | null;
  messages: ChatMessage[];
  use_rag?: boolean;
  active_note_path?: string | null;
  active_note_content?: string | null;
  temperature?: number | null;
}

export interface ChatResponse {
  content: string;
  model: string;
  latency_ms: number;
  citations: RagCitation[];
}

export interface ConnectionTestResult {
  ok: boolean;
  latency_ms: number;
  status_code?: number | null;
  model_used: string;
  reply_preview?: string | null;
  error?: string | null;
}

export interface InlineAiRequest {
  action: string;
  selected_text: string;
  note_context?: string | null;
  custom_prompt?: string | null;
  profile_id?: string | null;
  model?: string | null;
}

// ─── Workspace Tabs & Split Panes ────────────────────────────────────────────

export type TabKind = "note" | "database" | "canvas" | "graph" | "tasks" | "study" | "knowledge";

export interface WorkspaceTab {
  pinned?: boolean;
  knowledge?: {source:import("../components/knowledge/model").SourceSet;view:import("../components/knowledge/model").View};
  id: string;
  kind: TabKind;
  path: string;
  title: string;
  icon?: string | null;
}

export interface WorkspacePane {
  back?: string[];
  forward?: string[];
  id: string;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
}

// ─── MCP Integration Types ───────────────────────────────────────────────────

export interface IdeClientSnippet {
  http_snippet?:string;
  command?:string;
  http_command?:string;
  id: string;
  name: string;
  config_path_hint: string;
  format: "json" | "toml" | "cli" | string;
  snippet: string;
  notes: string;
}

export interface McpIntegrationInfo {
  protocol_version: string;
  server_name: string;
  server_version: string;
  binary_path: string;
  vault_path: string;
  http_endpoint: string;
  tools_count: number;
  tools: Array<{
    name: string;
    description: string;
    inputSchema?: Record<string, unknown>;
    annotations?:{readOnlyHint:boolean;destructiveHint:boolean;idempotentHint:boolean;openWorldHint:boolean};
  }>;
  clients: IdeClientSnippet[];
}

export interface VaultHealthReport {
  engine: string;
  health_score: number;
  summary: {
    total_notes: number;
    total_databases: number;
    total_canvases: number;
    total_words: number;
    total_assets: number;
    broken_links_count: number;
    orphan_notes_count: number;
    unused_assets_count: number;
  };
  broken_links: Array<{ source: string; line: number; target: string }>;
  orphan_notes: string[];
  unused_assets: string[];
  duplicate_titles: Array<{ title: string; paths: string[] }>;
  top_hubs: Array<{ target: string; inbound_links: number }>;
  top_tags: Array<{ tag: string; count: number }>;
}

export interface PythonRuntimeStatus {
  available: boolean;
  version?: string | null;
  command?: string | null;
  script_found: boolean;
  script_path?: string | null;
  extended_formats: string[];
  native_formats: string[];
  message: string;
}
