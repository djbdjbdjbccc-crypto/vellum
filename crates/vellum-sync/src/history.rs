use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use similar::{ChangeTag, TextDiff};
use std::fs;
use std::path::PathBuf;
use thiserror::Error;
use vellum_core::{normalize_rel_path, Vault};

#[derive(Debug, Error)]
pub enum SyncError {
    #[error("Core error: {0}")]
    Core(#[from] vellum_core::CoreError),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Git error: {0}")]
    Git(String),

    #[error("Snapshot not found: {0}")]
    SnapshotNotFound(String),
}

pub type SyncResult<T> = Result<T, SyncError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotMeta {
    pub id: String,
    pub note_path: String,
    pub created_at: String,
    pub hash: String,
    pub byte_len: usize,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffLine {
    /// "equal" | "insert" | "delete"
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotDiff {
    pub snapshot_id: String,
    pub created_at: String,
    pub added_lines: usize,
    pub removed_lines: usize,
    pub lines: Vec<DiffLine>,
}

/// Manages deduplicated local page snapshots in `.vellum/history/`.
pub struct HistoryManager;

impl HistoryManager {
    fn note_history_dir(vault: &Vault, rel_path: &str) -> PathBuf {
        let key = sha256_hex(normalize_rel_path(rel_path).as_bytes());
        vault.meta_dir().join("history").join(&key[..16])
    }

    /// Save a deduplicated snapshot for `rel_path` if content changed since last snapshot.
    pub fn record_snapshot(
        vault: &Vault,
        rel_path: &str,
        content: &str,
        label: Option<&str>,
    ) -> SyncResult<Option<SnapshotMeta>> {
        let dir = Self::note_history_dir(vault, rel_path);
        fs::create_dir_all(&dir)?;

        let hash = sha256_hex(content.as_bytes());
        let existing = Self::list_snapshots(vault, rel_path)?;
        if let Some(latest) = existing.first() {
            if latest.hash == hash && label.is_none() {
                return Ok(None);
            }
        }

        let now = Utc::now();
        let id = format!("{}_{}", now.format("%Y%m%d_%H%M%S_%3f"), &hash[..6]);
        let meta = SnapshotMeta {
            id: id.clone(),
            note_path: normalize_rel_path(rel_path),
            created_at: now.to_rfc3339(),
            hash,
            byte_len: content.len(),
            label: label.map(|s| s.to_string()),
        };

        fs::write(dir.join(format!("{id}.md")), content)?;
        fs::write(
            dir.join(format!("{id}.meta.json")),
            serde_json::to_string_pretty(&meta)?,
        )?;

        // Keep most recent 50 snapshots per note
        let mut all = Self::list_snapshots(vault, rel_path)?;
        if all.len() > 50 {
            for old in all.drain(50..) {
                let _ = fs::remove_file(dir.join(format!("{}.md", old.id)));
                let _ = fs::remove_file(dir.join(format!("{}.meta.json", old.id)));
            }
        }

        Ok(Some(meta))
    }

    pub fn list_snapshots(vault: &Vault, rel_path: &str) -> SyncResult<Vec<SnapshotMeta>> {
        let dir = Self::note_history_dir(vault, rel_path);
        let mut out = Vec::new();
        if !dir.exists() {
            return Ok(out);
        }
        for entry in fs::read_dir(&dir)?.filter_map(|e| e.ok()) {
            let p = entry.path();
            if p.file_name()
                .map(|n| n.to_string_lossy().ends_with(".meta.json"))
                .unwrap_or(false)
            {
                if let Ok(raw) = fs::read_to_string(&p) {
                    if let Ok(meta) = serde_json::from_str::<SnapshotMeta>(&raw) {
                        out.push(meta);
                    }
                }
            }
        }
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(out)
    }

    pub fn read_snapshot_content(
        vault: &Vault,
        rel_path: &str,
        snapshot_id: &str,
    ) -> SyncResult<String> {
        validate_snapshot_id(snapshot_id)?;
        let p = Self::note_history_dir(vault, rel_path).join(format!("{snapshot_id}.md"));
        if fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_symlink()) || !p.is_file() {
            return Err(SyncError::SnapshotNotFound(snapshot_id.to_string()));
        }
        Ok(fs::read_to_string(&p)?)
    }

    /// Compute line-by-line diff comparing a historical snapshot -> current note on disk.
    pub fn diff_with_current(
        vault: &Vault,
        rel_path: &str,
        snapshot_id: &str,
    ) -> SyncResult<SnapshotDiff> {
        validate_snapshot_id(snapshot_id)?;
        let snap_content = Self::read_snapshot_content(vault, rel_path, snapshot_id)?;
        let current = vault.read_note(rel_path)?.raw;
        let meta_path =
            Self::note_history_dir(vault, rel_path).join(format!("{snapshot_id}.meta.json"));
        let created_at = if fs::symlink_metadata(&meta_path).is_ok_and(|m| m.file_type().is_symlink()) {
            None
        } else {
            fs::read_to_string(&meta_path)
                .ok()
                .and_then(|s| serde_json::from_str::<SnapshotMeta>(&s).ok())
                .map(|m| m.created_at)
        }
            .unwrap_or_default();

        let diff = TextDiff::from_lines(&snap_content, &current);
        let mut lines = Vec::new();
        let mut added = 0usize;
        let mut removed = 0usize;

        for change in diff.iter_all_changes() {
            let kind = match change.tag() {
                ChangeTag::Equal => "equal",
                ChangeTag::Insert => {
                    added += 1;
                    "insert"
                }
                ChangeTag::Delete => {
                    removed += 1;
                    "delete"
                }
            };
            lines.push(DiffLine {
                kind: kind.to_string(),
                text: change.value().trim_end_matches('\n').to_string(),
            });
        }

        Ok(SnapshotDiff {
            snapshot_id: snapshot_id.to_string(),
            created_at,
            added_lines: added,
            removed_lines: removed,
            lines,
        })
    }

    /// Safely restore a snapshot (recording current content as a safety snapshot first).
    pub fn restore_snapshot(vault: &Vault, rel_path: &str, snapshot_id: &str) -> SyncResult<String> {
        let _guard=vault.writer()?;
        let target = Self::read_snapshot_content(vault, rel_path, snapshot_id)?;
        let curr = vault.read_note(rel_path)?;
        Self::record_snapshot(vault, rel_path, &curr.raw, Some("Before restore"))?;
        vellum_core::persistence::replace(&vault.resolve_rel(rel_path)?, &target, Some(&curr.raw))?;
        Ok(target)
    }
}

fn validate_snapshot_id(snapshot_id: &str) -> SyncResult<()> {
    let valid = !snapshot_id.is_empty()
        && snapshot_id.len() <= 128
        && snapshot_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !valid {
        return Err(SyncError::SnapshotNotFound(snapshot_id.to_string()));
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restore_oldest_after_rename_at_capacity() {
        let tmp=tempfile::tempdir().unwrap();
        let v=Vault::open(tmp.path()).unwrap();
        let note=v.create_note(None,"before",Some("current"),None).unwrap();
        for i in 0..50{
            HistoryManager::record_snapshot(&v,&note.path,&format!("version {i}"),None).unwrap();
        }
        let dest=v.rename_note(&note.path,"after").unwrap().new_path;
        let snapshots=HistoryManager::list_snapshots(&v,&dest).unwrap();
        assert_eq!(snapshots.len(),50);
        let oldest=&snapshots.last().unwrap().id;
        let expected=HistoryManager::read_snapshot_content(&v,&dest,oldest).unwrap();
        HistoryManager::restore_snapshot(&v,&dest,oldest).unwrap();
        assert_eq!(v.read_note(&dest).unwrap().raw,expected);
        assert!(HistoryManager::list_snapshots(&v,&dest).unwrap().iter().any(|m|m.label.as_deref()==Some("Before restore")));
        for bad in ["../outside", "..\\outside", "a/b", ".hidden", ""] {
            assert!(HistoryManager::read_snapshot_content(&v, &dest, bad).is_err());
            assert!(HistoryManager::restore_snapshot(&v, &dest, bad).is_err());
        }
    }
}
