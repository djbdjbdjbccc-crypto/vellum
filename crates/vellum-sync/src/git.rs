use crate::history::{SyncError, SyncResult};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitStatusInfo {
    pub is_repo: bool,
    pub git_available: bool,
    pub branch: String,
    pub remote_url: Option<String>,
    pub changed_files: Vec<String>,
    pub ahead: usize,
    pub behind: usize,
    pub last_commit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitSyncOutput {
    pub ok: bool,
    pub message: String,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCommitEntry {
    pub hash: String,
    pub date: String,
    pub author: String,
    pub message: String,
}

/// Native Git CLI wrapper — zero C library link fragility on Windows GNU,
/// automatically inherits user's SSH keys, HTTPS credential manager, and proxy settings.
pub struct GitSync;

/// Validate user-supplied Git remote URLs to prevent option injection (`-...`)
/// or dangerous transport helpers (`ext::`, `file://`, control characters).
pub fn validate_remote_url(raw: &str) -> SyncResult<&str> {
    let url = raw.trim();
    if url.is_empty()
        || url.starts_with('-')
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(SyncError::Git(
            "Invalid Git remote URL: must not start with '-' or contain whitespace/control characters".into(),
        ));
    }
    let lower = url.to_ascii_lowercase();
    let allowed = lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("ssh://")
        || (url.starts_with("git@") && url.contains(':'));
    if !allowed {
        return Err(SyncError::Git(
            "Invalid Git remote URL: only https://, http://, ssh://, and git@ SCP remotes are supported".into(),
        ));
    }
    Ok(url)
}

impl GitSync {
    fn run_git(vault_root: &Path, args: &[&str]) -> SyncResult<(bool, String, String)> {
        let output = Command::new("git")
            .args(args)
            .current_dir(vault_root)
            .output()
            .map_err(|e| SyncError::Git(format!("Failed to launch git: {e}")))?;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Ok((output.status.success(), stdout, stderr))
    }

    pub fn status(vault_root: &Path) -> GitStatusInfo {
        let git_available = Command::new("git").arg("--version").output().is_ok();
        if !git_available {
            return GitStatusInfo {
                is_repo: false,
                git_available: false,
                branch: String::new(),
                remote_url: None,
                changed_files: vec![],
                ahead: 0,
                behind: 0,
                last_commit: None,
            };
        }

        let is_repo = vault_root.join(".git").exists();
        if !is_repo {
            return GitStatusInfo {
                is_repo: false,
                git_available: true,
                branch: String::new(),
                remote_url: None,
                changed_files: vec![],
                ahead: 0,
                behind: 0,
                last_commit: None,
            };
        }

        let branch = Self::run_git(vault_root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .ok()
            .filter(|(ok, _, _)| *ok)
            .map(|(_, out, _)| out)
            .unwrap_or_else(|| "main".to_string());

        let remote_url = Self::run_git(vault_root, &["remote", "get-url", "origin"])
            .ok()
            .filter(|(ok, out, _)| *ok && !out.is_empty())
            .map(|(_, out, _)| out);

        let changed_files = Self::run_git(vault_root, &["status", "--porcelain"])
            .ok()
            .map(|(_, out, _)| {
                out.lines()
                    .filter(|l| !l.trim().is_empty())
                    .map(|l| l.to_string())
                    .collect()
            })
            .unwrap_or_default();

        let last_commit = Self::run_git(vault_root, &["log", "-1", "--pretty=%h %s (%cr)"])
            .ok()
            .filter(|(ok, out, _)| *ok && !out.is_empty())
            .map(|(_, out, _)| out);

        let (ahead, behind) = Self::run_git(
            vault_root,
            &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
        )
        .ok()
        .filter(|(ok, _, _)| *ok)
        .and_then(|(_, out, _)| {
            let parts: Vec<&str> = out.split_whitespace().collect();
            if parts.len() == 2 {
                Some((
                    parts[1].parse().unwrap_or(0),
                    parts[0].parse().unwrap_or(0),
                ))
            } else {
                None
            }
        })
        .unwrap_or((0, 0));

        GitStatusInfo {
            is_repo: true,
            git_available: true,
            branch,
            remote_url,
            changed_files,
            ahead,
            behind,
            last_commit,
        }
    }

    pub fn init(vault_root: &Path, remote_url: Option<&str>) -> SyncResult<GitSyncOutput> {
        let (ok, stdout, stderr) = Self::run_git(vault_root, &["init"])?;
        if !ok {
            return Ok(GitSyncOutput {
                ok: false,
                message: "Git init failed".into(),
                stdout,
                stderr,
            });
        }

        // Write sensible .gitignore keeping SQLite cache out of Git
        let gitignore = vault_root.join(".gitignore");
        if !gitignore.exists() {
            let _ = std::fs::write(
                gitignore,
                ".vellum/index.sqlite*\n.vellum/history/\n.vellum/trash/\n.DS_Store\nThumbs.db\n",
            );
        }

        if let Some(raw_url) = remote_url.filter(|s| !s.trim().is_empty()) {
            let safe_url = validate_remote_url(raw_url)?;
            let _ = Self::run_git(vault_root, &["remote", "remove", "origin"]);
            let (r_ok, r_out, r_err) =
                Self::run_git(vault_root, &["remote", "add", "origin", "--", safe_url])?;
            if !r_ok {
                return Ok(GitSyncOutput {
                    ok: false,
                    message: "Failed to configure Git remote".into(),
                    stdout: r_out,
                    stderr: r_err,
                });
            }
        }

        Ok(GitSyncOutput {
            ok: true,
            message: "Git repository initialized".into(),
            stdout,
            stderr,
        })
    }

    pub fn commit_and_push(
        vault_root: &Path,
        message: &str,
        push: bool,
    ) -> SyncResult<GitSyncOutput> {
        let _ = Self::run_git(vault_root, &["add", "-A"])?;
        let commit_msg = if message.trim().is_empty() {
            "Vellum vault sync"
        } else {
            message.trim()
        };
        let (c_ok, c_out, c_err) = Self::run_git(vault_root, &["commit", "-m", commit_msg])?;

        if !push {
            return Ok(GitSyncOutput {
                ok: c_ok || c_out.contains("nothing to commit"),
                message: if c_ok {
                    "Committed successfully".into()
                } else {
                    "Nothing new to commit".into()
                },
                stdout: c_out,
                stderr: c_err,
            });
        }

        let (p_ok, p_out, p_err) = Self::run_git(vault_root, &["push"])?;
        Ok(GitSyncOutput {
            ok: p_ok,
            message: if p_ok {
                "Committed & pushed".into()
            } else {
                "Push failed (check remote or credentials)".into()
            },
            stdout: format!("{c_out}\n{p_out}").trim().to_string(),
            stderr: format!("{c_err}\n{p_err}").trim().to_string(),
        })
    }

    pub fn pull(vault_root: &Path) -> SyncResult<GitSyncOutput> {
        let (ok, stdout, stderr) = Self::run_git(vault_root, &["pull", "--rebase"])?;
        Ok(GitSyncOutput {
            ok,
            message: if ok {
                "Pulled latest changes".into()
            } else {
                "Git pull failed".into()
            },
            stdout,
            stderr,
        })
    }

    pub fn log(vault_root: &Path, limit: usize) -> Vec<GitCommitEntry> {
        let n = format!("-{}", limit.clamp(1, 50));
        Self::run_git(
            vault_root,
            &["log", &n, "--pretty=%h|%ad|%an|%s", "--date=short"],
        )
        .ok()
        .filter(|(ok, _, _)| *ok)
        .map(|(_, out, _)| {
            out.lines()
                .filter_map(|line| {
                    let parts: Vec<&str> = line.splitn(4, '|').collect();
                    if parts.len() == 4 {
                        Some(GitCommitEntry {
                            hash: parts[0].to_string(),
                            date: parts[1].to_string(),
                            author: parts[2].to_string(),
                            message: parts[3].to_string(),
                        })
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use crate::history::HistoryManager;
    use tempfile::TempDir;
    use vellum_core::Vault;

    #[test]
    fn test_snapshot_diff_and_restore() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        let doc = vault
            .create_note(None, "Notes", Some("# V1\nLine A\n"), None)
            .unwrap();
        let s1 = HistoryManager::record_snapshot(&vault, &doc.path, &doc.raw, Some("v1"))
            .unwrap()
            .unwrap();

        let doc2 = vault
            .save_note(&doc.path, "# V2\nLine A\nLine B\n", None)
            .unwrap();
        let _ = HistoryManager::record_snapshot(&vault, &doc.path, &doc2.raw, None).unwrap();

        let diff = HistoryManager::diff_with_current(&vault, &doc.path, &s1.id).unwrap();
        assert!(diff.added_lines >= 1);

        HistoryManager::restore_snapshot(&vault, &doc.path, &s1.id).unwrap();
        let restored = vault.read_note(&doc.path).unwrap();
        assert!(restored.body.contains("# V1"));
    }

    #[test]
    fn rejects_unsafe_git_remote_urls_and_flags() {
        use super::validate_remote_url;

        assert!(validate_remote_url("https://github.com/example/vellum-notes.git").is_ok());
        assert!(validate_remote_url("ssh://git@github.com/example/vellum-notes.git").is_ok());
        assert!(validate_remote_url("git@github.com:example/vellum-notes.git").is_ok());

        for bad in [
            "--upload-pack=calc.exe",
            "-t main",
            "ext::sh -c id",
            "file:///C:/Windows/System32",
            "https://github.com/a/b.git --mirror",
            "https://github.com/a/b\n--evil",
        ] {
            assert!(validate_remote_url(bad).is_err(), "expected rejection for {bad}");
        }
    }
}
