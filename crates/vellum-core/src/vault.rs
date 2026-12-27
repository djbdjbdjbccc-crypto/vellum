use crate::error::{CoreError, CoreResult};
use crate::frontmatter::{
    extract_appearance, extract_frontmatter_tags, parse_frontmatter, serialize_frontmatter,
};
use crate::markdown::{parse_markdown_body};
use crate::models::{
    CanvasDocument, CssSnippet, NoteDocument, PluginManifest, ThemeFile, TrashEntry,
    VaultInfo, VaultTreeNode,
};
use base64::Engine;
use chrono::{DateTime, Local, Utc};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

pub const META_DIR: &str = ".vellum";
pub const DATABASE_MANIFEST: &str = "_database.json";

/// Local-first Vault manager responsible for reading/writing Markdown notes, Folder-Notes,
/// databases, JSON Canvas files, plugins, themes, snippets, templates, and trash.
#[derive(Debug, Clone)]
pub struct Vault {
    root: PathBuf,
}

impl Vault {
    pub fn open(root: impl AsRef<Path>) -> CoreResult<Self> {
        let root_path = root.as_ref().to_path_buf();
        if !root_path.exists() {
            fs::create_dir_all(&root_path)?;
        }
        let vault = Self {
            root: fs::canonicalize(&root_path).unwrap_or(root_path),
        };
        vault.ensure_meta_dirs()?;
        Ok(vault)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn meta_dir(&self) -> PathBuf {
        self.root.join(META_DIR)
    }

    pub fn ensure_meta_dirs(&self) -> CoreResult<()> {
        for sub in [
            "",
            "plugins",
            "themes",
            "snippets",
            "history",
            "trash",
            "templates",
        ] {
            let p = if sub.is_empty() {
                self.meta_dir()
            } else {
                self.meta_dir().join(sub)
            };
            fs::create_dir_all(p)?;
        }
        Ok(())
    }

    /// Resolve a vault-relative path safely: prevents path traversal, hidden dotfiles/dirs
    /// (`.git`, `.vellum`), Windows NTFS ADS (`:`), and symlink/junction escapes outside Vault.
    pub fn resolve_rel(&self, rel: &str) -> CoreResult<PathBuf> {
        let clean = normalize_rel_path(rel);
        let p = Path::new(&clean);
        for comp in p.components() {
            match comp {
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(CoreError::InvalidPath(rel.to_string()));
                }
                _ => {}
            }
        }
        self.checked_target(&clean, false)
    }

    /// Check user-supplied paths before passing them to a shell or an external client.
    /// Only an empty path denotes the vault itself. New files may have missing ancestors.
    pub fn checked_target(&self, rel: &str, must_exist: bool) -> CoreResult<PathBuf> {
        let invalid = || CoreError::InvalidPath(rel.to_owned());
        let root = self.root.canonicalize()?;
        if rel.is_empty() { return Ok(root); }
        let mut target = root.clone();
        for part in rel.split(['/', '\\']) {
            if part.starts_with('.') || part.ends_with(['.', ' ']) || part.is_empty() || part.contains([':', '\0']) {
                return Err(invalid());
            }
            target.push(part);
            match target.symlink_metadata() {
                Ok(meta) => {
                    if meta.is_symlink() { return Err(invalid()); }
                    target = target.canonicalize()?;
                    if !target.starts_with(&root) { return Err(invalid()); }
                }
                Err(e) if !must_exist && e.kind()==std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
        }
        Ok(target)
    }

    /// Convert an absolute path inside the vault into normalized forward-slash relative path.
    pub fn to_rel(&self, abs: &Path) -> CoreResult<String> {
        let rel = abs
            .strip_prefix(&self.root)
            .map_err(|_| CoreError::InvalidPath(abs.display().to_string()))?;
        Ok(path_to_forward_slash(rel))
    }

    pub fn info(&self) -> CoreResult<VaultInfo> {
        let mut note_count = 0usize;
        let mut database_count = 0usize;
        let mut canvas_count = 0usize;

        for entry in self.walk_vault_files() {
            let name = entry.file_name().to_string_lossy();
            if name.ends_with(".md") {
                note_count += 1;
            } else if name == DATABASE_MANIFEST || name.ends_with(".base.json") {
                database_count += 1;
            } else if name.ends_with(".canvas") {
                canvas_count += 1;
            }
        }

        let name = self
            .root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Vellum Vault".to_string());

        Ok(VaultInfo {
            root_path: self.root.display().to_string(),
            name,
            note_count,
            database_count,
            canvas_count,
        })
    }

    pub fn walk_vault_files(&self) -> Vec<walkdir::DirEntry> {
        WalkDir::new(&self.root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                if e.depth() == 0 {
                    return true;
                }
                let name = e.file_name().to_string_lossy();
                !name.starts_with('.') && name != "node_modules"
            })
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
            .collect()
    }

