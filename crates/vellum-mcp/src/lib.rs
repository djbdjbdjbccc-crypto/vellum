use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use std::collections::BTreeMap;
use std::path::Path;
use vellum_converter::{DocumentConverter, ExportRequest};
use vellum_core::Vault;
use vellum_db::DatabaseEngine;
use vellum_index::VaultIndex;
use vellum_sync::HistoryManager;

mod notes;
mod clients;
pub const MCP_PROTOCOL_VERSION: &str = "2025-06-18";
pub const VERSIONS:[&str;3]=[MCP_PROTOCOL_VERSION,"2025-03-26","2024-11-05"];
pub fn negotiate(version:Option<&str>)->&'static str{
    VERSIONS.into_iter().find(|&v|Some(v)==version).unwrap_or(MCP_PROTOCOL_VERSION)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: Option<String>,
    #[serde(default)]
    pub id: Option<JsonValue>,
    pub method: String,
    #[serde(default)]
    pub params: Option<JsonValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<JsonValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<JsonValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<JsonValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdeClientSnippet {
    pub id: String,
    pub name: String,
    pub config_path_hint: String,
    pub format: String, // "json" | "toml" | "cli"
    pub snippet: String,
    pub notes: String,
    pub http_snippet:Option<String>,
    pub command: Option<String>,
    pub http_command:Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpIntegrationInfo {
    pub protocol_version: String,
    pub server_name: String,
    pub server_version: String,
    pub binary_path: String,
    pub vault_path: String,
    pub http_endpoint: String,
    pub tools_count: usize,
    pub tools: Vec<JsonValue>,
    pub clients: Vec<IdeClientSnippet>,
}

/// Core stateless-per-call MCP JSON-RPC 2.0 handler shared by both Stdio (`vellum-mcp`)
/// and Streamable HTTP (`POST /mcp` on `vellum-server`).
pub struct McpHandler;

impl McpHandler {
    pub fn tool_definitions() -> Vec<JsonValue> {
        let mut tools=vec![
            json!({"name":"patch_note","description":"Replace a unique literal in raw Markdown or append content to one unique ATX heading. Use exact newlines.","inputSchema":{"type":"object","required":["path"],"properties":{"path":{"type":"string"},"old_text":{"type":"string","minLength":1},"new_text":{"type":"string"},"heading":{"type":"string"},"content":{"type":"string"}}}}),
            json!({"name":"list_databases","description":"List all database paths, columns and views.","inputSchema":{"type":"object","properties":{}}}),
            json!({"name":"rename_note","description":"Rename with new_name or move with vault-relative new_path including .md (folder pages end in /index.md). Updates wikilinks.","inputSchema":{"type":"object","required":["path"],"properties":{"path":{"type":"string"},"new_name":{"type":"string"},"new_path":{"type":"string"}}}}),
            json!({
                "name": "search_notes",
                "description": "Full-text search across the Vellum Notion×Obsidian vault (SQLite FTS5 supporting Chinese/English and operators like tag:#rust, path:Projects, title:Spec).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Search query with optional tag:/path:/title: filters" },
                        "limit": { "type": "integer", "description": "Max results (default 15)" }
                    },
                    "required": ["query"]
                }
            }),
            json!({
                "name": "list_vault_tree",
                "description": "List the full hierarchical Vault structure (Obsidian folders, Notion Folder-Notes, Databases, Bases, and JSON Canvas files).",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "read_note",
                "description": "Read a Markdown note by vault-relative path, returning YAML frontmatter properties, body, headings, wikilinks, tags, and tasks.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Vault-relative path e.g. '欢迎使用 Vellum.md' or '架构设计/index.md'" }
                    },
                    "required": ["path"]
                }
            }),
            json!({
                "name": "write_note",
                "description": "Create or update a Markdown note in the Vault (automatically saves version snapshot and refreshes SQLite index).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Vault-relative path ending in .md" },
                        "body": { "type": "string", "description": "Markdown body content" },
                        "properties": { "type": "object", "description": "Optional YAML frontmatter properties object" }
                    },
                    "required": ["path", "body"]
                }
            }),
            json!({
                "name": "append_to_note",
                "description": "Append Markdown content to an existing note (or create it if missing). Great for logging coding notes, ADRs, or dev journals.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Vault-relative .md path" },
                        "content": { "type": "string", "description": "Markdown text to append" }
                    },
                    "required": ["path", "content"]
                }
            }),
            json!({
                "name": "get_backlinks",
                "description": "Get linked backlinks, unlinked mentions, and outgoing links for a note to traverse knowledge context.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Vault-relative note path" }
                    },
                    "required": ["path"]
                }
            }),
            json!({
                "name": "get_knowledge_graph",
                "description": "Get global knowledge graph or local ego-graph (nodes and wikilink edges) around a note.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Optional note path for local ego-graph; omit for global graph" },
                        "depth": { "type": "integer", "description": "Hop depth 1-3 for local graph (default 2)" }
                    }
                }
            }),
            json!({
                "name": "query_database",
                "description": "Query any Notion-style folder database (_database.json) or Obsidian Bases query (.base.json) with computed Formulas, Rollups, filters, sorts, and board groups.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Path to _database.json or .base.json" },
                        "view_id": { "type": "string", "description": "Optional view id (table, board, gallery, calendar, list)" }
                    },
                    "required": ["path"]
                }
            }),
            json!({
                "name": "create_database_row",
                "description": "Create a new row page (.md) inside a Vellum Notion-style database with typed frontmatter cells.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "db_path": { "type": "string", "description": "Path to _database.json" },
                        "title": { "type": "string", "description": "Row/page title" },
                        "cells": { "type": "object", "description": "Key-value map of column_id -> cell value" }
                    },
                    "required": ["db_path", "title"]
                }
            }),
            json!({
                "name": "update_database_cell",
                "description": "Update a single property cell of a database row page (including two-way Relation sync).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "db_path": { "type": "string", "description": "Path to _database.json" },
                        "row_path": { "type": "string", "description": "Path to row .md file" },
                        "column_id": { "type": "string", "description": "Column ID to update" },
                        "value": { "description": "New cell value" }
                    },
                    "required": ["db_path", "row_path", "column_id", "value"]
                }
            }),
            json!({
                "name": "list_tasks",
                "description": "List Markdown checklist tasks (- [ ] / - [x]) with due dates across the entire Vault.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "only_open": { "type": "boolean", "description": "Return only incomplete tasks (default true)" }
                    }
                }
            }),
            json!({
                "name": "open_daily_note",
                "description": "Open or create a Daily Note (Daily/YYYY-MM-DD.md), optionally appending a new entry.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "date": { "type": "string", "description": "Optional YYYY-MM-DD date (defaults to today)" },
                        "append": { "type": "string", "description": "Optional Markdown snippet to append to the daily note" }
                    }
                }
            }),
            json!({
                "name": "export_note_format",
                "description": "One-click offline export of a Vault note into .md, .txt, .docx (Word), .html, .pdf, or .json.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "note_path": { "type": "string", "description": "Vault-relative .md note path" },
                        "format": { "type": "string", "enum": ["md", "txt", "docx", "html", "pdf", "json"] },
                        "output_path": { "type": "string", "description": "Optional new vault-relative export file (must not exist)" }
                    },
                    "required": ["note_path", "format"]
                }
            }),
            json!({
                "name": "vault_health_audit",
                "description": "Audit the entire Vellum Vault for unresolved/broken wikilinks, orphan notes, total word counts, and top knowledge hub notes.",
                "inputSchema": { "type": "object", "properties": {} }
            }),
        ];
        for tool in &mut tools{
            let name=tool["name"].as_str().unwrap();
            let read=matches!(name,"search_notes"|"list_vault_tree"|"read_note"|"get_backlinks"|"get_knowledge_graph"|"query_database"|"list_tasks"|"vault_health_audit"|"list_databases");
            tool["annotations"]=json!({"readOnlyHint":read,"destructiveHint":false,"idempotentHint":read,"openWorldHint":false});
        }
        tools
    }

    pub fn prompt_definitions() -> Vec<JsonValue> {
        vec![
            json!({
                "name": "vault_architecture_adr",
                "description": "Draft a structured Architecture Decision Record (ADR) and save it into the Vellum vault.",
                "arguments": [
                    { "name": "topic", "description": "Decision topic", "required": true }
                ]
            }),
            json!({
                "name": "daily_dev_log",
                "description": "Summarize today's coding progress and append it to today's Vellum Daily Note.",
                "arguments": [
                    { "name": "summary", "description": "Key work completed today", "required": false }
                ]
            }),
        ]
    }

    /// Handle a single MCP JSON-RPC 2.0 request. Returns `None` for notifications (no `id`).
    pub fn handle(vault: &Vault, index: &VaultIndex, req: &JsonRpcRequest) -> Option<JsonRpcResponse> {
        // Notifications without id do not require a response unless explicitly requested
        if req.id.is_none() {
            return None;
        }

        let id = req.id.clone();
        let params = req.params.clone().unwrap_or(json!({}));

        let outcome: Result<JsonValue, (i32, String)> = match req.method.as_str() {
            "initialize" => Ok(json!({
                "protocolVersion": negotiate(params["protocolVersion"].as_str()),
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "vellum-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Vellum is a local-first Notion×Obsidian knowledge base. Use search_notes, read_note, query_database, and get_backlinks to explore user notes, and write_note / create_database_row / open_daily_note to persist knowledge."
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": Self::tool_definitions() })),
            "tools/call" => Self::call_tool(vault, index, &params),
            "resources/templates/list"=>Ok(json!({"resourceTemplates":[
                {"uriTemplate":"vellum://note/{path}","name":"Markdown note","mimeType":"text/markdown"},
                {"uriTemplate":"vellum://database/{path}","name":"Database summary","mimeType":"application/json"}
            ]})),
            "resources/list" => Self::list_resources(vault),
            "resources/read" => Self::read_resource(vault, index, &params),
            "prompts/list" => Ok(json!({ "prompts": Self::prompt_definitions() })),
            "prompts/get" => Self::get_prompt(&params),
            other => Err((-32601, format!("Method not found: {other}"))),
        };

        Some(match outcome {
            Ok(result) => JsonRpcResponse {
                jsonrpc: "2.0".into(),
                id,
                result: Some(result),
                error: None,
            },
            Err((code, message)) => JsonRpcResponse {
                jsonrpc: "2.0".into(),
                id,
                result: None,
                error: Some(JsonRpcError {
                    code,
                    message,
                    data: None,
                }),
            },
        })
    }

    fn call_tool(
        vault: &Vault,
        index: &VaultIndex,
        params: &JsonValue,
    ) -> Result<JsonValue, (i32, String)> {
        let name = params
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or((-32602, "Missing tool name".to_string()))?;
        let args = params.get("arguments").cloned().unwrap_or(json!({}));

        let payload: Result<JsonValue, String> = notes::validate(vault,name,&args).and_then(|_|match name {
            "patch_note"=>notes::patch(vault,index,&args),
            "rename_note"=>notes::rename(vault,index,&args),
            "list_databases"=>notes::list(vault),
            "search_notes" => {
                let q = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
                let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(15) as usize;
                index
                    .search(q, limit)
                    .map(|hits| json!(hits))
                    .map_err(|e| e.to_string())
            }
            "list_vault_tree" => vault
                .build_tree()
                .map(|t| json!(t))
                .map_err(|e| e.to_string()),
            "read_note" => {
                let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                vault
                    .read_note(path)
                    .map(|doc| json!(doc))
                    .map_err(|e| e.to_string())
            }
            "write_note" => {
                let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let body = args.get("body").and_then(|v| v.as_str()).unwrap_or("");
                let props = args
                    .get("properties")
                    .and_then(|v| v.as_object())
                    .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect::<BTreeMap<_, _>>());
                let result=match vault.read_note(path) {
                    Ok(prev)=>{
                        HistoryManager::record_snapshot(vault,path,&prev.raw,Some("MCP edit")).map_err(|e|e.to_string())?;
                        let base=args.get("base_raw").and_then(|v|v.as_str()).unwrap_or(&prev.raw);
                        vault.save_checked(&prev.path,base,body,props,None)
                    }
                    Err(e) if args.get("base_raw").is_some() || vault.resolve_rel(path).is_ok_and(|p|p.exists())=>Err(e),
                    Err(_)=>vault.save_note(path,body,props),
                };
                result
                    .and_then(|doc| {
                        let _ = index.upsert_note(vault, &doc.path);
                        Ok(json!({ "saved": true, "path": doc.path, "title": doc.title, "word_count": doc.word_count }))
                    })
                    .map_err(|e| e.to_string())
            }
            "append_to_note" => {
                let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
                match vault.read_note(path) {
                    Ok(existing) => {
                        notes::backup(vault,path,&existing.raw).map_err(|e|e.to_string())?;
                        let next_body = format!("{}\n\n{}\n", existing.body.trim_end(), content);
                        vault
                            .save_checked(&existing.path,&existing.raw, &next_body, Some(existing.properties),None)
                            .map(|doc| {
                                let _ = index.upsert_note(vault, &doc.path);
                                json!({ "appended": true, "path": doc.path, "word_count": doc.word_count })
                            })
                            .map_err(|e| e.to_string())
                    }
                    Err(e) if vault.resolve_rel(path).is_ok_and(|p|p.exists())=>Err(e.to_string()),
                    Err(_) => vault
                        .save_note(path, content, None)
                        .map(|doc| {
                            let _ = index.upsert_note(vault, &doc.path);
                            json!({ "created": true, "path": doc.path })
                        })
                        .map_err(|e| e.to_string()),
                }
            }
            "get_backlinks" => {
                let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                index
                    .get_backlinks(path)
                    .map(|b| json!(b))
                    .map_err(|e| e.to_string())
            }
            "get_knowledge_graph" => {
                let path = args.get("path").and_then(|v| v.as_str());
                let depth = args.get("depth").and_then(|v| v.as_u64()).unwrap_or(2) as usize;
                let res = match path {
                    Some(p) if !p.trim().is_empty() => index.get_local_graph(p, depth),
                    _ => index.get_global_graph(true),
                };
                res.map(|g| json!(g)).map_err(|e| e.to_string())
            }
            "query_database" => {
                let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let view_id = args.get("view_id").and_then(|v| v.as_str());
                DatabaseEngine::query(vault, index, path, view_id)
                    .map(|q| json!(q))
                    .map_err(|e| e.to_string())
            }
            "create_database_row" => {
                let db_path = args.get("db_path").and_then(|v| v.as_str()).unwrap_or("");
                let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
                let cells: BTreeMap<String, JsonValue> = args
                    .get("cells")
                    .and_then(|v| v.as_object())
                    .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                    .unwrap_or_default();
                DatabaseEngine::create_row(vault, index, db_path, title, cells)
                    .map(|row| json!(row))
                    .map_err(|e| e.to_string())
            }
            "update_database_cell" => {
                let db_path = args.get("db_path").and_then(|v| v.as_str()).unwrap_or("");
                let row_path = args.get("row_path").and_then(|v| v.as_str()).unwrap_or("");
                let col_id = args.get("column_id").and_then(|v| v.as_str()).unwrap_or("");
                let value = args.get("value").cloned().unwrap_or(JsonValue::Null);
                DatabaseEngine::update_with_backup(vault,index,db_path,row_path,col_id,value,None,None,|p,s|notes::backup(vault,p,s))
                    .map(|_| json!({ "updated": true, "row_path": row_path, "column_id": col_id }))
                    .map_err(|e| e.to_string())
            }
            "list_tasks" => {
                let only_open = args.get("only_open").and_then(|v| v.as_bool()).unwrap_or(true);
                index
                    .list_tasks(only_open)
                    .map(|tasks| json!(tasks))
                    .map_err(|e| e.to_string())
            }
            "open_daily_note" => {
                let date = args.get("date").and_then(|v| v.as_str());
                let append = args.get("append").and_then(|v| v.as_str());
                vault
                    .open_or_create_daily_note(date)
                    .and_then(|doc| {
                        let final_doc = if let Some(extra) = append.filter(|s| !s.trim().is_empty()) {
                            notes::backup(vault,&doc.path,&doc.raw)?;
                            let next = format!("{}\n\n{}\n", doc.body.trim_end(), extra);
                            vault.save_checked(&doc.path,&doc.raw,&next, Some(doc.properties),None)?
                        } else {
                            doc
                        };
                        let _ = index.upsert_note(vault, &final_doc.path);
                        Ok(json!(final_doc))
                    })
                    .map_err(|e| e.to_string())
            }
            "export_note_format" => {
                let note_path = args.get("note_path").and_then(|v| v.as_str()).unwrap_or("");
                let format = args.get("format").and_then(|v| v.as_str()).unwrap_or("docx");
                let title=vellum_core::sanitize_filename(&vault.read_note(note_path).map_err(|e|e.to_string())?.title);
                let default_path=format!("exports/{title}.{format}");
                let relative=args["output_path"].as_str().unwrap_or(&default_path);
                if !matches!(format,"md"|"txt"|"docx"|"html"|"pdf"|"json")||!relative.ends_with(&format!(".{format}"))||relative.ends_with(".base.json")||relative.ends_with("_database.json"){
                    return Err("需要与导出格式一致的库内文件路径".into())
                }
                let out=vault.checked_target(relative,false).map_err(|e|e.to_string())?;
                if out.exists(){return Err("导出文件已存在，请指定其他文件名".into())}
                if let Some(parent)=out.parent(){std::fs::create_dir_all(parent).map_err(|e|e.to_string())?;}
                let output_path=Some(out.to_string_lossy().into_owned());
                DocumentConverter::export_note(
                    vault,
                    &ExportRequest {
                        note_path: note_path.to_string(),
                        format: format.to_string(),
                        output_path,
                        resolve_wikilinks: true,
                        dark_theme: false,
                    },
                )
                .map(|r| {
                    json!({
                        "format": r.format,
                        "output_path": r.output_path,
                        "filename": r.filename,
                        "bytes_written": r.bytes_written,
                        "message": r.message
                    })
                })
                .map_err(|e| e.to_string())
            }
            "vault_health_audit" => {
                index
                    .get_global_graph(true)
                    .map(|g| {
                        let broken: Vec<_> = g
                            .nodes
                            .iter()
                            .filter(|n| !n.exists)
                            .map(|n| n.title.clone())
                            .collect();
                        let orphans: Vec<_> = g
                            .nodes
                            .iter()
                            .filter(|n| n.exists && n.degree == 0)
                            .map(|n| n.id.clone())
                            .collect();
                        let mut hubs: Vec<_> = g
                            .nodes
                            .iter()
                            .filter(|n| n.exists)
                            .map(|n| json!({ "path": n.id, "title": n.title, "links": n.degree }))
                            .collect();
                        hubs.sort_by(|a, b| {
                            b["links"].as_u64().unwrap_or(0).cmp(&a["links"].as_u64().unwrap_or(0))
                        });
                        hubs.truncate(8);
                        json!({
                            "total_nodes": g.nodes.len(),
                            "total_edges": g.edges.len(),
                            "unresolved_targets": broken,
                            "orphan_notes": orphans,
                            "top_hubs": hubs
                        })
                    })
                    .map_err(|e| e.to_string())
            }
            other => Err(format!("Unknown MCP tool: {other}")),
        });

        match payload {
            Ok(val) => Ok(json!({
                "content": [{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string())
                }],
                "isError": false
            })),
            Err(err_msg) => Ok(json!({
                "content": [{
                    "type": "text",
                    "text": err_msg
                }],
                "isError": true
            })),
        }
    }

    fn list_resources(vault: &Vault) -> Result<JsonValue, (i32, String)> {
        let mut resources = vec![json!({
            "uri": "vellum://vault/tree",
            "name": "Vault Structure Tree",
            "description": "Complete Notion×Obsidian folder-note, database, and canvas tree",
            "mimeType": "application/json"
        })];

        for md_path in vault.list_markdown_paths().into_iter().take(200) {
            let name = md_path
                .rsplit('/')
                .next()
                .unwrap_or(&md_path)
                .trim_end_matches(".md")
                .to_string();
            resources.push(json!({
                "uri": format!("vellum://note/{md_path}"),
                "name": name,
                "description": format!("Markdown note at {md_path}"),
                "mimeType": "text/markdown"
            }));
        }

        Ok(json!({ "resources": resources }))
    }

    fn read_resource(
        vault: &Vault,
        index: &VaultIndex,
        params: &JsonValue,
    ) -> Result<JsonValue, (i32, String)> {
        let uri = params
            .get("uri")
            .and_then(|v| v.as_str())
            .ok_or((-32602, "Missing resource uri".to_string()))?;

        if uri == "vellum://vault/tree" {
            let tree = vault.build_tree().map_err(|e| (-32000, e.to_string()))?;
            return Ok(json!({
                "contents": [{
                    "uri": uri,
                    "mimeType": "application/json",
                    "text": serde_json::to_string_pretty(&tree).unwrap_or_default()
                }]
            }));
        }

        if let Some(rel) = uri.strip_prefix("vellum://note/") {
            let rel=decode_path(rel).map_err(|e|(-32602,e))?;
            notes::validate(vault,"read_note",&json!({"path":rel})).map_err(|e|(-32602,e))?;
            let doc = vault.read_note(&rel).map_err(|e| (-32000, e.to_string()))?;
            return Ok(json!({
                "contents": [{
                    "uri": uri,
                    "mimeType": "text/markdown",
                    "text": doc.raw
                }]
            }));
        }

        if let Some(rel) = uri.strip_prefix("vellum://database/") {
            let rel=decode_path(rel).map_err(|e|(-32602,e))?;
            notes::validate(vault,"query_database",&json!({"path":rel})).map_err(|e|(-32602,e))?;
            let q = DatabaseEngine::query(vault, index, &rel, None)
                .map_err(|e| (-32000, e.to_string()))?;
            return Ok(json!({
                "contents": [{
                    "uri": uri,
                    "mimeType": "application/json",
                    "text": json!({"path":rel,"name":q.config.name,"columns":q.config.columns,"views":q.config.views,"total_count":q.total_count}).to_string()
                }]
            }));
        }

        Err((-32602, format!("Unsupported resource URI: {uri}")))
    }

    fn get_prompt(params: &JsonValue) -> Result<JsonValue, (i32, String)> {
        let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let args = params.get("arguments").cloned().unwrap_or(json!({}));
        match name {
            "vault_architecture_adr" => {
                let topic = args.get("topic").and_then(|v| v.as_str()).unwrap_or("Architecture Decision");
                Ok(json!({
                    "description": "Draft an ADR in the Vellum vault",
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!("Please research related notes in Vellum via search_notes, then write a concise Architecture Decision Record (ADR) about '{topic}' using write_note under '架构设计/{topic}.md' with YAML frontmatter tags and [[wikilinks]].")
                        }
                    }]
                }))
            }
            "daily_dev_log" => {
                let summary = args.get("summary").and_then(|v| v.as_str()).unwrap_or("今日开发总结");
                Ok(json!({
                    "description": "Append dev summary to today's daily note",
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!("Call open_daily_note with append containing a well-structured dev log summary for: {summary}")
                        }
                    }]
                }))
            }
            _ => Err((-32602, format!("Unknown prompt: {name}"))),
        }
    }

    /// Generate ready-to-paste MCP client configurations for every mainstream coding IDE & CLI.
    pub fn build_integration_info(
        vault_root: &Path,
        binary_path: &Path,
        http_port: u16,
    ) -> McpIntegrationInfo {
        let bin_str = binary_path.display().to_string();
        let vault_str = vault_root.display().to_string();
        #[cfg(windows)]
        let vault_str = if let Some(network)=vault_str.strip_prefix(r"\\?\UNC\"){
            format!(r"\\{network}")
        }else{vault_str.trim_start_matches(r"\\?\").to_owned()};
        let http_endpoint = format!("http://127.0.0.1:{http_port}/mcp");
        let tools = Self::tool_definitions();

        let clients=clients::snippets(&bin_str,&vault_str,&http_endpoint);
        McpIntegrationInfo {
            protocol_version: MCP_PROTOCOL_VERSION.into(),
            server_name: "vellum-mcp".into(),
            server_version: env!("CARGO_PKG_VERSION").into(),
            binary_path: bin_str,
            vault_path: vault_str,
            http_endpoint,
            tools_count: tools.len(),
            tools,
            clients,
        }
    }
}

fn decode_path(input:&str)->Result<String,String>{
    let mut bytes=vec![];
    let mut iter=input.bytes();
    while let Some(b)=iter.next(){
        if b==b'%'{
            let mut digit=||iter.next().and_then(|x|(x as char).to_digit(16)).ok_or("Invalid URI encoding");
            bytes.push((digit()?*16+digit()?) as u8);
        } else {bytes.push(b);}
    }
    String::from_utf8(bytes).map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_mcp_initialize_tools_and_resources() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        let index = VaultIndex::open(&vault).unwrap();
        vault
            .create_note(None, "MCP Guide", Some("# MCP Guide\n\nSupports Cursor and Claude Code."), None)
            .unwrap();
        index.rebuild_all(&vault).unwrap();

        // 1. initialize
        let init_resp = McpHandler::handle(
            &vault,
            &index,
            &JsonRpcRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(1)),
                method: "initialize".into(),
                params: None,
            },
        )
        .unwrap();
        assert!(init_resp.error.is_none());
        assert_eq!(
            init_resp.result.as_ref().unwrap()["protocolVersion"],
            MCP_PROTOCOL_VERSION
        );

        // 2. tools/list
        let list_resp = McpHandler::handle(
            &vault,
            &index,
            &JsonRpcRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(2)),
                method: "tools/list".into(),
                params: None,
            },
        )
        .unwrap();
        let tools = list_resp.result.unwrap()["tools"].as_array().unwrap().len();
        assert!(tools >= 12);

        // 3. tools/call -> search_notes
        let call_resp = McpHandler::handle(
            &vault,
            &index,
            &JsonRpcRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(3)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "search_notes",
                    "arguments": { "query": "Cursor" }
                })),
            },
        )
        .unwrap();
        let text = call_resp.result.unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(text.contains("MCP Guide"));

        // 4. resources/read
        let res_resp = McpHandler::handle(
            &vault,
            &index,
            &JsonRpcRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(4)),
                method: "resources/read".into(),
                params: Some(json!({ "uri": "vellum://note/MCP Guide.md" })),
            },
        )
        .unwrap();
        let res_text = res_resp.result.unwrap()["contents"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(res_text.contains("Supports Cursor"));
    }
}
#[cfg(test)]
mod protocol_tests{
    use super::*;
    use std::fs;
    #[test]
    fn negotiation_annotations_templates_and_configs(){
        let dir=tempfile::tempdir().unwrap();
        let v=Vault::open(dir.path()).unwrap();
        let i=VaultIndex::open(&v).unwrap();
        let rpc=|method:&str,params:JsonValue|McpHandler::handle(&v,&i,&JsonRpcRequest{jsonrpc:Some("2.0".into()),id:Some(json!(1)),method:method.into(),params:Some(params)}).unwrap().result.unwrap();
        for version in VERSIONS.into_iter().chain(["unknown"]){
            assert_eq!(rpc("initialize",json!({"protocolVersion":version}))["protocolVersion"],if version=="unknown"{VERSIONS[0]}else{version})
        }
        let definitions=rpc("tools/list",json!({}));
        let tools=definitions["tools"].as_array().unwrap();
        assert_eq!(tools.iter().filter(|t|t["annotations"]["readOnlyHint"]==true).count(),9);
        for t in tools{
            let a=&t["annotations"];
            assert_eq!(a["openWorldHint"],false);
            assert_eq!(a["destructiveHint"],false);
            assert!(a["readOnlyHint"].is_boolean()&&a["idempotentHint"].is_boolean());
        }
        assert_eq!(rpc("resources/templates/list",json!({}))["resourceTemplates"].as_array().unwrap().len(),2);
        let info=McpHandler::build_integration_info(Path::new("Space 中文"),Path::new("Test Path/mcp"),3847);
        assert_eq!(info.tools_count,tools.len());
        for c in info.clients.iter().filter(|c|c.format=="json"){
            for config in std::iter::once(&c.snippet).chain(&c.http_snippet){assert!(serde_json::from_str::<JsonValue>(config).unwrap().is_object());}
        }
    }
    #[test]
    fn patch_databases_resources_and_move(){
        let dir=tempfile::tempdir().unwrap();
        let v=Vault::open(dir.path()).unwrap();
        let i=VaultIndex::open(&v).unwrap();
        let call=|name:&str,args:JsonValue|McpHandler::call_tool(&v,&i,&json!({"name":name,"arguments":args})).unwrap();
        let file=dir.path().join("Alpha.md");
        let raw="# Start\r\nfirst first\r\n## Part\r\nold\r\n## End\r\n";
        fs::write(&file,raw).unwrap();
        fs::write(dir.path().join("Link.md"),"[[Alpha]]").unwrap();
        for old in ["first","missing",""]{
            let response=call("patch_note",json!({"path":"Alpha.md","old_text":old,"new_text":"changed"}));
            assert_eq!(response["isError"],true);assert_eq!(fs::read_to_string(&file).unwrap(),raw);
        }
        let r=call("patch_note",json!({"path":"Alpha.md","old_text":"old","new_text":"new"}));
        assert_eq!(r["isError"],false,"{r}");
        let r=call("patch_note",json!({"path":"Alpha.md","heading":"Part","content":"added"}));
        assert_eq!(r["isError"],false,"{r}");
        assert_eq!(fs::read_to_string(&file).unwrap(),raw.replace("old","new\r\nadded"));
        let r=call("rename_note",json!({"path":"Alpha.md","new_path":"Project/Beta.md"}));
        assert_eq!(r["isError"],false,"{r}");
        assert!(dir.path().join("Project/Beta.md").exists()&&!file.exists());
        assert!(v.read_note("Link.md").unwrap().body.contains("[[Beta]]"));
        assert!(!HistoryManager::list_snapshots(&v,"Project/Beta.md").unwrap().is_empty());
        let db=DatabaseEngine::create_database(&v,"Data","DB",None).unwrap();
        fs::copy(dir.path().join(&db),dir.path().join("Second.base.json")).unwrap();
        let r=call("list_databases",json!({}));
        let list:JsonValue=serde_json::from_str(r["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(list.as_array().unwrap().len(),2);
        assert!(list[0]["columns"].is_array()&&list[1]["views"].is_array());
        let r=McpHandler::read_resource(&v,&i,&json!({"uri":"vellum://database/Data%2F_database.json"})).unwrap();
        assert!(r["contents"][0]["text"].as_str().unwrap().contains("columns"));
    }
    #[test]
    fn reveal_and_tool_paths_are_bounded(){
        let dir=tempfile::tempdir().unwrap();
        let v=Vault::open(dir.path()).unwrap();
        fs::write(dir.path().join("here.md"),"ok").unwrap();
        assert!(v.checked_target("",true).is_ok());
        assert!(v.checked_target("here.md",true).is_ok());
        assert!(v.checked_target("missing.md",true).is_err());
        for bad in ["../here.md","/here.md","C:\\here.md",".vellum/index.md","x/../../outside.md","note.md:other"]{
            assert!(v.checked_target(bad,false).is_err());
            assert!(notes::validate(&v,"write_note",&json!({"path":bad,"body":"replace"})).is_err());
        }
        #[cfg(unix)]{
            std::os::unix::fs::symlink(dir.path().parent().unwrap(),dir.path().join("outside")).unwrap();
            assert!(v.checked_target("outside",true).is_err());
        }
    }
}
