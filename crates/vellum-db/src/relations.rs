use crate::{ColumnDef, DatabaseConfig, DatabaseEngine, DbResult};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use vellum_core::{normalize_rel_path, CoreError, Vault, DATABASE_MANIFEST};
use vellum_index::VaultIndex;

pub(crate) fn is_manifest(path: &str) -> bool {
    path.rsplit('/').next() == Some(DATABASE_MANIFEST) || path.ends_with(".base.json")
}

#[derive(Default)]
pub(crate) struct Scope {
    folder: String,
    tags: Vec<String>,
    pub columns: Vec<ColumnDef>,
}

impl Scope {
    pub fn from_config(path: &str, config: &DatabaseConfig) -> Self {
        let default_folder = if config.mode == "folder" {
            path.rsplit_once('/').map_or("", |(dir, _)| dir)
        } else { "" };
        Self {
            folder: normalize_rel_path(config.source.folder.as_deref().unwrap_or(default_folder)),
            tags: config.source.tags.iter().map(|t| t.trim_start_matches('#').to_lowercase()).collect(),
            columns: vec![],
        }
    }

    pub fn load(vault: &Vault, target: &str) -> DbResult<Self> {
        let path = normalize_rel_path(target);
        if !is_manifest(&path) {
            return Ok(Self { folder: path, ..Self::default() });
        }
        let cfg = DatabaseEngine::load_config(vault, &path)?;
        let mut scope = Self::from_config(&path, &cfg);
        scope.columns = cfg.columns;
        Ok(scope)
    }

    pub fn includes(&self, path: &str, tags: &[String]) -> bool {
        (self.folder.is_empty() || path.strip_prefix(&self.folder).is_some_and(|p| p.starts_with('/')))
            && (self.tags.is_empty() || tags.iter().any(|t| self.tags.contains(&t.to_lowercase())))
    }
}

impl DatabaseEngine {
    // View filters only affect presentation. A relation can point to any row in the source.
    pub fn relation_options(vault: &Vault, index: &VaultIndex, target: &str, records: bool) -> DbResult<Value> {
        let scope = Scope::load(vault, target)?;
        let mut notes = Vec::new();
        if records {
            for (path, title) in index.note_labels(|path, tags| scope.includes(path, tags))? {
                notes.push(json!({"path": path, "title": title}));
            }
        }
        Ok(json!({"columns": scope.columns, "notes": notes}))
    }
}

pub(crate) fn reserved(key: &str) -> bool {
    matches!(key, "" | "id" | "title" | "updated_at" | "created_at" | "tags" | "cover" | "icon" | "aliases" | "appearance")
}

// Add both sides in one checked commit. Never adopt an unrelated existing column.
pub(crate) fn add_reverse(
    vault: &Vault, source: &str, config: &DatabaseConfig, prior: &DatabaseConfig,
    changes: &mut Vec<(std::path::PathBuf, String, String)>,
) -> DbResult<()> {
    let invalid = |s: &str| CoreError::InvalidOperation(s.into());
    let mut ids = BTreeSet::new();
    for col in &config.columns {
        if !ids.insert(&col.id) { return Err(invalid("字段 ID 重复").into()); }
        if prior.columns.iter().any(|old| old.id == col.id) { continue; }
        if reserved(&col.id) { return Err(invalid("字段名称为系统保留名称").into()); }
        if col.col_type != "relation" { continue; }
        let Some(path) = col.relation_target.as_deref().filter(|p| is_manifest(p)) else { continue };
        let path = normalize_rel_path(path);
        let abs = vault.resolve_rel(&path)?;
        let raw = std::fs::read_to_string(&abs)?;
        let target: DatabaseConfig = serde_json::from_str(&raw)?;
        let Some(key) = col.relation_reverse_column.as_deref().filter(|s| !s.is_empty()) else { continue };
        if path.eq_ignore_ascii_case(source) || target.id == config.id {
            return Err(invalid("同库关联请使用单向关联").into());
        }
        if reserved(key) || target.columns.iter().any(|c| c.id == key || c.name == key) {
            return Err(invalid("反向字段已存在或名称被保留，请换一个名称").into());
        }
        if changes.iter().any(|(p, _, _)| p == &abs) {
            return Err(invalid("请逐个添加指向同一库的双向关联").into());
        }
        let mut reverse = col.clone();
        reverse.id = key.to_owned();
        reverse.name = key.to_owned();
        reverse.relation_target = Some(source.into());
        reverse.relation_reverse_column = Some(col.id.clone());
        // Keep unrecognized fields added by other tools in the target manifest.
        let mut manifest: Value = serde_json::from_str(&raw)?;
        if manifest.get("columns").is_none() { manifest["columns"] = json!([]); }
        manifest["columns"].as_array_mut().ok_or_else(|| invalid("目标字段列表无效"))?.push(json!(reverse));
        changes.push((abs, raw, serde_json::to_string_pretty(&manifest)?));
    }
    Ok(())
}