    pub fn list_markdown_paths(&self) -> Vec<String> {
        let mut out = Vec::new();
        for entry in self.walk_vault_files() {
            if entry
                .path()
                .extension()
                .map(|e| e.eq_ignore_ascii_case("md"))
                .unwrap_or(false)
            {
                if let Ok(rel) = self.to_rel(entry.path()) {
                    out.push(rel);
                }
            }
        }
        out.sort();
        out
    }

    /// Visit readable notes in path order without retaining the vault's full text.
    /// Invalid/unreadable Markdown is skipped just as in a manual index rebuild.
    pub fn visit_index_notes<E: From<CoreError>>(
        &self,
        mut visit: impl FnMut(&NoteDocument) -> Result<(), E>,
    ) -> Result<usize, E> {
        let paths = self.list_markdown_paths();
        let mut count = 0;
        read_in_order(
            &paths,
            |path| self.read_note(path).ok(),
            |doc| {
                if let Some(doc) = doc {
                    visit(&doc)?;
                    count += 1;
                }
                Ok::<_, E>(())
            },
        )?;
        Ok(count)
    }

    /// Build unified sidebar tree merging Obsidian folders & Notion Folder-Notes.
    pub fn build_tree(&self) -> CoreResult<Vec<VaultTreeNode>> {
        self.build_tree_dir(&self.root)
    }

    fn build_tree_dir(&self, dir: &Path) -> CoreResult<Vec<VaultTreeNode>> {
        let mut nodes = Vec::new();
        let mut entries: Vec<fs::DirEntry> = fs::read_dir(dir)?
            .filter_map(|e| e.ok())
            .filter(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                !name.starts_with('.') && name != DATABASE_MANIFEST && name != "assets"
            })
            .collect();

        entries.sort_by_cached_key(|entry| {
            let directory = entry.file_type().is_ok_and(|kind| kind.is_dir());
            (!directory, entry.file_name().to_string_lossy().to_lowercase())
        });

        let mut previews = Vec::with_capacity(entries.len());
        read_in_order(
            &entries,
            |entry| {
                if !entry.file_type().ok()?.is_file() {
                    return None;
                }
                let name = entry.file_name();
                let name = name.to_string_lossy();
                let stem = name.strip_suffix(".md")?;
                Some(self.peek_note_title_icon(&entry.path(), stem))
            },
            |preview| {
                previews.push(preview);
                Ok::<_, CoreError>(())
            },
        )?;
        for (entry, preview) in entries.into_iter().zip(previews) {
            let kind = entry.file_type()?;
            if kind.is_symlink() { continue; }
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().to_string();
            let rel = self.to_rel(&path)?;

            if kind.is_dir() {
                let db_manifest = path.join(DATABASE_MANIFEST);
                let index_md = path.join("index.md");
                let same_name_md = path.join(format!("{file_name}.md"));

                let folder_note_path = if index_md.symlink_metadata().is_ok_and(|m| m.is_file()) {
                    Some(index_md)
                } else if same_name_md.symlink_metadata().is_ok_and(|m| m.is_file()) {
                    Some(same_name_md)
                } else {
                    None
                };

                let mut children = self.build_tree_dir(&path)?;

                if db_manifest.symlink_metadata().is_ok_and(|m| m.is_file()) {
                    let (db_name, db_icon) = read_db_meta(&db_manifest, &file_name);
                    nodes.push(VaultTreeNode {
                        path: format!("{rel}/{DATABASE_MANIFEST}"),
                        folder_path: Some(rel),
                        name: db_name,
                        kind: "database".to_string(),
                        icon: db_icon.or_else(|| Some("🗄️".to_string())),
                        children,
                    });
                } else if let Some(fn_path) = folder_note_path {
                    let fn_rel = self.to_rel(&fn_path)?;
                    // Exclude the folder-note index file itself from its children list
                    children.retain(|c| c.path != fn_rel);
                    let (title, icon) = self.peek_note_title_icon(&fn_path, &file_name);
                    nodes.push(VaultTreeNode {
                        path: fn_rel,
                        folder_path: Some(rel),
                        name: title,
                        kind: "folder_note".to_string(),
                        icon,
                        children,
                    });
                } else {
                    nodes.push(VaultTreeNode {
                        path: rel.clone(),
                        folder_path: Some(rel),
                        name: file_name,
                        kind: "folder".to_string(),
                        icon: None,
                        children,
                    });
                }
            } else if let Some((title, icon)) = preview {
                nodes.push(VaultTreeNode {
                    path: rel,
                    folder_path: None,
                    name: title,
                    kind: "file".to_string(),
                    icon,
                    children: Vec::new(),
                });
            } else if file_name.ends_with(".base.json") {
                let stem = file_name.trim_end_matches(".base.json");
                let (db_name, db_icon) = read_db_meta(&path, stem);
                nodes.push(VaultTreeNode {
                    path: rel,
                    folder_path: None,
                    name: db_name,
                    kind: "base".to_string(),
                    icon: db_icon.or_else(|| Some("🔍".to_string())),
                    children: Vec::new(),
                });
            } else if file_name.ends_with(".canvas") {
                let stem = file_name.trim_end_matches(".canvas").to_string();
                nodes.push(VaultTreeNode {
                    path: rel,
                    folder_path: None,
                    name: stem,
                    kind: "canvas".to_string(),
                    icon: Some("🎨".to_string()),
                    children: Vec::new(),
                });
            }
        }

