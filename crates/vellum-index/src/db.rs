use crate::models::{
    BacklinkItem, BacklinksPanelData, GraphData, GraphEdge, GraphNode, IndexedNoteSummary,
    IndexedTask, OutgoingLinkItem, SearchHit, TagCount, UnlinkedMention,
};
use rusqlite::{params, Connection};
use serde_json::Value as JsonValue;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};
use thiserror::Error;
use vellum_core::{derive_note_title, extract_aliases, normalize_rel_path, NoteDocument, Vault};

#[derive(Debug, Error)]
pub enum IndexError {
    #[error("SQLite error: {0}")]
    Sql(#[from] rusqlite::Error),

    #[error("Core error: {0}")]
    Core(#[from] vellum_core::CoreError),

    #[error("Lock poisoned")]
    Lock,
}

pub type IndexResult<T> = Result<T, IndexError>;

/// Derived SQLite index (FTS5 + Backlinks + Graph + Properties + Tasks) rebuilt cleanly from Vault files.
#[derive(Clone)]
pub struct VaultIndex {
    conn: Arc<Mutex<Connection>>,
}

impl VaultIndex {
    pub fn open(vault: &Vault) -> IndexResult<Self> {
        let db_path = vault.meta_dir().join("index.sqlite");
        Self::open_path(&db_path)
    }

    pub fn open_path(db_path: &Path) -> IndexResult<Self> {
        let conn = Connection::open(db_path)?;
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS notes (
                path TEXT PRIMARY KEY,
                id TEXT NOT NULL,
                title TEXT NOT NULL,
                icon TEXT,
                folder TEXT NOT NULL,
                aliases_json TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                properties_json TEXT NOT NULL,
                headings_json TEXT NOT NULL,
                body TEXT NOT NULL,
                word_count INTEGER NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
                path UNINDEXED,
                title,
                tags,
                body_segmented,
                tokenize = 'unicode61'
            );

            CREATE TABLE IF NOT EXISTS links (
                source_path TEXT NOT NULL,
                target_raw TEXT NOT NULL,
                target_path TEXT,
                alias TEXT,
                heading TEXT,
                block_id TEXT,
                is_embed INTEGER NOT NULL,
                line_no INTEGER NOT NULL,
                context TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_links_source ON links(source_path);
            CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_path);

            CREATE TABLE IF NOT EXISTS tags (
                path TEXT NOT NULL,
                tag TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
            CREATE INDEX IF NOT EXISTS idx_tags_path ON tags(path);

            CREATE TABLE IF NOT EXISTS tasks (
                path TEXT NOT NULL,
                line_no INTEGER NOT NULL,
                text TEXT NOT NULL,
                completed INTEGER NOT NULL,
                due_date TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_tasks_path ON tasks(path);
            "#,
        )?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Full vault rebuild from disk (fast & deterministic; guarantees SQLite is always a pure derived cache).
    pub fn rebuild_all(&self, vault: &Vault) -> IndexResult<usize> {
        let mut lookup = TargetLookup::default();
        let mut conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM notes", [])?;
        tx.execute("DELETE FROM notes_fts", [])?;
        tx.execute("DELETE FROM links", [])?;
        tx.execute("DELETE FROM tags", [])?;
        tx.execute("DELETE FROM tasks", [])?;

        // Release each parsed document immediately after insertion. Later titles,
        // aliases or duplicate names can change an earlier link's target, so
        // resolve again with the complete lookup before publishing the index.
        let count = vault.visit_index_notes(|doc| -> IndexResult<()> {
            lookup.add(&doc.path, &doc.title, extract_aliases(&doc.properties));
            insert_note_tx(&tx, doc, &lookup)?;
            Ok(())
        })?;
        lookup.refresh_links(&tx)?;
        tx.commit()?;
        Ok(count)
    }

    /// Incrementally re-index a single note after edit/create.
    pub fn upsert_note(&self, vault: &Vault, rel_path: &str) -> IndexResult<()> {
        let clean = normalize_rel_path(rel_path);
        let doc = match vault.read_note(&clean) {
            Ok(d) => d,
            Err(_) => return self.remove_note(&clean),
        };

        let mut conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let tx = conn.transaction()?;
        let (lookup, identity_changed) = TargetLookup::read(&tx, Some(&doc))?;
        delete_note_tx(&tx, &clean)?;
        insert_note_tx(&tx, &doc, &lookup)?;
        if identity_changed {
            lookup.refresh_links(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove_note(&self, rel_path: &str) -> IndexResult<()> {
        let clean = normalize_rel_path(rel_path);
        let mut conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let tx = conn.transaction()?;
        delete_note_tx(&tx, &clean)?;
        TargetLookup::read(&tx, None)?.0.refresh_links(&tx)?;
        tx.commit()?;
        Ok(())
    }

    pub fn resolve_link_target(&self, target: &str) -> IndexResult<Option<String>> {
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        Ok(TargetLookup::read(&conn, None)?.0.resolve(target, ""))
    }

    /// Full-text search supporting Obsidian operators (`tag:#x`, `path:dir`, `title:foo`) + CJK/Latin BM25.
    pub fn search(&self, query: &str, limit: usize) -> IndexResult<Vec<SearchHit>> {
        let parsed = parse_search_query(query);
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;

        let mut results: Vec<SearchHit> = Vec::new();
        if !parsed.terms.is_empty() {
            let fts_query = build_fts_query(&parsed.terms);
            let sql = r#"
                SELECT n.path, n.title, n.icon, n.tags_json, n.updated_at, n.body,
                       bm25(notes_fts) AS rank
                FROM notes_fts
                JOIN notes n ON n.path = notes_fts.path
                WHERE notes_fts MATCH ?1
                ORDER BY rank ASC
                LIMIT ?2
            "#;
            if let Ok(mut stmt) = conn.prepare(sql) {
                let rows = stmt.query_map(params![fts_query, (limit * 4) as i64], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, f64>(6)?,
                    ))
                });
                if let Ok(iter) = rows {
                    for item in iter.flatten() {
                        let (path, title, icon, tags_json, updated_at, body, rank) = item;
                        let tags: Vec<String> =
                            serde_json::from_str(&tags_json).unwrap_or_default();
                        if !matches_filters(&path, &title, &tags, &parsed) {
                            continue;
                        }
                        results.push(SearchHit {
                            path,
                            title,
                            icon,
                            snippet: extract_snippet(&body, &parsed.terms),
                            score: -rank,
                            tags,
                            updated_at,
                        });
                    }
                }
            }

            // Fallback substring match (helps exact symbols or short tokens not matched by FTS)
            if results.is_empty() {
                let needle = parsed.terms.join(" ").to_lowercase();
                let mut stmt = conn.prepare(
                    "SELECT path, title, icon, tags_json, updated_at, body FROM notes ORDER BY updated_at DESC",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                    ))
                })?;
                for item in rows.flatten() {
                    let (path, title, icon, tags_json, updated_at, body) = item;
                    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                    if !matches_filters(&path, &title, &tags, &parsed) {
                        continue;
                    }
                    if title.to_lowercase().contains(&needle)
                        || body.to_lowercase().contains(&needle)
                        || path.to_lowercase().contains(&needle)
                    {
                        results.push(SearchHit {
                            path,
                            title,
                            icon,
                            snippet: extract_snippet(&body, &parsed.terms),
                            score: 1.0,
                            tags,
                            updated_at,
                        });
                    }
                }
            }
        } else {
            // Filter-only or empty query (recent notes)
            let mut stmt = conn.prepare(
                "SELECT path, title, icon, tags_json, updated_at, body FROM notes ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })?;
            for item in rows.flatten() {
                let (path, title, icon, tags_json, updated_at, body) = item;
                let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                if !matches_filters(&path, &title, &tags, &parsed) {
                    continue;
                }
                results.push(SearchHit {
                    path,
                    title,
                    icon,
                    snippet: body.lines().take(2).collect::<Vec<_>>().join(" ").chars().take(140).collect(),
                    score: 1.0,
                    tags,
                    updated_at,
                });
            }
        }

        results.truncate(limit);
        Ok(results)
    }

    /// Return Linked Backlinks, Unlinked Mentions, and Outgoing Links for a given note.
    pub fn get_backlinks(&self, rel_path: &str) -> IndexResult<BacklinksPanelData> {
        let clean = normalize_rel_path(rel_path);
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;

        // 1. Linked mentions
        let mut linked = Vec::new();
        {
            let mut stmt = conn.prepare(
                r#"
                SELECT l.source_path, COALESCE(n.title, l.source_path), l.line_no, l.context, l.is_embed, l.alias, l.target_raw
                FROM links l
                LEFT JOIN notes n ON n.path = l.source_path
                WHERE l.target_path = ?1 AND l.source_path != ?1
                ORDER BY l.source_path, l.line_no, l.rowid
                "#,
            )?;
            let rows = stmt.query_map(params![clean], |row| {
                Ok(BacklinkItem {
                    target_raw: row.get(6)?,
                    source_path: row.get(0)?,
                    source_title: row.get(1)?,
                    line: row.get::<_, i64>(2)? as usize,
                    context: row.get(3)?,
                    is_embed: row.get::<_, i64>(4)? != 0,
                    alias: row.get(5)?,
                })
            })?;
            for r in rows.flatten() {
                linked.push(r);
            }
        }

        // 2. Outgoing links
        let mut outgoing = Vec::new();
        {
            let mut stmt = conn.prepare(
                r#"
                SELECT l.target_raw, l.target_path, COALESCE(n.title, l.target_raw), l.is_embed, l.line_no, l.heading, l.block_id
                FROM links l
                LEFT JOIN notes n ON n.path = l.target_path
                WHERE l.source_path = ?1
                ORDER BY l.line_no, l.rowid
                "#,
            )?;
            let rows = stmt.query_map(params![clean], |row| {
                let target_path: Option<String> = row.get(1)?;
                Ok(OutgoingLinkItem {
                    target_raw: row.get(0)?,
                    heading: row.get(5)?,
                    block_id: row.get(6)?,
                    exists: target_path.is_some(),
                    target_path,
                    target_title: row.get(2)?,
                    is_embed: row.get::<_, i64>(3)? != 0,
                    line: row.get::<_, i64>(4)? as usize,
                })
            })?;
            for r in rows.flatten() {
                outgoing.push(r);
            }
        }

        // 3. Unlinked mentions (occurrences of note title or aliases not already inside [[...]])
        let mut unlinked = Vec::new();
        let target_terms: Vec<String> = {
            let mut stmt = conn.prepare("SELECT title, aliases_json FROM notes WHERE path = ?1")?;
            let mut terms = Vec::new();
            if let Ok((title, aliases_json)) =
                stmt.query_row(params![clean], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            {
                if title.chars().count() >= 2 {
                    terms.push(title);
                }
                if let Ok(aliases) = serde_json::from_str::<Vec<String>>(&aliases_json) {
                    for a in aliases {
                        if a.chars().count() >= 2 {
                            terms.push(a);
                        }
                    }
                }
            }
            terms
        };

        if !target_terms.is_empty() {
            let mut stmt = conn.prepare("SELECT path, title, body FROM notes WHERE path != ?1")?;
            let rows = stmt.query_map(params![clean], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            'sources: for (src_path, src_title, body) in rows.flatten() {
                let mut fence = None;
                for (idx, line) in body.lines().enumerate() {
                    let trimmed = line.trim_start();
                    if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                        let marker = &trimmed[..3];
                        if fence.is_none() { fence = Some(marker); }
                        else if fence == Some(marker) { fence = None; }
                        continue;
                    }
                    // Offer only plain lines that can be converted without touching existing markup.
                    if fence.is_some() || line.starts_with("    ") || line.starts_with('\t')
                        || line.contains(['[', ']', '`', '<', '>', '|']) || line.contains("://")
                        || trimmed.starts_with('#') || trimmed.chars().count() > 160 { continue; }
                    let lower_line = line.to_lowercase();
                    for term in &target_terms {
                        let lower_term = term.to_lowercase();
                        if lower_line.contains(&lower_term)
                            && !term.contains(['[', ']', '|'])
                        {
                            unlinked.push(UnlinkedMention {
                                source_path: src_path.clone(),
                                source_title: src_title.clone(),
                                line: idx + 1,
                                context: line.trim().chars().take(160).collect(),
                                matched_term: term.clone(),
                            });
                            break;
                        }
                    }
                    if unlinked.len() >= 40 {
                        break 'sources;
                    }
                }
            }
        }

        Ok(BacklinksPanelData {
            linked,
            unlinked,
            outgoing,
        })
    }

    /// Global knowledge graph across all notes & unresolved ghost links.
    pub fn get_global_graph(&self, include_orphans: bool) -> IndexResult<GraphData> {
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let mut node_map: HashMap<String, GraphNode> = HashMap::new();

        {
            let mut stmt = conn.prepare(
                "SELECT path, title, icon, folder, tags_json, word_count FROM notes",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)? as usize,
                ))
            })?;
            for (path, title, icon, folder, tags_json, word_count) in rows.flatten() {
                let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                let group = tags
                    .first()
                    .cloned()
                    .or_else(|| {
                        if folder.is_empty() {
                            None
                        } else {
                            Some(folder.split('/').next().unwrap_or(&folder).to_string())
                        }
                    })
                    .unwrap_or_else(|| "Root".to_string());
                node_map.insert(
                    path.clone(),
                    GraphNode {
                        id: path,
                        title,
                        icon,
                        group,
                        tags,
                        degree: 0,
                        exists: true,
                        word_count,
                    },
                );
            }
        }

        let mut edges = Vec::new();
        let mut seen_edges: HashSet<(String, String)> = HashSet::new();
        {
            let mut stmt =
                conn.prepare("SELECT source_path, target_raw, target_path, is_embed FROM links")?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)? != 0,
                ))
            })?;
            for (src, tgt_raw, tgt_path, is_embed) in rows.flatten() {
                let target_id = if let Some(tp) = tgt_path {
                    tp
                } else {
                    let ghost = format!("ghost:{tgt_raw}");
                    node_map.entry(ghost.clone()).or_insert_with(|| GraphNode {
                        id: ghost.clone(),
                        title: tgt_raw.clone(),
                        icon: None,
                        group: "Unresolved".to_string(),
                        tags: Vec::new(),
                        degree: 0,
                        exists: false,
                        word_count: 0,
                    });
                    ghost
                };
                if src == target_id {
                    continue;
                }
                if seen_edges.insert((src.clone(), target_id.clone())) {
                    if let Some(n) = node_map.get_mut(&src) {
                        n.degree += 1;
                    }
                    if let Some(n) = node_map.get_mut(&target_id) {
                        n.degree += 1;
                    }
                    edges.push(GraphEdge {
                        source: src,
                        target: target_id,
                        is_embed,
                    });
                }
            }
        }

        let nodes: Vec<GraphNode> = node_map
            .into_values()
            .filter(|n| include_orphans || n.degree > 0)
            .collect();

        Ok(GraphData { nodes, edges })
    }

    /// Local ego-graph around a specific note up to `depth` hops (1..3).
    pub fn get_local_graph(&self, rel_path: &str, depth: usize) -> IndexResult<GraphData> {
        let clean = normalize_rel_path(rel_path);
        let full = self.get_global_graph(true)?;
        let mut adj: HashMap<String, Vec<String>> = HashMap::new();
        for e in &full.edges {
            adj.entry(e.source.clone()).or_default().push(e.target.clone());
            adj.entry(e.target.clone()).or_default().push(e.source.clone());
        }

        let mut visited: HashSet<String> = HashSet::new();
        let mut queue: VecDeque<(String, usize)> = VecDeque::new();
        visited.insert(clean.clone());
        queue.push_back((clean, 0));

        let max_depth = depth.clamp(1, 3);
        while let Some((curr, d)) = queue.pop_front() {
            if d >= max_depth {
                continue;
            }
            if let Some(neighbors) = adj.get(&curr) {
                for nb in neighbors {
                    if visited.insert(nb.clone()) {
                        queue.push_back((nb.clone(), d + 1));
                    }
                }
            }
        }

        let nodes = full
            .nodes
            .into_iter()
            .filter(|n| visited.contains(&n.id))
            .collect();
        let edges = full
            .edges
            .into_iter()
            .filter(|e| visited.contains(&e.source) && visited.contains(&e.target))
            .collect();

        Ok(GraphData { nodes, edges })
    }

    pub fn list_tags(&self) -> IndexResult<Vec<TagCount>> {
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let mut stmt = conn.prepare(
            "SELECT tag, COUNT(*) as cnt FROM tags GROUP BY tag ORDER BY cnt DESC, tag ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(TagCount {
                tag: r.get(0)?,
                count: r.get::<_, i64>(1)? as usize,
            })
        })?;
        Ok(rows.flatten().collect())
    }

    pub fn list_tasks(&self, only_open: bool) -> IndexResult<Vec<IndexedTask>> {
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let sql = if only_open {
            "SELECT t.path, COALESCE(n.title, t.path), t.line_no, t.text, t.completed, t.due_date FROM tasks t LEFT JOIN notes n ON n.path = t.path WHERE t.completed = 0 ORDER BY t.due_date IS NULL, t.due_date ASC, t.path ASC"
        } else {
            "SELECT t.path, COALESCE(n.title, t.path), t.line_no, t.text, t.completed, t.due_date FROM tasks t LEFT JOIN notes n ON n.path = t.path ORDER BY t.completed ASC, t.due_date IS NULL, t.due_date ASC"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |r| {
            Ok(IndexedTask {
                path: r.get(0)?,
                note_title: r.get(1)?,
                line: r.get::<_, i64>(2)? as usize,
                text: r.get(3)?,
                completed: r.get::<_, i64>(4)? != 0,
                due_date: r.get(5)?,
            })
        })?;
        Ok(rows.flatten().collect())
    }

    /// Relation pickers only need labels and source membership, never note bodies.
    pub fn note_labels(&self, include: impl Fn(&str, &[String]) -> bool) -> IndexResult<Vec<(String, String)>> {
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let mut stmt = conn.prepare("SELECT path, title, tags_json FROM notes ORDER BY updated_at DESC")?;
        let mut rows = stmt.query([])?;
        let mut labels = Vec::new();
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            let tags: String = row.get(2)?;
            let tags: Vec<String> = serde_json::from_str(&tags).unwrap_or_default();
            if include(&path, &tags) {
                labels.push((path, row.get(1)?));
            }
        }
        Ok(labels)
    }

    pub fn list_all_notes(&self) -> IndexResult<Vec<IndexedNoteSummary>> {
        let conn = self.conn.lock().map_err(|_| IndexError::Lock)?;
        let mut stmt = conn.prepare(
            "SELECT path, id, title, icon, folder, tags_json, properties_json, word_count, updated_at, body FROM notes ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let tags_json: String = r.get(5)?;
            let props_json: String = r.get(6)?;
            let body: String = r.get(9)?;
            let preview: String = body
                .lines()
                .filter(|l| !l.trim().is_empty())
                .take(3)
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(180)
                .collect();
            Ok(IndexedNoteSummary {
                path: r.get(0)?,
                id: r.get(1)?,
                title: r.get(2)?,
                icon: r.get(3)?,
                folder: r.get(4)?,
                tags: serde_json::from_str(&tags_json).unwrap_or_default(),
                properties: serde_json::from_str::<BTreeMap<String, JsonValue>>(&props_json)
                    .unwrap_or_default(),
                word_count: r.get::<_, i64>(7)? as usize,
                updated_at: r.get(8)?,
                body_preview: preview,
            })
        })?;
        Ok(rows.flatten().collect())
    }
}

