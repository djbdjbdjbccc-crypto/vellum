use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseConfig {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// "folder" | "query"
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub source: QuerySource,
    #[serde(default)]
    pub columns: Vec<ColumnDef>,
    #[serde(default)]
    pub views: Vec<ViewConfig>,
}

fn default_mode() -> String {
    "folder".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuerySource {
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub all_vault: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelectOption {
    pub label: String,
    #[serde(default = "default_color")]
    pub color: String,
}

fn default_color() -> String {
    "gray".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnDef {
    pub id: String,
    pub name: String,
    /// "title" | "text" | "number" | "select" | "multi_select" | "status" | "date"
    /// | "checkbox" | "url" | "email" | "relation" | "rollup" | "formula" | "created_time" | "updated_time"
    pub col_type: String,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub options: Vec<SelectOption>,
    /// Target folder or database path for `relation`
    #[serde(default)]
    pub relation_target: Option<String>,
    /// Optional reverse column id for two-way `relation`
    #[serde(default)]
    pub relation_reverse_column: Option<String>,
    /// Rollup source relation column id
    #[serde(default)]
    pub rollup_relation: Option<String>,
    /// Target property on related records for `rollup`
    #[serde(default)]
    pub rollup_property: Option<String>,
    /// "count" | "sum" | "avg" | "min" | "max" | "percent_checked" | "show_original"
    #[serde(default)]
    pub rollup_aggregation: Option<String>,
    /// Expression for `formula`
    #[serde(default)]
    pub formula: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilterRule {
    pub column: String,
    /// "eq" | "neq" | "contains" | "not_contains" | "gt" | "gte" | "lt" | "lte" | "is_empty" | "is_not_empty"
    pub op: String,
    #[serde(default)]
    pub value: JsonValue,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SortRule {
    pub column: String,
    /// "asc" | "desc"
    #[serde(default = "default_dir")]
    pub direction: String,
}

fn default_dir() -> String {
    "asc".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViewConfig {
    pub id: String,
    pub name: String,
    /// "table" | "board" | "gallery" | "calendar" | "list"
    pub view_type: String,
    #[serde(default)]
    pub filters: Vec<FilterRule>,
    #[serde(default)]
    pub sorts: Vec<SortRule>,
    #[serde(default)]
    pub group_by: Option<String>,
    #[serde(default)]
    pub date_property: Option<String>,
    #[serde(default)]
    pub cover_property: Option<String>,
    #[serde(default)]
    pub hidden_columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseRow {
    pub path: String,
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub cells: BTreeMap<String, JsonValue>,
    pub updated_at: String,
    pub body_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseGroup {
    pub key: String,
    pub color: Option<String>,
    pub rows: Vec<DatabaseRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseQueryResponse {
    pub relation_titles: BTreeMap<String, String>,
    pub path: String,
    pub config: DatabaseConfig,
    pub active_view_id: String,
    pub rows: Vec<DatabaseRow>,
    pub groups: Vec<DatabaseGroup>,
    pub total_count: usize,
}
