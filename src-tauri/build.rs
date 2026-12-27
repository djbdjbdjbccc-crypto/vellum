use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// Single unified Windows application manifest combining:
/// 1. Microsoft.Windows.Common-Controls 6.0.0.0 (required by Tauri / Win32 dialogs)
/// 2. longPathAware = true & activeCodePage = UTF-8 (matching Rust/MinGW default runtime guarantees)
/// 3. UAC asInvoker (no elevation prompt) & Windows 10/11 compatibility GUID
const UNIFIED_WINDOWS_MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0" xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <asmv3:application>
    <asmv3:windowsSettings>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </asmv3:windowsSettings>
  </asmv3:application>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false" />
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" />
    </application>
  </compatibility>
</assembly>
"#;

fn copy_dir_all(src: &Path, dst: &Path) {
    let _ = fs::create_dir_all(dst);
    if let Ok(entries) = fs::read_dir(src) {
        for entry in entries.flatten() {
            let ty = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            let target = dst.join(entry.file_name());
            if ty.is_dir() {
                copy_dir_all(&entry.path(), &target);
            } else {
                let _ = fs::copy(entry.path(), target);
            }
        }
    }
}

/// On MinGW (`x86_64-pc-windows-gnu`), GCC's `*endfile:` spec (`%{!shared:%:if-exists(default-manifest.o%s)}`)
/// automatically appends WinLibs' `default-manifest.o` (`LANGUAGE 9, 1`), which collides with `tauri-build`'s
/// embedded `RT_MANIFEST` in GNU `ld.exe` (`.rsrc merge failure: multiple non-default manifests`).
/// Since `UNIFIED_WINDOWS_MANIFEST` already includes `longPathAware` and `asInvoker` alongside `Common-Controls 6.0`,
/// placing an empty COFF `default-manifest.o` in a `-B` directory lets GCC resolve `default-manifest.o%s`
/// without injecting a duplicate `.rsrc` manifest section.
fn prepare_gnu_single_manifest_override(dir: &Path) {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("gnu")
    {
        return;
    }
    let stub_c = dir.join("_empty_manifest_stub.c");
    let stub_o = dir.join("default-manifest.o");
    if fs::write(&stub_c, b"").is_err() {
        return;
    }
    let mut compilers = Vec::new();
    if let Ok(cc) = env::var("CC") {
        if !cc.trim().is_empty() {
            compilers.push(cc);
        }
    }
    compilers.push("x86_64-w64-mingw32-gcc".to_string());
    compilers.push("gcc".to_string());

    for cc in compilers {
        let ok = Command::new(&cc)
            .arg("-c")
            .arg(&stub_c)
            .arg("-o")
            .arg(&stub_o)
            .status()
            .is_ok_and(|s| s.success());
        if ok && stub_o.is_file() {
            let _ = fs::remove_file(&stub_c);
            println!("cargo:rustc-link-arg=-B{}", dir.display());
            return;
        }
    }
    let _ = fs::remove_file(&stub_c);
}

/// When `OUT_DIR` is temporarily redirected away from a space-containing path (e.g. `D:\Workspace Projects\...`),
/// `tauri-build` searches `<temp_out>/../../build` instead of `<orig_out>/../../build` for `WebView2Loader.dll`.
/// Mirror `tauri-build`'s GNU WebView2Loader discovery against the real Cargo profile directory.
fn copy_gnu_webview2_loader_to_profile_dir(orig_out: &Path) {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("gnu")
    {
        return;
    }
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").ok().as_deref() {
        Some("x86_64") => "x64",
        Some("x86") => "x86",
        Some("aarch64") => "arm64",
        _ => return,
    };
    // orig_out is `<target>/<profile>/build/<pkg-hash>/out` -> 3 levels up is `<target>/<profile>`
    let Some(profile_dir) = orig_out.ancestors().nth(3) else {
        return;
    };
    let build_root = profile_dir.join("build");
    if !build_root.is_dir() {
        return;
    }
    let search_dir = if build_root.join("webview2-com-sys").is_dir() {
        build_root.join("webview2-com-sys")
    } else {
        build_root.clone()
    };
    if let Ok(entries) = fs::read_dir(&search_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if search_dir == build_root && !p.to_string_lossy().contains("webview2-com-sys") {
                continue;
            }
            let loader = p.join("out").join(arch).join("WebView2Loader.dll");
            if loader.is_file() {
                let _ = fs::copy(&loader, profile_dir.join("WebView2Loader.dll"));
                return;
            }
        }
    }
}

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
    println!("cargo:rerun-if-env-changed=VELLUM_BUILD_ROOT");
    println!("cargo:rerun-if-env-changed=TEMP");
    println!("cargo:rerun-if-env-changed=TMP");
    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=../tools/vellum_py_bridge.py");

    // Work around GNU MinGW windres failing when OUT_DIR or icon paths contain spaces or non-ASCII characters.
    let orig_out_dir = env::var("OUT_DIR").ok();
    let mut temp_out: Option<PathBuf> = None;

    if let Some(ref abs_out) = orig_out_dir {
        if abs_out.contains(' ') || !abs_out.is_ascii() {
            let profile = env::var("PROFILE").unwrap_or_else(|_| "debug".to_string());
            let folder_key = Path::new(abs_out)
                .parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "default".to_string());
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
    if let Some(ref out_dir) = active_out {
        prepare_gnu_single_manifest_override(out_dir);
    }

    let mut windows = tauri_build::WindowsAttributes::new().app_manifest(UNIFIED_WINDOWS_MANIFEST);
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let src_icon = manifest_dir.join("icons").join("icon.ico");
    if let Some(ref out_dir) = active_out {
        if src_icon.is_file() {
            let staged_icon = out_dir.join("vellum-app-icon.ico");
            if fs::copy(&src_icon, &staged_icon).is_ok() {
                windows = windows.window_icon_path(staged_icon);
            }
        }
    }
    let attrs = tauri_build::Attributes::new().windows_attributes(windows);
    tauri_build::try_build(attrs).expect("failed to run tauri-build");

    if let (Some(src), Some(dst)) = (temp_out, orig_out_dir) {
        let dst_path = Path::new(&dst);
        copy_dir_all(&src, dst_path);
        copy_gnu_webview2_loader_to_profile_dir(dst_path);
        println!("cargo:rustc-link-search=native={}", src.display());
        println!("cargo:rustc-link-search=native={dst}");
    }
}
