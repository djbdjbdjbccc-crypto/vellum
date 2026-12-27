use crate::db::VaultIndex;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::sync::Arc;
use tracing::{debug, warn};
use vellum_core::Vault;

/// Active Vault file watcher that incrementally updates the SQLite index when files change on disk.
pub struct VaultWatcher {
    _watcher: RecommendedWatcher,
}

impl VaultWatcher {
    pub fn start<F>(vault: Vault, index: VaultIndex, on_change: F) -> notify::Result<Self>
    where
        F: Fn(Vec<String>) + Send + Sync + 'static,
    {
        let cb = Arc::new(on_change);
        let root = vault.root().to_path_buf();

        let mut watcher =
            notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
                if let Ok(event) = res {
                    let is_relevant = matches!(
                        event.kind,
                        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                    );
                    if !is_relevant {
                        return;
                    }

                    let mut changed_rel = Vec::new();
                    for path in &event.paths {
                        if let Ok(rel) = vault.to_rel(path) {
                            if rel.starts_with(".vellum") || rel.starts_with(".git") {
                                continue;
                            }
                            if rel.ends_with(".md") {
                                if path.exists() {
                                    if let Err(e) = index.upsert_note(&vault, &rel) {
                                        warn!("Index upsert failed for {rel}: {e}");
                                    }
                                } else if let Err(e) = index.remove_note(&rel) {
                                    warn!("Index remove failed for {rel}: {e}");
                                }
                                changed_rel.push(rel);
                            } else if rel.ends_with(".canvas")
                                || rel.ends_with("_database.json")
                                || rel.ends_with(".base.json")
                            {
                                changed_rel.push(rel);
                            }
                        }
                    }

                    if !changed_rel.is_empty() {
                        debug!("Vault watcher detected changes: {:?}", changed_rel);
                        cb(changed_rel);
                    }
                }
            })?;

        watcher.watch(&root, RecursiveMode::Recursive)?;
        Ok(Self { _watcher: watcher })
    }
}