fn delete_note_tx(tx: &rusqlite::Transaction<'_>, rel_path: &str) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM notes WHERE path = ?1", params![rel_path])?;
    tx.execute("DELETE FROM notes_fts WHERE path = ?1", params![rel_path])?;
    tx.execute("DELETE FROM links WHERE source_path = ?1", params![rel_path])?;
    tx.execute("DELETE FROM tags WHERE path = ?1", params![rel_path])?;
    tx.execute("DELETE FROM tasks WHERE path = ?1", params![rel_path])?;
    Ok(())
}

fn insert_note_tx(
    tx: &rusqlite::Transaction<'_>,
    doc: &NoteDocument,
    lookup: &TargetLookup,
) -> rusqlite::Result<()> {
    let folder = match doc.path.rsplit_once('/') {
        Some((dir, _)) => dir.to_string(),
        None => String::new(),
    };
    let aliases = extract_aliases(&doc.properties);
    let aliases_json = serde_json::to_string(&aliases).unwrap_or_else(|_| "[]".to_string());
    let tags_json = serde_json::to_string(&doc.tags).unwrap_or_else(|_| "[]".to_string());
    let props_json = serde_json::to_string(&doc.properties).unwrap_or_else(|_| "{}".to_string());
    let headings_json = serde_json::to_string(&doc.headings).unwrap_or_else(|_| "[]".to_string());

    tx.prepare_cached(
        "INSERT INTO notes (path, id, title, icon, folder, aliases_json, tags_json, properties_json, headings_json, body, word_count, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
    )?
    .execute(params![
        doc.path,
        doc.id,
        doc.title,
        doc.appearance.icon,
        folder,
        aliases_json,
        tags_json,
        props_json,
        headings_json,
        doc.body,
        doc.word_count as i64,
        doc.updated_at,
    ])?;

    tx.prepare_cached(
        "INSERT INTO notes_fts (path, title, tags, body_segmented) VALUES (?1, ?2, ?3, ?4)",
    )?
    .execute(params![
        doc.path,
        segment_cjk(&doc.title),
        doc.tags.join(" "),
        segment_cjk(&doc.body.lines().map(|line| if line.trim().starts_with("<!-- vellum:") {""} else {line}).collect::<Vec<_>>().join("\n")),
    ])?;

    if !doc.links.is_empty() {
        let mut link_stmt = tx.prepare_cached(
            "INSERT INTO links (source_path, target_raw, target_path, alias, heading, block_id, is_embed, line_no, context) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )?;
        for link in &doc.links {
            let resolved = lookup.resolve(&link.target, &doc.path);
            link_stmt.execute(params![
                doc.path,
                link.target,
                resolved,
                link.alias,
                link.heading,
                link.block_id,
                if link.is_embed { 1i64 } else { 0i64 },
                link.line as i64,
                link.context,
            ])?;
        }
    }

    if !doc.tags.is_empty() {
        let mut tag_stmt = tx.prepare_cached("INSERT INTO tags (path, tag) VALUES (?1, ?2)")?;
        for tag in &doc.tags {
            tag_stmt.execute(params![doc.path, tag])?;
        }
    }

    if !doc.tasks.is_empty() {
        let mut task_stmt = tx.prepare_cached(
            "INSERT INTO tasks (path, line_no, text, completed, due_date) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for task in &doc.tasks {
            task_stmt.execute(params![
                doc.path,
                task.line as i64,
                task.text,
                if task.completed { 1i64 } else { 0i64 },
                task.due_date,
            ])?;
        }
    }

    Ok(())
}

// Explicit vault paths win. Ambiguous short names must never resolve by insertion order.
#[derive(Default)]
struct TargetLookup {
    paths: HashMap<String, String>,
    names: HashMap<String, Option<String>>,
}

impl TargetLookup {
    fn add(&mut self, path: &str, title: &str, aliases: Vec<String>) {
        self.paths.insert(path.trim_end_matches(".md").to_lowercase(), path.to_owned());
        for name in aliases.into_iter().chain([derive_note_title(path), title.to_owned()]) {
            self.names.entry(name.trim().to_lowercase())
                .and_modify(|known| {
                    if known.as_deref() != Some(path) { *known = None; }
                })
                .or_insert_with(|| Some(path.to_owned()));
        }
    }

    fn read(conn: &Connection, replacement: Option<&NoteDocument>) -> rusqlite::Result<(Self, bool)> {
        let mut lookup = Self::default();
        let mut changed = replacement.is_some();
        let mut stmt = conn.prepare("SELECT path, title, aliases_json FROM notes")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            let title: String = row.get(1)?;
            let aliases: Vec<String> = serde_json::from_str(&row.get::<_, String>(2)?).unwrap_or_default();
            if let Some(doc) = replacement.filter(|d| d.path == path) {
                changed = title != doc.title || aliases != extract_aliases(&doc.properties);
            } else {
                lookup.add(&path, &title, aliases);
            }
        }
        if let Some(doc) = replacement {
            lookup.add(&doc.path, &doc.title, extract_aliases(&doc.properties));
        }
        Ok((lookup, changed))
    }

    fn resolve(&self, name: &str, source: &str) -> Option<String> {
        if name.is_empty() { return (!source.is_empty()).then(|| source.to_owned()); }
        let key = name.trim().trim_end_matches(".md").to_lowercase();
        self.paths.get(&key).cloned().or_else(|| self.names.get(&key).cloned().flatten())
    }

    fn refresh_links(&self, tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<()> {
        let mut stmt = tx.prepare("SELECT rowid, source_path, target_raw, target_path FROM links")?;
        let mut rows = stmt.query([])?;
        let mut updates = Vec::new();
        while let Some(row) = rows.next()? {
            let next = self.resolve(&row.get::<_, String>(2)?, &row.get::<_, String>(1)?);
            if next != row.get::<_, Option<String>>(3)? {
                updates.push((row.get::<_, i64>(0)?, next));
            }
        }
        let mut update = tx.prepare("UPDATE links SET target_path = ?1 WHERE rowid = ?2")?;
        for (id, path) in updates { update.execute(params![path, id])?; }
        Ok(())
    }
}

/// Insert spaces around CJK characters so SQLite FTS5 `unicode61` supports full Chinese/Japanese/Korean search.
pub fn segment_cjk(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 32);
    for ch in input.chars() {
        if is_cjk(ch) {
            out.push(' ');
            out.push(ch);
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

struct ParsedQuery {
    tags: Vec<String>,
    path_prefix: Option<String>,
    title_contains: Option<String>,
    terms: Vec<String>,
}

fn parse_search_query(raw: &str) -> ParsedQuery {
    let mut tags = Vec::new();
    let mut path_prefix = None;
    let mut title_contains = None;
    let mut terms = Vec::new();

    for token in raw.split_whitespace() {
        if let Some(t) = token.strip_prefix("tag:") {
            let clean = t.trim_start_matches('#').to_lowercase();
            if !clean.is_empty() {
                tags.push(clean);
            }
        } else if token.starts_with('#') && token.len() > 1 {
            tags.push(token[1..].to_lowercase());
        } else if let Some(p) = token.strip_prefix("path:") {
            if !p.is_empty() {
                path_prefix = Some(p.to_lowercase());
            }
        } else if let Some(t) = token.strip_prefix("title:") {
            if !t.is_empty() {
                title_contains = Some(t.to_lowercase());
            }
        } else {
            terms.push(token.to_string());
        }
    }

    ParsedQuery {
        tags,
        path_prefix,
        title_contains,
        terms,
    }
}

fn build_fts_query(terms: &[String]) -> String {
    let mut parts = Vec::new();
    for term in terms {
        let seg = segment_cjk(term);
        for tok in seg.split_whitespace() {
            let clean: String = tok
                .chars()
                .filter(|c| c.is_alphanumeric() || is_cjk(*c) || *c == '_')
                .collect();
            if !clean.is_empty() {
                if clean.chars().all(is_cjk) {
                    parts.push(format!("\"{clean}\""));
                } else {
                    parts.push(format!("\"{clean}\"*"));
                }
            }
        }
    }
    if parts.is_empty() {
        "\"\"".to_string()
    } else {
        parts.join(" AND ")
    }
}

fn matches_filters(path: &str, title: &str, tags: &[String], q: &ParsedQuery) -> bool {
    if let Some(prefix) = &q.path_prefix {
        if !path.to_lowercase().contains(prefix) {
            return false;
        }
    }
    if let Some(tc) = &q.title_contains {
        if !title.to_lowercase().contains(tc) {
            return false;
        }
    }
    for req_tag in &q.tags {
        if !tags.iter().any(|t| t.to_lowercase().starts_with(req_tag)) {
            return false;
        }
    }
    true
}

fn extract_snippet(body: &str, terms: &[String]) -> String {
    let first_term = terms.first().map(|s| s.to_lowercase()).unwrap_or_default();
    if !first_term.is_empty() {
        for line in body.lines() {
            if line.to_lowercase().contains(&first_term) {
                return line.trim().chars().take(160).collect();
            }
        }
    }
    body.lines()
        .filter(|l| !l.trim().is_empty())
        .take(2)
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn path_priority_ambiguity_and_incremental_backlinks() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        let index = VaultIndex::open(&vault).unwrap();
        let a = vault.create_note(Some("甲"), "计划", Some("一段 ^abc"), None).unwrap();
        let src = vault.create_note(None, "周报", Some("[[计划]] [[甲/计划#^abc|细节]] [[#标题]]"), None).unwrap();
        index.rebuild_all(&vault).unwrap();
        assert_eq!(index.get_backlinks(&a.path).unwrap().linked.len(), 2);
        let b = vault.create_note(Some("乙"), "计划", None, None).unwrap();
        index.upsert_note(&vault, &b.path).unwrap();
        assert!(index.resolve_link_target("计划").unwrap().is_none());
        assert_eq!(index.resolve_link_target("甲/计划.md").unwrap().unwrap(), a.path);
        let links = index.get_backlinks(&src.path).unwrap().outgoing;
        assert!(!links[0].exists);
        assert_eq!(links[1].block_id.as_deref(), Some("abc"));
        assert_eq!(links[2].target_path.as_ref(), Some(&src.path));
        assert_eq!(index.get_backlinks(&a.path).unwrap().linked.len(), 1);
        index.remove_note(&b.path).unwrap();
        assert_eq!(index.get_backlinks(&a.path).unwrap().linked.len(), 2);
    }

    #[test]
    fn only_suggest_plain_unlinked_mentions() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        let index = VaultIndex::open(&vault).unwrap();
        let a = vault.create_note(None, "联调", None, None).unwrap();
        vault.create_note(None, "备忘", Some("~~~\n联调\n~~~\n[[计划|联调]]\n`联调`\n安排联调"), None).unwrap();
        index.rebuild_all(&vault).unwrap();
        let mentions = index.get_backlinks(&a.path).unwrap().unlinked;
        assert_eq!(mentions.len(), 1);
        assert_eq!(mentions[0].context, "安排联调");
    }

    #[test]
    fn test_fts5_cjk_search_backlinks_and_graph() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();

        vault
            .create_note(
                Some("Knowledge"),
                "Rust 架构",
                Some("# Rust 架构\n\n使用 SQLite FTS5 构建本地知识图谱，参见 [[数据库引擎]] #rust #architecture"),
                None,
            )
            .unwrap();
        vault
            .create_note(
                Some("Knowledge"),
                "数据库引擎",
                Some("# 数据库引擎\n\n这里提到 Rust 架构 但还没加双链。\n- [ ] 实现公式求值 📅 2026-12-25"),
                None,
            )
            .unwrap();

        let index = VaultIndex::open(&vault).unwrap();
        let count = index.rebuild_all(&vault).unwrap();
        assert_eq!(count, 2);

        // Chinese FTS5 search
        let hits = index.search("知识图谱", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Rust 架构");

        // Tag filter search
        let tag_hits = index.search("tag:#rust", 10).unwrap();
        assert_eq!(tag_hits.len(), 1);

        // Backlinks & unlinked mentions
        let bl = index.get_backlinks("Knowledge/数据库引擎.md").unwrap();
        assert_eq!(bl.linked.len(), 1);
        assert_eq!(bl.linked[0].source_title, "Rust 架构");

        let unlinked = index.get_backlinks("Knowledge/Rust 架构.md").unwrap();
        assert_eq!(unlinked.unlinked.len(), 1);
        assert_eq!(unlinked.unlinked[0].source_title, "数据库引擎");

        // Global & local graph
        let g = index.get_global_graph(true).unwrap();
        assert_eq!(g.nodes.len(), 2);
        assert_eq!(g.edges.len(), 1);

        // Tasks
        let tasks = index.list_tasks(true).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].due_date.as_deref(), Some("2026-12-25"));
    }
}
