use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

#[cfg(windows)]
fn winres_staging_base(abs_out: &Path) -> PathBuf {
    if let Ok(explicit) = env::var("VELLUM_BUILD_ROOT") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() && trimmed.is_ascii() && !trimmed.contains(' ') {
            let candidate = PathBuf::from(trimmed).join("winres");
            if fs::create_dir_all(&candidate).is_ok() {
                return candidate;
            }
        }
    }
    let mut drive_root = PathBuf::new();
    for comp in abs_out.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir => drive_root.push(comp.as_os_str()),
            _ => break,
        }
    }
    if !drive_root.as_os_str().is_empty() {
        let candidate = drive_root.join("vellum-build").join("winres");
        let cand_str = candidate.to_string_lossy();
        if cand_str.is_ascii() && !cand_str.contains(' ') && fs::create_dir_all(&candidate).is_ok() {
            return candidate;
        }
    }
    env::temp_dir().join("vellum-winres")
}

fn main() {
    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed=../../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-env-changed=VELLUM_BUILD_ROOT");
    println!("cargo:rerun-if-env-changed=TEMP");
    println!("cargo:rerun-if-env-changed=TMP");

    #[cfg(windows)]
    {
        if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
            return;
        }
        let orig_out_dir = env::var("OUT_DIR").ok();
        let mut temp_out: Option<PathBuf> = None;
        if let Some(ref abs_out) = orig_out_dir {
            if abs_out.contains(' ') || !abs_out.is_ascii() {
                let profile = env::var("PROFILE").unwrap_or_else(|_| "debug".to_string());
                let folder_key = Path::new(abs_out)
                    .parent()
                    .and_then(|p| p.file_name())
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "vellum-mcp".to_string());
                let candidate = winres_staging_base(Path::new(abs_out))
                    .join(&profile)
                    .join("build")
                    .join(folder_key)
                    .join("out");
                let cand_str = candidate.to_string_lossy();
                if cand_str.is_ascii() && !cand_str.contains(' ') {
                    let _ = fs::create_dir_all(&candidate);
                    env::set_var("OUT_DIR", &candidate);
                    temp_out = Some(candidate);
                }
            }
        }

        let active_out = temp_out
            .clone()
            .or_else(|| orig_out_dir.as_ref().map(PathBuf::from));
        let manifest_dir = env::var("CARGO_MANIFEST_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        let src_icon = manifest_dir.join("../../src-tauri/icons/icon.ico");
        let mut res = tauri_winres::WindowsResource::new();
        res.set("ProductName", "Vellum");
        res.set("CompanyName", "vellum");
        res.set("FileDescription", "Vellum MCP Server");
        if src_icon.is_file() {
            let icon_for_rc = if let Some(ref out_dir) = active_out {
                let staged = out_dir.join("vellum-mcp-icon.ico");
                if fs::copy(&src_icon, &staged).is_ok() {
                    staged
                } else {
                    src_icon
                }
            } else {
                src_icon
            };
            res.set_icon(&icon_for_rc.to_string_lossy());
        }
        res.compile().expect("failed to compile Windows resources for vellum-mcp");

        if let (Some(src), Some(dst)) = (temp_out, orig_out_dir) {
            let _ = fs::create_dir_all(&dst);
            if let Ok(entries) = fs::read_dir(&src) {
                for entry in entries.flatten() {
                    if entry.file_type().is_ok_and(|t| t.is_file()) {
                        let _ = fs::copy(entry.path(), Path::new(&dst).join(entry.file_name()));
                    }
                }
            }
            println!("cargo:rustc-link-search=native={}", src.display());
            println!("cargo:rustc-link-search=native={dst}");
        }
    }
}
