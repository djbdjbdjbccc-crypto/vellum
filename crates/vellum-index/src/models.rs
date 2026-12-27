use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    pub icon: Option<String>,
    pub snippet: String,
    pub score: f64,
    pub tags: Vec<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinkItem {
    pub target_raw: String,
    pub source_path: String,
    pub source_title: String,
    pub line: usize,
    pub context: String,
    pub is_embed: bool,
    pub alias: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnlinkedMention {
    pub source_path: String,
    pub source_title: String,
    pub line: usize,
    pub context: String,
    pub matched_term: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutgoingLinkItem {
    pub heading: Option<String>,
    pub block_id: Option<String>,
    pub target_raw: String,
    pub target_path: Option<String>,
    pub target_title: String,
    pub exists: bool,
    pub is_embed: bool,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinksPanelData {
    pub linked: Vec<BacklinkItem>,
    pub unlinked: Vec<UnlinkedMention>,
    pub outgoing: Vec<OutgoingLinkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
    pub group: String,
    pub tags: Vec<String>,
    pub degree: usize,
    pub exists: bool,
    pub word_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub is_embed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexedTask {
    pub path: String,
    pub note_title: String,
    pub line: usize,
    pub text: String,
    pub completed: bool,
    pub due_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexedNoteSummary {
    pub path: String,
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
    pub folder: String,
    pub tags: Vec<String>,
    pub properties: BTreeMap<String, JsonValue>,
    pub word_count: usize,
    pub updated_at: String,
    pub body_preview: String,
}
