use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;

/// Appearance settings persisted in page YAML frontmatter (Notion-like).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PageAppearance {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// "sans" | "serif" | "mono"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_width: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub small_text: Option<bool>,
}

/// Complete representation of a Markdown note in the Vault.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteDocument {
    /// Vault-relative path using forward slashes (e.g. "Projects/Alpha.md")
    pub path: String,
    /// Stable UUID stored in frontmatter `id`
    pub id: String,
    /// Display title (frontmatter `title` or derived from filename / folder-note name)
    pub title: String,
    /// Parsed frontmatter properties as JSON map (includes custom DB columns)
    pub properties: BTreeMap<String, JsonValue>,
    /// Appearance metadata extracted from frontmatter
    pub appearance: PageAppearance,
    /// Markdown body (without frontmatter fence)
    pub body: String,
    /// Complete raw markdown file text (frontmatter + body)
    pub raw: String,
    /// Extracted headings for TOC outline
    pub headings: Vec<HeadingInfo>,
    /// Extracted wikilinks and embeds
    pub links: Vec<WikiLink>,
    /// Extracted tags (frontmatter + inline)
    pub tags: Vec<String>,
    /// Extracted checklist tasks
    pub tasks: Vec<TaskItem>,
    /// Block IDs (`^id`) found in the note
    pub block_ids: Vec<BlockRef>,
    /// Word/character count
    pub word_count: usize,
    /// Last modified RFC3339 timestamp
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HeadingInfo {
    pub level: u8,
    pub text: String,
    pub slug: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WikiLink {
    /// Raw target inside [[...]] before alias/heading (e.g. "Projects/Alpha")
    pub target: String,
    /// Optional heading anchor after `#`
    pub heading: Option<String>,
    /// Optional block id after `#^`
    pub block_id: Option<String>,
    /// Optional display alias after `|`
    pub alias: Option<String>,
    /// Whether preceded by `!` (`![[...]]`)
    pub is_embed: bool,
    /// 1-based line number
    pub line: usize,
    /// Surrounding line text for backlink preview
    pub context: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TaskItem {
    pub line: usize,
    pub text: String,
    pub completed: bool,
    pub due_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BlockRef {
    pub id: String,
    pub line: usize,
    pub text: String,
}

/// Unified sidebar tree node supporting both Obsidian folders and Notion nested Folder-Notes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultTreeNode {
    /// Stable key (relative path to file or folder)
    pub path: String,
    /// For `folder_note` or `database`, this is the owning folder path
    pub folder_path: Option<String>,
    /// Display name
    pub name: String,
    /// "file" | "folder" | "folder_note" | "database" | "base" | "canvas"
    pub kind: String,
    pub icon: Option<String>,
    pub children: Vec<VaultTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultInfo {
    pub root_path: String,
    pub name: String,
    pub note_count: usize,
    pub database_count: usize,
    pub canvas_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenameResult {
    pub old_path: String,
    pub new_path: String,
    pub updated_files: Vec<String>,
    pub moved: std::collections::BTreeMap<String,String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashEntry {
    pub id: String,
    pub original_path: String,
    pub deleted_at: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: Option<String>,
    pub main: String,
    pub enabled: bool,
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CssSnippet {
    pub name: String,
    pub path: String,
    pub enabled: bool,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeFile {
    pub id: String,
    pub name: String,
    pub path: String,
    pub css: String,
}

/// JSON Canvas 1.0 document (https://jsoncanvas.org/) with optional Vellum database node extension.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CanvasDocument {
    #[serde(default)]
    pub nodes: Vec<CanvasNode>,
    #[serde(default)]
    pub edges: Vec<CanvasEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasNode {
    pub id: String,
    /// "text" | "file" | "link" | "group" | "database"
    #[serde(rename = "type")]
    pub node_type: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subpath: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasEdge {
    pub id: String,
    #[serde(rename = "fromNode")]
    pub from_node: String,
    #[serde(rename = "fromSide", default, skip_serializing_if = "Option::is_none")]
    pub from_side: Option<String>,
    #[serde(rename = "fromEnd", default, skip_serializing_if = "Option::is_none")]
    pub from_end: Option<String>,
    #[serde(rename = "toNode")]
    pub to_node: String,
    #[serde(rename = "toSide", default, skip_serializing_if = "Option::is_none")]
    pub to_side: Option<String>,
    #[serde(rename = "toEnd", default, skip_serializing_if = "Option::is_none")]
    pub to_end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