        Ok(nodes)
    }

    fn peek_note_title_icon(&self, abs: &Path, fallback: &str) -> (String, Option<String>) {
        if let Some(header) = read_yaml_header(abs) {
            let (props, _) = parse_frontmatter(&header);
            let title = props
                .get("title")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| fallback.to_string());
            let icon = props
                .get("icon")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            return (title, icon);
        }
        (fallback.to_string(), None)
    }

    /// Read and parse a Markdown note document.
    pub fn read_note(&self, rel_path: &str) -> CoreResult<NoteDocument> {
        let clean = normalize_rel_path(rel_path);
        if !clean.to_ascii_lowercase().ends_with(".md") {
            return Err(CoreError::InvalidPath(clean));
        }
        let abs = self.resolve_rel(&clean)?;
        if !abs.exists() {
            return Err(CoreError::NotFound(clean));
        }

        let raw = fs::read_to_string(&abs)?;
        let (mut props, body) = parse_frontmatter(&raw);
        let appearance = extract_appearance(&props);
        let fm_tags = extract_frontmatter_tags(&props);
        let parsed = parse_markdown_body(&body, &fm_tags);

        let derived_title = derive_note_title(&clean);
        let title = props
            .get("title")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or(derived_title);

        let id = props
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let gen = Uuid::new_v4().to_string();
                props.insert("id".to_string(), JsonValue::String(gen.clone()));
                gen
            });

        let updated_at = fs::metadata(&abs)
            .and_then(|m| m.modified())
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
            .unwrap_or_else(|_| Utc::now().to_rfc3339());

        Ok(NoteDocument {
            path: clean,
            id,
            title,
            properties: props,
            appearance,
            body,
            raw,
            headings: parsed.headings,
            links: parsed.links,
            tags: parsed.tags,
            tasks: parsed.tasks,
            block_ids: parsed.block_ids,
            word_count: parsed.word_count,
            updated_at,
        })
    }

    /// Write raw markdown content to a note path (creating parent directories if needed).
    pub fn write_note_raw(&self, rel_path: &str, raw_content: &str) -> CoreResult<NoteDocument> {
        let clean = ensure_md_ext(&normalize_rel_path(rel_path));
        let abs = self.resolve_rel(&clean)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent)?;
        }
        crate::persistence::replace(&abs,raw_content,None)?;
        self.read_note(&clean)
    }

    /// Update frontmatter properties and/or body of an existing note cleanly.
    pub fn save_note(
        &self,
        rel_path: &str,
        body: &str,
        properties: Option<BTreeMap<String, JsonValue>>,
    ) -> CoreResult<NoteDocument> {
        let clean = ensure_md_ext(&normalize_rel_path(rel_path));
        let abs = self.resolve_rel(&clean)?;

        let prior = if abs.exists() { Some(fs::read_to_string(&abs)?) } else { None };
        let mut props = if let Some(p) = properties {
            p
        } else if abs.exists() {
            let existing = fs::read_to_string(&abs)?;
            parse_frontmatter(&existing).0
        } else {
            BTreeMap::new()
        };

        if !props.contains_key("id") {
            props.insert("id".to_string(), JsonValue::String(Uuid::new_v4().to_string()));
        }
        props.insert(
            "updated_at".to_string(),
            JsonValue::String(Utc::now().to_rfc3339()),
        );

        let raw = serialize_frontmatter(&props, body)?;
        if let Some(before) = prior { 
            crate::persistence::replace(&abs,&raw,Some(&before))?;
            self.read_note(&clean)
        } else { self.write_note_raw(&clean, &raw) }
    }

    /// Patch a subset of frontmatter properties on an existing note without disturbing the body.
    pub fn patch_note_properties(
        &self,
        rel_path: &str,
        patch: BTreeMap<String, JsonValue>,
    ) -> CoreResult<NoteDocument> {
        let doc = self.read_note(rel_path)?;
        let mut props = doc.properties;
        for (k, v) in patch {
            if v.is_null() {
                props.remove(&k);
            } else {
                props.insert(k, v);
            }
        }
        self.save_checked(&doc.path,&doc.raw,&doc.body,Some(props),None)
    }

    /// Create a new note in an optional folder, automatically deduplicating filename if needed.
    pub fn create_note(
        &self,
        folder: Option<&str>,
        title: &str,
        initial_body: Option<&str>,
        extra_props: Option<BTreeMap<String, JsonValue>>,
    ) -> CoreResult<NoteDocument> {
        let safe_name = sanitize_filename(title);
        let dir_prefix = folder
            .map(normalize_rel_path)
            .filter(|s| !s.is_empty())
            .unwrap_or_default();

        let mut candidate = if dir_prefix.is_empty() {
            format!("{safe_name}.md")
        } else {
            format!("{dir_prefix}/{safe_name}.md")
        };

        let mut counter = 2usize;
        while self.resolve_rel(&candidate)?.exists() {
            candidate = if dir_prefix.is_empty() {
                format!("{safe_name} {counter}.md")
            } else {
                format!("{dir_prefix}/{safe_name} {counter}.md")
            };
            counter += 1;
        }

        let mut props = extra_props.unwrap_or_default();
        props
            .entry("id".to_string())
            .or_insert_with(|| JsonValue::String(Uuid::new_v4().to_string()));
        props
            .entry("title".to_string())
            .or_insert_with(|| JsonValue::String(title.to_string()));
        props
            .entry("created_at".to_string())
            .or_insert_with(|| JsonValue::String(Utc::now().to_rfc3339()));

        let body = initial_body
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("# {title}\n\n"));

        self.save_note(&candidate, &body, Some(props))
    }

    pub fn create_folder(&self, rel_path: &str) -> CoreResult<String> {
        let clean = normalize_rel_path(rel_path);
        let abs = self.resolve_rel(&clean)?;
        fs::create_dir_all(&abs)?;
        Ok(clean)
    }

    /// Soft-delete a file or folder into `.vellum/trash/` so it can be restored (Notion Trash).
    pub fn move_to_trash(&self, rel_path: &str) -> CoreResult<TrashEntry> {
        let clean = normalize_rel_path(rel_path);
        let abs = self.resolve_rel(&clean)?;
        if !abs.exists() {
            return Err(CoreError::NotFound(clean));
        }

        let id = Uuid::new_v4().to_string();
        let trash_dir = self.meta_dir().join("trash").join(&id);
        fs::create_dir_all(&trash_dir)?;

        let name = abs
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "item".to_string());
        let dest = trash_dir.join(&name);
        fs::rename(&abs, &dest)?;

        let entry = TrashEntry {
            id: id.clone(),
            original_path: clean,
            deleted_at: Utc::now().to_rfc3339(),
            name,
        };
        fs::write(
            trash_dir.join("_meta.json"),
            serde_json::to_string_pretty(&entry)?,
        )?;
        Ok(entry)
    }

    pub fn list_trash(&self) -> CoreResult<Vec<TrashEntry>> {
        let trash_root = self.meta_dir().join("trash");
        let mut entries = Vec::new();
        if trash_root.exists() {
            for dir in fs::read_dir(trash_root)?.filter_map(|e| e.ok()) {
                let meta_path = dir.path().join("_meta.json");
                if meta_path.exists() {
                    if let Ok(raw) = fs::read_to_string(&meta_path) {
                        if let Ok(entry) = serde_json::from_str::<TrashEntry>(&raw) {
                            entries.push(entry);
                        }
                    }
                }
            }
        }
        entries.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
        Ok(entries)
    }

    pub fn restore_from_trash(&self, trash_id: &str) -> CoreResult<String> {
        if !is_safe_single_segment(trash_id) {
            return Err(CoreError::InvalidPath(trash_id.to_string()));
        }
        let meta_root = self.meta_dir();
        let trash_root = meta_root.join("trash");
        if is_symlink_path(&meta_root) || is_symlink_path(&trash_root) {
            return Err(CoreError::InvalidPath(trash_id.to_string()));
        }
        let trash_dir = trash_root.join(trash_id);
        if is_symlink_path(&trash_dir) || !trash_dir.is_dir() {
            return Err(CoreError::NotFound(trash_id.to_string()));
        }
        let meta_path = trash_dir.join("_meta.json");
        if is_symlink_path(&meta_path) || !meta_path.is_file() {
            return Err(CoreError::NotFound(trash_id.to_string()));
        }
        let entry: TrashEntry = serde_json::from_str(&fs::read_to_string(&meta_path)?)?;
        if !is_safe_single_segment(&entry.name) {
            return Err(CoreError::InvalidPath(entry.name));
        }
        let src = trash_dir.join(&entry.name);
        if is_symlink_path(&src) || !src.exists() {
            return Err(CoreError::NotFound(entry.name));
        }
        let dest = self.checked_target(&entry.original_path, false)?;
        if dest.exists() || is_symlink_path(&dest) {
            return Err(CoreError::InvalidOperation(format!(
                "原路径已存在同名文件或文件夹：{}",
                entry.original_path
            )));
        }
        if let Some(p) = dest.parent() {
            fs::create_dir_all(p)?;
        }
        fs::rename(&src, &dest)?;
        let _ = fs::remove_dir_all(&trash_dir);
        Ok(entry.original_path)
    }

    /// Create or open today's Daily Note (`Daily/YYYY-MM-DD.md`).
    pub fn open_or_create_daily_note(&self, date: Option<&str>) -> CoreResult<NoteDocument> {
        let date_str = date
            .map(|s| s.to_string())
            .unwrap_or_else(|| Local::now().format("%Y-%m-%d").to_string());
        let rel = format!("Daily/{date_str}.md");
        if self.resolve_rel(&rel)?.exists() {
            return self.read_note(&rel);
        }

        let mut props = BTreeMap::new();
        props.insert("title".to_string(), JsonValue::String(date_str.clone()));
        props.insert("icon".to_string(), JsonValue::String("📅".to_string()));
        props.insert(
            "tags".to_string(),
            JsonValue::Array(vec![JsonValue::String("daily".to_string())]),
        );
        props.insert("date".to_string(), JsonValue::String(date_str.clone()));

        let body = format!(
            "# {date_str}\n\n## 今日重点\n- [ ] \n\n## 随手记录\n\n\n## 今日回顾\n> [!note] 复盘\n> 今天最有收获的事情是？\n"
        );
        self.save_note(&rel, &body, Some(props))
    }

    /// List note templates stored under `.vellum/templates/` or `Templates/`.
    pub fn list_templates(&self) -> CoreResult<Vec<(String, String)>> {
        let mut results = Vec::new();
        for dir in [self.meta_dir().join("templates"), self.root.join("Templates")] {
            if dir.exists() {
                for entry in fs::read_dir(&dir)?.filter_map(|e| e.ok()) {
                    let p = entry.path();
                    if p.extension().map(|e| e == "md").unwrap_or(false) {
                        if let Ok(content) = fs::read_to_string(&p) {
                            let name = p
                                .file_stem()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_default();
                            results.push((name, content));
                        }
                    }
                }
            }
        }
        results.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(results)
    }

    /// Save an uploaded/pasted image asset into `assets/` and return its relative path.
    pub fn save_asset_base64(&self, filename: &str, data_base64: &str) -> CoreResult<String> {
        let assets_dir = self.root.join("assets");
        fs::create_dir_all(&assets_dir)?;
        if fs::canonicalize(&assets_dir)? != assets_dir {
            return Err(CoreError::InvalidPath("assets".into()));
        }
        let safe = sanitize_filename(filename);
        let final_name = format!("{}_{safe}", Uuid::new_v4().simple());
        if data_base64.len() > 44_739_244 {
            return Err(CoreError::InvalidOperation("附件超过 32 MiB".into()));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data_base64.trim())
            .map_err(|e| CoreError::InvalidOperation(format!("Invalid base64: {e}")))?;
        let dest = assets_dir.join(&final_name);
        if bytes.len() > 32 * 1024 * 1024 {
            return Err(CoreError::InvalidOperation("附件超过 32 MiB".into()));
        }
        use std::io::Write;
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&dest)?;
        file.write_all(&bytes)?;
        Ok(format!("assets/{final_name}"))
    }

    /// Read a JSON Canvas 1.0 `.canvas` file.
    pub fn read_canvas(&self, rel_path: &str) -> CoreResult<CanvasDocument> {
        let abs = self.resolve_rel(rel_path)?;
        if !abs.exists() {
            return Err(CoreError::NotFound(rel_path.to_string()));
        }
        let raw = fs::read_to_string(&abs)?;
        Ok(serde_json::from_str(&raw)?)
    }

    /// Write a JSON Canvas 1.0 `.canvas` file.
    pub fn write_canvas(&self, rel_path: &str, canvas: &CanvasDocument) -> CoreResult<String> {
        self.write_canvas_checked(rel_path, canvas, false)
    }

    pub fn write_canvas_checked(&self, rel_path: &str, canvas: &CanvasDocument, create_only: bool) -> CoreResult<String> {
        let clean = if rel_path.ends_with(".canvas") {
            normalize_rel_path(rel_path)
        } else {
            format!("{}.canvas", normalize_rel_path(rel_path))
        };
        let abs = self.resolve_rel(&clean)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent)?;
        }
        let _guard = self.writer()?;
        let json = serde_json::to_string_pretty(canvas)?;
        if create_only {
            use std::io::Write;
            let mut tmp = tempfile::Builder::new().prefix(".vellum-").tempfile_in(abs.parent().unwrap())?;
            tmp.write_all(json.as_bytes())?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(&abs).map_err(|e| e.error)?;
        } else {
            crate::persistence::replace(&abs, &json, None)?;
        }
        Ok(clean)
    }

    /// Discover external JS/TS plugins in `.vellum/plugins/<plugin-id>/manifest.json`.
    pub fn list_external_plugins(&self) -> CoreResult<Vec<PluginManifest>> {
        let dir = self.meta_dir().join("plugins");
        let mut plugins = Vec::new();
        if !dir.exists() || is_symlink_path(&dir) {
            return Ok(plugins);
        }
        for entry in fs::read_dir(dir)?.filter_map(|e| e.ok()) {
            let p = entry.path();
            if is_symlink_path(&p) || !p.is_dir() {
                continue;
            }
            let Ok(canon_plugin_dir) = p.canonicalize() else {
                continue;
            };
            let manifest_path = p.join("manifest.json");
            if !is_symlink_path(&manifest_path) && manifest_path.is_file() {
                if let Ok(raw) = fs::read_to_string(&manifest_path) {
                    if let Ok(mut m) = serde_json::from_str::<PluginManifest>(&raw) {
                        let main_file = p.join(&m.main);
                        if !is_symlink_path(&main_file) && main_file.is_file() {
                            if let Ok(canon_main) = main_file.canonicalize() {
                                if canon_main.starts_with(&canon_plugin_dir) {
                                    m.code = fs::read_to_string(&canon_main).ok();
                                }
                            }
                        }
                        plugins.push(m);
                    }
                }
            }
        }
        plugins.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(plugins)
    }

    pub fn set_external_plugin_enabled(&self, plugin_id: &str, enabled: bool) -> CoreResult<()> {
        if !is_safe_single_segment(plugin_id) {
            return Err(CoreError::InvalidPath(plugin_id.to_string()));
        }
        let plugins_root = self.meta_dir().join("plugins");
        let plugin_dir = plugins_root.join(plugin_id);
        let manifest_path = plugin_dir.join("manifest.json");
        if is_symlink_path(&plugins_root)
            || is_symlink_path(&plugin_dir)
            || is_symlink_path(&manifest_path)
            || !manifest_path.is_file()
        {
            return Err(CoreError::NotFound(plugin_id.to_string()));
        }
        let mut manifest: PluginManifest =
            serde_json::from_str(&fs::read_to_string(&manifest_path)?)?;
        manifest.enabled = enabled;
        manifest.code = None;
        fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)?;
        Ok(())
    }

    pub fn list_css_snippets(&self) -> CoreResult<Vec<CssSnippet>> {
        let dir = self.meta_dir().join("snippets");
        let enabled_set = self.read_enabled_snippets();
        let mut out = Vec::new();
        if dir.exists() {
            for entry in fs::read_dir(&dir)?.filter_map(|e| e.ok()) {
                let p = entry.path();
                if p.extension().map(|e| e == "css").unwrap_or(false) {
                    let name = p
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let content = fs::read_to_string(&p).unwrap_or_default();
                    out.push(CssSnippet {
                        enabled: enabled_set.contains(&name),
                        path: self.to_rel(&p).unwrap_or_default(),
                        name,
                        content,
                    });
                }
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    pub fn save_css_snippet(&self, name: &str, content: &str, enabled: bool) -> CoreResult<CssSnippet> {
        let safe = sanitize_filename(name);
        let p = self.meta_dir().join("snippets").join(format!("{safe}.css"));
        fs::write(&p, content)?;
        let mut set = self.read_enabled_snippets();
        if enabled {
            if !set.contains(&safe) {
                set.push(safe.clone());
            }
        } else {
            set.retain(|x| x != &safe);
        }
        let _ = fs::write(
            self.meta_dir().join("snippets_enabled.json"),
            serde_json::to_string_pretty(&set)?,
        );
        Ok(CssSnippet {
            name: safe,
            path: self.to_rel(&p).unwrap_or_default(),
            enabled,
            content: content.to_string(),
        })
    }

    fn read_enabled_snippets(&self) -> Vec<String> {
        let p = self.meta_dir().join("snippets_enabled.json");
        fs::read_to_string(p)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .unwrap_or_default()
    }

    pub fn list_themes(&self) -> CoreResult<Vec<ThemeFile>> {
        let dir = self.meta_dir().join("themes");
        let mut out = Vec::new();
        if dir.exists() {
            for entry in fs::read_dir(&dir)?.filter_map(|e| e.ok()) {
                let p = entry.path();
                if p.extension().map(|e| e == "css").unwrap_or(false) {
                    let id = p
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let css = fs::read_to_string(&p).unwrap_or_default();
                    out.push(ThemeFile {
                        name: id.clone(),
                        id,
                        path: self.to_rel(&p).unwrap_or_default(),
                        css,
                    });
                }
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }
}

// Read only the YAML header for the tree. Most notes fit the header into one
// buffer. Keep reading to the real closing fence for long or CRLF frontmatter.
fn read_yaml_header(path: &Path) -> Option<String> {
    let mut file = BufReader::new(fs::File::open(path).ok()?);
    let start = file.fill_buf().ok()?;
    if !start.starts_with(b"---\n") && !start.starts_with(b"---\r\n") {
        return None;
    }
    let mut header = String::new();
    file.read_line(&mut header).ok()?;
    loop {
        let offset = header.len();
        if file.read_line(&mut header).ok()? == 0 {
            return None;
        }
        if matches!(header[offset..].trim_end_matches(['\r', '\n']), "---" | "...") {
            return Some(header);
        }
    }
}

// Each reader can queue only one result ahead. Drain the lanes in round-robin
// order so index row order and navigation stay deterministic. A failing visitor
// drops all receivers before joining the workers, unblocking pending sends.
fn read_in_order<T: Sync, R: Send, E: From<CoreError>>(
    items: &[T],
    read: impl Fn(&T) -> R + Sync,
    mut visit: impl FnMut(R) -> Result<(), E>,
) -> Result<(), E> {
    let workers = if items.len() < 64 {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(8))
    };
    if workers == 1 {
        return items.iter().map(read).try_for_each(visit);
    }
    std::thread::scope(|scope| {
        let read = &read;
        let mut lanes = Vec::with_capacity(workers);
        for start in 0..workers {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            std::thread::Builder::new()
                .spawn_scoped(scope, move || {
                    for item in items[start..].iter().step_by(workers) {
                        if tx.send(read(item)).is_err() {
                            break;
                        }
                    }
                })
                .map_err(CoreError::Io)?;
            lanes.push(rx);
        }
        for lane in lanes.iter().cycle().take(items.len()) {
            let result = lane.recv().map_err(|_| {
                CoreError::InvalidOperation("Vault reader stopped unexpectedly".into())
            })?;
            visit(result)?;
        }
        Ok(())
    })
}

fn read_db_meta(path: &Path, fallback: &str) -> (String, Option<String>) {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(v) = serde_json::from_str::<JsonValue>(&raw) {
            let name = v
                .get("name")
                .and_then(|n| n.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| fallback.to_string());
            let icon = v
                .get("icon")
                .and_then(|i| i.as_str())
                .map(|s| s.to_string());
            return (name, icon);
        }
    }
    (fallback.to_string(), None)
}

pub fn normalize_rel_path(rel: &str) -> String {
    rel.replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .trim_end_matches('/')
        .to_string()
}

pub fn path_to_forward_slash(p: &Path) -> String {
    p.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn ensure_md_ext(rel: &str) -> String {
    if rel.ends_with(".md") {
        rel.to_string()
    } else {
        format!("{rel}.md")
    }
}

pub fn derive_note_title(rel_path: &str) -> String {
    let norm = normalize_rel_path(rel_path);
    if let Some(dir) = norm.strip_suffix("/index.md") {
        return dir.rsplit('/').next().unwrap_or(dir).to_string();
    }
    let file = norm.rsplit('/').next().unwrap_or(&norm);
    file.trim_end_matches(".md").to_string()
}

fn is_safe_single_segment(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && !s.starts_with('.')
        && !s.ends_with(['.', ' '])
        && !s.contains(['/', '\\', ':', '\0'])
}

fn is_symlink_path(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink())
}

pub fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "Untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn reader_errors_cancel_pending_work_and_keep_each_document_intact() {
        let dir = TempDir::new().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        for i in 0..73 {
            fs::write(dir.path().join(format!("{i:03}.md")), format!("note {i}")).unwrap();
        }
        let mut seen = 0;
        let result = vault.visit_index_notes(|doc| {
            assert_eq!(doc.raw, format!("note {seen}"));
            seen += 1;
            if seen == 17 {
                return Err(CoreError::InvalidOperation("stop".into()));
            }
            Ok(())
        });
        assert!(matches!(result, Err(CoreError::InvalidOperation(_))));
        assert_eq!(seen, 17);
    }

    #[test]
    fn sidebar_preview_handles_long_crlf_headers_and_unclosed_fences() {
        let dir = TempDir::new().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let header = format!("---\r\nsummary: {}\r\ntitle: 长标题\r\nicon: ⭐\r\n...\r\n", "x".repeat(9000));
        let note = dir.path().join("a.md");
        fs::write(&note, format!("{header}{}", "body".repeat(20000))).unwrap();
        fs::write(dir.path().join("b.md"), "---\ntitle: 未完成\n").unwrap();
        fs::write(dir.path().join("c.md"), "正文\n---\ntitle: 非属性\n---\n").unwrap();
        assert_eq!(read_yaml_header(&note).as_deref(), Some(header.as_str()));
        let tree = vault.build_tree().unwrap();
        assert_eq!(tree[0].name, "长标题");
        assert_eq!(tree[0].icon.as_deref(), Some("⭐"));
        assert_eq!(tree[1].name, "b");
        assert_eq!(tree[2].name, "c");
    }

    #[test]
    fn creating_a_canvas_must_not_overwrite_existing_work() {
        let dir = TempDir::new().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let canvas = CanvasDocument { nodes: vec![], edges: vec![] };
        let path = v.write_canvas_checked("项目/草案", &canvas, true).unwrap();
        let abs = v.resolve_rel(&path).unwrap();
        fs::write(&abs, "existing content").unwrap();
        assert!(v.write_canvas_checked(&path, &canvas, true).is_err());
        assert_eq!(fs::read_to_string(&abs).unwrap(), "existing content");
        v.write_canvas(&path, &canvas).unwrap();
        assert!(v.read_canvas(&path).is_ok());
    }

    #[test]
    fn duplicate_asset_names_never_overwrite() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        let a = vault.save_asset_base64("截图 (1).png", "YWJj").unwrap();
        let b = vault.save_asset_base64("截图 (1).png", "ZGVm").unwrap();
        assert_ne!(a, b);
        assert_eq!(fs::read(vault.root().join(a)).unwrap(), b"abc");
        assert_eq!(fs::read(vault.root().join(b)).unwrap(), b"def");
    }

    #[test]
    fn test_note_crud_frontmatter_and_markdown_parsing() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();

        let body = "# Architecture\n\nLinked to [[Design Doc#API|API Spec]] and ![[Diagram]].\n\n- [ ] Ship v1 📅 2026-12-31 #roadmap/q4 ^task1\n";
        let note = vault
            .create_note(Some("Engineering"), "Core Spec", Some(body), None)
            .unwrap();

        assert_eq!(note.title, "Core Spec");
        assert_eq!(note.headings.len(), 1);
        assert_eq!(note.links.len(), 2);
        assert_eq!(note.links[0].target, "Design Doc");
        assert_eq!(note.links[0].heading.as_deref(), Some("API"));
        assert_eq!(note.links[0].alias.as_deref(), Some("API Spec"));
        assert!(note.links[1].is_embed);
        assert!(note.tags.contains(&"roadmap/q4".to_string()));
        assert_eq!(note.tasks.len(), 1);
        assert_eq!(note.tasks[0].due_date.as_deref(), Some("2026-12-31"));
        assert_eq!(note.block_ids.len(), 1);
        assert_eq!(note.block_ids[0].id, "task1");
    }

    #[test]
    fn test_folder_note_nesting_and_link_refactoring() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();

        vault
            .create_note(None, "Parent", Some("See [[Child]] for details."), None)
            .unwrap();
        vault
            .create_note(None, "Child", Some("Child content"), None)
            .unwrap();

        let res = vault.nest_page_under("Child.md", "Parent.md").unwrap();
        assert_eq!(res.new_path, "Parent/Child.md");
        assert!(vault.resolve_rel("Parent/index.md").unwrap().exists());

        let renamed = vault.rename_note("Parent/Child.md", "Subtask").unwrap();
        assert_eq!(renamed.new_path, "Parent/Subtask.md");
        assert!(renamed.updated_files.contains(&"Parent/index.md".to_string()));

        let parent_after = vault.read_note("Parent/index.md").unwrap();
        assert!(parent_after.body.contains("[[Subtask]]"));

        let tree = vault.build_tree().unwrap();
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].kind, "folder_note");
        assert_eq!(tree[0].children.len(), 1);
        assert_eq!(tree[0].children[0].name, "Subtask");
    }

    #[test]
    fn test_trash_and_restore() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        vault.create_note(None, "TempNote", Some("Hello"), None).unwrap();

        let entry = vault.move_to_trash("TempNote.md").unwrap();
        assert!(!vault.resolve_rel("TempNote.md").unwrap().exists());
        assert_eq!(vault.list_trash().unwrap().len(), 1);

        vault.restore_from_trash(&entry.id).unwrap();
        assert!(vault.resolve_rel("TempNote.md").unwrap().exists());

        // Reject traversal in trash_id and plugin_id
        for bad_id in ["../outside", "..\\outside", ".hidden", "a/b", "C:\\temp"] {
            assert!(vault.restore_from_trash(bad_id).is_err());
            assert!(vault.set_external_plugin_enabled(bad_id, true).is_err());
        }

        // Folder trash & restore collision preserves both conflicting folder and trashed folder
        vault
            .create_note(Some("ProjectDir"), "Plan", Some("original plan"), None)
            .unwrap();
        let dir_trash = vault.move_to_trash("ProjectDir").unwrap();
        assert!(!vault.resolve_rel("ProjectDir").unwrap().exists());

        vault
            .create_note(Some("ProjectDir"), "NewDoc", Some("conflicting doc"), None)
            .unwrap();
        let conflict_err = vault.restore_from_trash(&dir_trash.id).unwrap_err();
        assert!(conflict_err.to_string().contains("已存在同名"));
        assert_eq!(
            vault.read_note("ProjectDir/NewDoc.md").unwrap().body.trim(),
            "conflicting doc"
        );
        assert_eq!(vault.list_trash().unwrap().len(), 1);

        // Once conflicting folder is moved away, restoring brings back the full trashed folder intact
        fs::remove_dir_all(vault.resolve_rel("ProjectDir").unwrap()).unwrap();
        vault.restore_from_trash(&dir_trash.id).unwrap();
        assert_eq!(
            vault.read_note("ProjectDir/Plan.md").unwrap().body.trim(),
            "original plan"
        );
    }

    #[test]
    fn resolve_rel_and_read_note_block_hidden_dirs_non_md_and_ads() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();

        fs::create_dir_all(tmp.path().join(".git")).unwrap();
        fs::write(tmp.path().join(".git").join("config"), "[core]\n").unwrap();
        fs::write(tmp.path().join("secret.txt"), "non-markdown").unwrap();

        assert!(vault.resolve_rel(".git/config").is_err());
        assert!(vault.resolve_rel(".vellum/index.sqlite").is_err());
        assert!(vault.resolve_rel("note.md:hidden_ads").is_err());
        assert!(vault.resolve_rel("../outside.md").is_err());
        assert!(vault.read_note(".git/config").is_err());
        assert!(vault.read_note("secret.txt").is_err());
        assert!(vault.read_note("").is_err());

        // Normal notes with dots in filenames remain fully supported
        let doc = vault.save_note("Release/v0.1.19.md", "ok", None).unwrap();
        assert_eq!(vault.read_note(&doc.path).unwrap().body.trim(), "ok");
    }
}
