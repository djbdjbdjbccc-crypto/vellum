use std::path::PathBuf;

/// Shared by the desktop, HTTP and MCP entry points. Never infer a vault from the working directory.
pub fn default_vault_path() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("VELLUM_VAULT").filter(|s| !s.to_string_lossy().trim().is_empty()) {
        return Ok(path.into());
    }
    let legacy = directories::UserDirs::new()
        .and_then(|dirs| dirs.document_dir().map(|p| p.join("VellumVault")));
    #[cfg(windows)]
    {
        let local = directories::BaseDirs::new()
            .map(|dirs| dirs.data_local_dir().join("Vellum").join("VellumVault"));
        windows_default(local, legacy)
    }
    #[cfg(not(windows))]
    {
        legacy.or_else(|| directories::BaseDirs::new().map(|d| d.home_dir().join("VellumVault")))
            .ok_or_else(|| "请使用 VELLUM_VAULT 指定笔记库。".into())
    }
}

#[cfg(any(windows, test))]
fn windows_default(local: Option<PathBuf>, legacy: Option<PathBuf>) -> Result<PathBuf, String> {
    // Keep the chosen local vault stable across restarts. Never open an existing
    // vault just to probe it: opening also creates metadata and rebuilds the index.
    for path in local.iter().chain(legacy.iter()) {
        match path.try_exists() {
            Ok(true) => return Ok(path.clone()),
            Ok(false) => {}
            Err(err) => return Err(format!("无法检查笔记库\n{}\n\n{err}", path.display())),
        }
    }
    // Documents may be redirected to OneDrive and protected by Windows.
    local.ok_or_else(|| "找不到本机应用数据目录，请使用 VELLUM_VAULT 指定笔记库。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_windows_vault_avoids_documents_and_stays_local() {
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("Local/Vellum/VellumVault");
        let docs = root.path().join("OneDrive/文档/VellumVault");
        let choose = || windows_default(Some(local.clone()), Some(docs.clone())).unwrap();
        assert_eq!(choose(), local);
        assert!(!docs.exists());
        std::fs::create_dir_all(&local).unwrap();
        std::fs::create_dir_all(&docs).unwrap();
        assert_eq!(choose(), local);
    }

    #[test]
    fn existing_documents_vault_is_not_replaced() {
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("Local/VellumVault");
        let docs = root.path().join("文档/VellumVault");
        std::fs::create_dir_all(&docs).unwrap();
        assert_eq!(windows_default(Some(local.clone()), Some(docs.clone())).unwrap(), docs);
        assert!(!local.exists());
        assert!(!docs.join(".vellum").exists());
        assert!(windows_default(None, None).is_err());
    }
}
