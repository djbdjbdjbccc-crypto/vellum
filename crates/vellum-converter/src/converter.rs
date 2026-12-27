use crate::docx::{docx_bytes_to_markdown, markdown_to_docx_bytes, xml_escape};
use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use thiserror::Error;
use uuid::Uuid;
use vellum_core::{sanitize_filename, Vault};
use vellum_db::{ColumnDef, DatabaseConfig, DatabaseEngine, QuerySource, ViewConfig};

#[derive(Debug, Error)]
pub enum ConvertError {
    #[error("Core error: {0}")]
    Core(#[from] vellum_core::CoreError),

    #[error("Database error: {0}")]
    Db(#[from] vellum_db::DbError),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Conversion failed: {0}")]
    Failed(String),

    #[error("Unsupported format: {0}")]
    Unsupported(String),
}

pub type ConvertResult<T> = Result<T, ConvertError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportRequest {
    pub note_path: String,
    /// "md" | "txt" | "docx" | "html" | "pdf" | "json"
    pub format: String,
    /// Optional target directory/file path on disk; defaults to `<vault>/exports/`
    pub output_path: Option<String>,
    /// Resolve `[[wikilinks]]` to plain display text when exporting
    #[serde(default = "default_true")]
    pub resolve_wikilinks: bool,
    /// Include dark styling in HTML/PDF export
    #[serde(default)]
    pub dark_theme: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportResponse {
    pub format: String,
    pub output_path: String,
    pub filename: String,
    pub bytes_written: usize,
    /// Base64 payload (handy for instant browser download in web preview mode)
    pub content_base64: String,
    pub mime_type: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportRequest {
    /// Either a local disk path (`source_path`) OR uploaded filename + base64 bytes (`filename` + `data_base64`)
    pub source_path: Option<String>,
    pub filename: Option<String>,
    pub data_base64: Option<String>,
    /// Target folder inside Vault (e.g. "Imports")
    pub target_folder: Option<String>,
    /// If importing `.csv` or `.json`, import as a Notion multi-view Database folder
    #[serde(default = "default_true")]
    pub csv_as_database: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportResponse {
    pub source_name: String,
    pub detected_format: String,
    pub created_paths: Vec<String>,
    pub extracted_assets: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchConvertItemResult {
    pub source: String,
    pub ok: bool,
    pub output_path: Option<String>,
    pub error: Option<String>,
}

/// Offline pure-Rust one-click bidirectional converter for `.md`, `.txt`, `.docx`, `.html`, `.csv`, `.json`, `.pdf`.
pub struct DocumentConverter;

fn is_blocked_import_source(path: &Path) -> bool {
    const BLOCKED_SEGMENTS: &[&str] = &[
        ".vellum",
        ".git",
        ".ssh",
        ".gnupg",
        ".aws",
        ".azure",
        ".kube",
        ".cursor",
        ".claude",
        ".codex",
        ".docker",
        ".npmrc",
        ".pypirc",
        ".netrc",
        "ai_config.json",
        ".vellum_ai_config.json",
    ];
    path.components().any(|c| {
        let s = c.as_os_str().to_string_lossy().to_ascii_lowercase();
        BLOCKED_SEGMENTS.iter().any(|b| s == *b)
    })
}

impl DocumentConverter {
    /// One-click export of any Vault note to `.md`, `.txt`, `.docx`, `.html`, `.pdf`, or `.json`.
    pub fn export_note(vault: &Vault, req: &ExportRequest) -> ConvertResult<ExportResponse> {
        let doc = vault.read_note(&req.note_path)?;
        let fmt = req.format.trim().trim_start_matches('.').to_lowercase();
        let safe_title = sanitize_filename(&doc.title);

        let processed_body = if req.resolve_wikilinks {
            resolve_wikilinks_plain(&doc.body)
        } else {
            doc.body.clone()
        };

        let (bytes, ext, mime, extra_msg) = match fmt.as_str() {
            "md" | "markdown" => {
                let text = format!("# {}\n\n{}", doc.title, processed_body);
                (text.into_bytes(), "md", "text/markdown; charset=utf-8", "已导出标准 Markdown")
            }
            "txt" | "text" => {
                let plain = markdown_to_plain_text(&doc.title, &processed_body);
                (plain.into_bytes(), "txt", "text/plain; charset=utf-8", "已转换为纯文本 .txt")
            }
            "docx" => {
                let docx_bytes = markdown_to_docx_bytes(&doc.title, &processed_body)
                    .map_err(ConvertError::Failed)?;
                (
                    docx_bytes,
                    "docx",
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    "已生成标准 Word (.docx) 文档",
                )
            }
            "html" | "htm" => {
                let html = markdown_to_standalone_html(&doc.title, &processed_body, req.dark_theme);
                (html.into_bytes(), "html", "text/html; charset=utf-8", "已导出独立排版 HTML")
            }
            "json" => {
                let json = serde_json::to_string_pretty(&doc)
                    .map_err(|e| ConvertError::Failed(e.to_string()))?;
                (json.into_bytes(), "json", "application/json", "已导出结构化 JSON")
            }
            "pdf" => {
                let html = markdown_to_standalone_html(&doc.title, &processed_body, req.dark_theme);
                let out_path = resolve_export_path(vault, req.output_path.as_deref(), &safe_title, "pdf")?;
                match render_html_to_pdf_with_edge(&html, &out_path) {
                    Ok(pdf_bytes) => {
                        return Ok(ExportResponse {
                            format: "pdf".into(),
                            output_path: out_path.display().to_string(),
                            filename: format!("{safe_title}.pdf"),
                            bytes_written: pdf_bytes.len(),
                            content_base64: base64::engine::general_purpose::STANDARD.encode(&pdf_bytes),
                            mime_type: "application/pdf".into(),
                            message: "已通过本机渲染引擎生成 .pdf 文档".into(),
                        });
                    }
                    Err(_) => {
                        // Clean print-ready HTML fallback with auto-print hint
                        let print_path = out_path.with_extension("print.html");
                        validate_export_destination(
                            &vault.root().canonicalize()?,
                            &print_path,
                            "print.html",
                        )?;
                        fs::write(&print_path, html.as_bytes())?;
                        return Ok(ExportResponse {
                            format: "html".into(),
                            output_path: print_path.display().to_string(),
                            filename: format!("{safe_title}.print.html"),
                            bytes_written: html.len(),
                            content_base64: base64::engine::general_purpose::STANDARD.encode(html.as_bytes()),
                            mime_type: "text/html; charset=utf-8".into(),
                            message: "已生成出版级打印 HTML（浏览器 Ctrl+P 即可另存 PDF）".into(),
                        });
                    }
                }
            }
            other => return Err(ConvertError::Unsupported(other.to_string())),
        };

        let out_path = resolve_export_path(vault, req.output_path.as_deref(), &safe_title, ext)?;
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&out_path, &bytes)?;

        Ok(ExportResponse {
            format: ext.to_string(),
            output_path: out_path.display().to_string(),
            filename: format!("{safe_title}.{ext}"),
            bytes_written: bytes.len(),
            content_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
            mime_type: mime.to_string(),
            message: extra_msg.to_string(),
        })
    }

    /// One-click import & convert external `.md`, `.txt`, `.docx`, `.html`, `.csv`, `.json`, `.pdf` into the Vault.
    pub fn import_file(vault: &Vault, req: &ImportRequest) -> ConvertResult<ImportResponse> {
        const ALLOWED_EXTS: &[&str] = &[
            "md", "markdown", "txt", "text", "log", "docx", "html", "htm", "csv", "json", "pdf",
        ];

        let folder = req
            .target_folder
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(f) = folder {
            vault
                .checked_target(f, false)
                .map_err(|_| ConvertError::Failed("导入目标目录非法或越出知识库边界".into()))?;
        }

        let (filename, bytes) = if let Some(ref p) = req.source_path {
            let raw_path = Path::new(p);
            if fs::symlink_metadata(raw_path)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
            {
                return Err(ConvertError::Failed("导入源路径不允许使用符号链接".into()));
            }
            if is_blocked_import_source(raw_path) {
                return Err(ConvertError::Failed(
                    "出于安全隔离保护，禁止导入应用密钥或系统受保护配置文件".into(),
                ));
            }
            let raw_ext = raw_path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !ALLOWED_EXTS.contains(&raw_ext.as_str()) {
                return Err(ConvertError::Unsupported(if raw_ext.is_empty() {
                    "(无扩展名)".into()
                } else {
                    raw_ext
                }));
            }
            let canonical = fs::canonicalize(raw_path)
                .map_err(|_| ConvertError::Failed("导入源路径不存在或不可读".into()))?;
            if is_blocked_import_source(&canonical) || !canonical.is_file() {
                return Err(ConvertError::Failed(
                    "导入源路径不是允许导入的普通文档文件".into(),
                ));
            }
            let canon_ext = canonical
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !ALLOWED_EXTS.contains(&canon_ext.as_str()) {
                return Err(ConvertError::Unsupported(if canon_ext.is_empty() {
                    "(无扩展名)".into()
                } else {
                    canon_ext
                }));
            }
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .ok_or_else(|| ConvertError::Failed("无效的导入文件路径".into()))?;
            let data = fs::read(&canonical)?;
            (name, data)
        } else if let (Some(ref name), Some(ref b64)) = (&req.filename, &req.data_base64) {
            let data = base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| ConvertError::Failed(format!("Invalid base64 upload: {e}")))?;
            (name.clone(), data)
        } else {
            return Err(ConvertError::Failed(
                "Either source_path or (filename + data_base64) is required".into(),
            ));
        };

        let ext = Path::new(&filename)
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_else(|| "txt".to_string());
        let stem = Path::new(&filename)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Imported".to_string());

        let mut created_paths = Vec::new();
        let mut extracted_assets = Vec::new();

        match ext.as_str() {
            "md" | "markdown" => {
                let raw = String::from_utf8_lossy(&bytes).to_string();
                let (props, body) = vellum_core::parse_frontmatter(&raw);
                let doc = vault.create_note(folder, &stem, Some(&body), Some(props))?;
                created_paths.push(doc.path);
            }
            "txt" | "text" | "log" => {
                let raw = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
                let md = plain_text_to_markdown(&stem, &raw);
                let doc = vault.create_note(folder, &stem, Some(&md), None)?;
                created_paths.push(doc.path);
            }
            "docx" => {
                let (md, media) = docx_bytes_to_markdown(&bytes).map_err(ConvertError::Failed)?;
                if !media.is_empty() {
                    let assets_dir = vault
                        .checked_target("assets", false)
                        .map_err(|_| ConvertError::Failed("assets 目录非法或为符号链接".into()))?;
                    fs::create_dir_all(&assets_dir)?;
                    let canonical_assets = assets_dir.canonicalize()?;
                    let vault_root = vault.root().canonicalize()?;
                    if !canonical_assets.starts_with(&vault_root) {
                        return Err(ConvertError::Failed("assets 目录越出知识库边界".into()));
                    }
                    for (m_name, m_bytes) in media {
                        let Some(raw_base) = Path::new(&m_name).file_name() else {
                            continue;
                        };
                        let safe_name = sanitize_filename(&raw_base.to_string_lossy());
                        if safe_name.is_empty() || safe_name.starts_with('.') {
                            continue;
                        }
                        let dest = canonical_assets.join(&safe_name);
                        if !dest.starts_with(&canonical_assets)
                            || fs::symlink_metadata(&dest)
                                .is_ok_and(|m| m.file_type().is_symlink())
                        {
                            continue;
                        }
                        let _ = fs::write(&dest, m_bytes);
                        extracted_assets.push(format!("assets/{safe_name}"));
                    }
                }
                let doc = vault.create_note(folder, &stem, Some(&md), None)?;
                created_paths.push(doc.path);
            }
            "html" | "htm" => {
                let html = String::from_utf8_lossy(&bytes).to_string();
                let md = html_to_markdown(&html);
                let doc = vault.create_note(folder, &stem, Some(&md), None)?;
                created_paths.push(doc.path);
            }
            "csv" => {
                let (db_paths, msg_extra) =
                    import_csv_bytes(vault, &bytes, &stem, folder, req.csv_as_database)?;
                created_paths.extend(db_paths);
                return Ok(ImportResponse {
                    source_name: filename,
                    detected_format: "csv".into(),
                    created_paths,
                    extracted_assets,
                    message: msg_extra,
                });
            }
            "json" => {
                let raw = String::from_utf8_lossy(&bytes).to_string();
                if req.csv_as_database {
                    if let Ok(JsonValue::Array(items)) = serde_json::from_str::<JsonValue>(&raw) {
                        let paths = import_json_array_as_db(vault, &items, &stem, folder)?;
                        created_paths.extend(paths);
                        return Ok(ImportResponse {
                            source_name: filename,
                            detected_format: "json".into(),
                            created_paths,
                            extracted_assets,
                            message: format!("已将 JSON 数组一键转换为多维数据库「{stem}」"),
                        });
                    }
                }
                let md = format!("# {stem}\n\n```json\n{raw}\n```\n");
                let doc = vault.create_note(folder, &stem, Some(&md), None)?;
                created_paths.push(doc.path);
            }
            "pdf" => {
                let text = extract_pdf_text(&bytes)?;
                let md = plain_text_to_markdown(&stem, &text);
                let doc = vault.create_note(folder, &stem, Some(&md), None)?;
                created_paths.push(doc.path);
            }
            other => return Err(ConvertError::Unsupported(other.to_string())),
        }

        Ok(ImportResponse {
            source_name: filename,
            detected_format: ext.clone(),
            created_paths,
            extracted_assets,
            message: format!("已将 .{ext} 一键转换并导入知识库"),
        })
    }

    /// Batch export multiple Vault notes into a target format (`.md`, `.txt`, `.docx`, `.html`, `.pdf`).
    pub fn batch_export(
        vault: &Vault,
        note_paths: &[String],
        format: &str,
        output_dir: Option<&str>,
    ) -> Vec<BatchConvertItemResult> {
        let normalized_dir = output_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.ends_with(['/', '\\']) {
                    s.to_string()
                } else {
                    format!("{s}/")
                }
            });
        note_paths
            .iter()
            .map(|p| {
                let req = ExportRequest {
                    note_path: p.clone(),
                    format: format.to_string(),
                    output_path: normalized_dir.clone(),
                    resolve_wikilinks: true,
                    dark_theme: false,
                };
                match Self::export_note(vault, &req) {
                    Ok(res) => BatchConvertItemResult {
                        source: p.clone(),
                        ok: true,
                        output_path: Some(res.output_path),
                        error: None,
                    },
                    Err(e) => BatchConvertItemResult {
                        source: p.clone(),
                        ok: false,
                        output_path: None,
                        error: Some(e.to_string()),
                    },
                }
            })
            .collect()
    }
}

fn strip_win_verbatim(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

fn resolve_export_path(
    vault: &Vault,
    override_path: Option<&str>,
    safe_title: &str,
    ext: &str,
) -> ConvertResult<PathBuf> {
    let clean_title = if safe_title.trim().is_empty() {
        "export"
    } else {
        safe_title.trim()
    };
    let filename = format!("{clean_title}.{ext}");
    let vault_root = vault.root().canonicalize()?;

    if let Some(raw) = override_path.map(str::trim).filter(|s| !s.is_empty()) {
        let trailing_sep = raw.ends_with('/') || raw.ends_with('\\');
        let candidate = Path::new(raw);
        let rel_str = if candidate.is_absolute() {
            let plain_root = strip_win_verbatim(&vault_root);
            let plain_candidate = strip_win_verbatim(candidate);
            let stripped = candidate
                .strip_prefix(&vault_root)
                .or_else(|_| plain_candidate.strip_prefix(&plain_root))
                .map_err(|_| ConvertError::Failed("导出路径必须位于当前知识库目录内".into()))?;
            stripped.to_string_lossy().replace('\\', "/")
        } else {
            raw.replace('\\', "/")
        };

        let rel_trimmed = rel_str.trim_matches('/');
        let mut target = if rel_trimmed.is_empty() {
            vault_root.clone()
        } else {
            vault
                .checked_target(rel_trimmed, false)
                .map_err(|_| ConvertError::Failed("导出路径非法或越出知识库目录".into()))?
        };

        if trailing_sep || target.is_dir() || rel_trimmed.is_empty() {
            fs::create_dir_all(&target)?;
            let canonical_dir = target.canonicalize()?;
            if !canonical_dir.starts_with(&vault_root) {
                return Err(ConvertError::Failed("导出目录越出知识库边界".into()));
            }
            target = canonical_dir.join(&filename);
        } else if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
            let canonical_parent = parent.canonicalize()?;
            if !canonical_parent.starts_with(&vault_root) {
                return Err(ConvertError::Failed("导出路径越出知识库边界".into()));
            }
        }
        validate_export_destination(&vault_root, &target, ext)?;
        return Ok(target);
    }

    let dir = vault
        .checked_target("exports", false)
        .map_err(|_| ConvertError::Failed("默认导出目录非法或为符号链接".into()))?;
    fs::create_dir_all(&dir)?;
    let canonical_dir = dir.canonicalize()?;
    if !canonical_dir.starts_with(&vault_root) {
        return Err(ConvertError::Failed("默认导出目录越出知识库边界".into()));
    }
    let out = canonical_dir.join(filename);
    validate_export_destination(&vault_root, &out, ext)?;
    Ok(out)
}

fn validate_export_destination(vault_root: &Path, target: &Path, ext: &str) -> ConvertResult<()> {
    if fs::symlink_metadata(target).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(ConvertError::Failed("导出目标文件不能是符号链接".into()));
    }
    let name_lower = target
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name_lower == "_database.json"
        || name_lower.ends_with(".base.json")
        || name_lower.ends_with(".canvas")
    {
        return Err(ConvertError::Failed(
            "导出路径不能覆盖数据库清单、Bases 视图或白板文件".into(),
        ));
    }
    let expected_suffix = format!(".{}", ext.to_ascii_lowercase());
    if !name_lower.ends_with(&expected_suffix) {
        return Err(ConvertError::Failed(format!(
            "导出文件扩展名须与目标格式一致 ({expected_suffix})"
        )));
    }
    let exports_dir = vault_root.join("exports");
    let in_exports = target.starts_with(&exports_dir);
    if !in_exports && target.exists() {
        return Err(ConvertError::Failed(
            "为保护现有笔记与资料，导出到 exports/ 以外时不能覆盖已存在的文件".into(),
        ));
    }
    Ok(())
}

fn resolve_wikilinks_plain(md: &str) -> String {
    let re = Regex::new(r"!?\[\[([^\[\]]+)\]\]").unwrap();
    re.replace_all(md, |caps: &regex::Captures| {
        let inner = &caps[1];
        if let Some((_, alias)) = inner.split_once('|') {
            alias.trim().to_string()
        } else {
            inner.split('#').next().unwrap_or(inner).trim().to_string()
        }
    })
    .into_owned()
}

pub fn markdown_to_plain_text(title: &str, md: &str) -> String {
    let mut out = String::new();
    if !md.trim_start().starts_with("# ") && !title.is_empty() {
        out.push_str(title);
        out.push_str("\n");
        out.push_str(&"=".repeat(title.chars().count().clamp(4, 48)));
        out.push_str("\n\n");
    }

    let link_re = Regex::new(r"\[([^\]]+)\]\([^\)]+\)").unwrap();
    let inline_re = Regex::new(r"[*_~`]+").unwrap();

    for line in md.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            continue;
        }
        let no_heading = trimmed.trim_start_matches('#').trim();
        let no_quote = no_heading.trim_start_matches('>').trim();
        let no_links = link_re.replace_all(no_quote, "$1");
        let clean = inline_re.replace_all(&no_links, "");
        out.push_str(&clean);
        out.push('\n');
    }
    out
}

pub fn plain_text_to_markdown(title: &str, raw: &str) -> String {
    let mut out = format!("# {title}\n\n");
    for line in raw.lines() {
        let t = line.trim_end();
        out.push_str(t);
        out.push('\n');
    }
    out
}

pub fn html_to_markdown(html: &str) -> String {
    let mut s = html.replace("\r\n", "\n");
    // Remove script & style blocks
    for tag in ["script", "style", "head"] {
        let re = Regex::new(&format!(r"(?is)<{tag}\b[^>]*>.*?</{tag}>")).unwrap();
        s = re.replace_all(&s, "").into_owned();
    }
    // Headings
    for level in 1..=6 {
        let hashes = "#".repeat(level);
        let re = Regex::new(&format!(r"(?is)<h{level}\b[^>]*>(.*?)</h{level}>")).unwrap();
        s = re
            .replace_all(&s, |c: &regex::Captures| format!("\n\n{hashes} {}\n\n", strip_tags(&c[1])))
            .into_owned();
    }
    // Links
    let a_re = Regex::new(r#"(?is)<a\b[^>]*href=["']([^"']+)["'][^>]*>(.*?)</a>"#).unwrap();
    s = a_re
        .replace_all(&s, |c: &regex::Captures| format!("[{}]({})", strip_tags(&c[2]), &c[1]))
        .into_owned();
    // Bold / italic / code / list / paragraph / br
    let replacements = [
        (r"(?is)<(?:strong|b)\b[^>]*>(.*?)</(?:strong|b)>", "**$1**"),
        (r"(?is)<(?:em|i)\b[^>]*>(.*?)</(?:em|i)>", "*$1*"),
        (r"(?is)<code\b[^>]*>(.*?)</code>", "`$1`"),
        (r"(?is)<li\b[^>]*>(.*?)</li>", "\n- $1"),
        (r"(?is)<blockquote\b[^>]*>(.*?)</blockquote>", "\n> $1\n"),
        (r"(?is)<br\s*/?>", "\n"),
        (r"(?is)</p>", "\n\n"),
        (r"(?is)<hr\s*/?>", "\n\n---\n\n"),
    ];
    for (pat, rep) in replacements {
        let re = Regex::new(pat).unwrap();
        s = re.replace_all(&s, rep).into_owned();
    }
    let stripped = strip_tags(&s);
    let decoded = stripped
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"");
    let multi_nl = Regex::new(r"\n{3,}").unwrap();
    multi_nl.replace_all(decoded.trim(), "\n\n").into_owned()
}

fn strip_tags(s: &str) -> String {
    let re = Regex::new(r"(?s)<[^>]+>").unwrap();
    re.replace_all(s, "").into_owned()
}

pub fn markdown_to_standalone_html(title: &str, md: &str, dark: bool) -> String {
    let mut body = String::new();
    let mut in_code = false;
    let mut in_list = false;

    for line in md.lines() {
        let t = line.trim();
        if t.starts_with("```") {
            if !in_code {
                if in_list {
                    body.push_str("</ul>\n");
                    in_list = false;
                }
                body.push_str("<pre><code>");
                in_code = true;
            } else {
                body.push_str("</code></pre>\n");
                in_code = false;
            }
            continue;
        }
        if in_code {
            body.push_str(&xml_escape(line));
            body.push('\n');
            continue;
        }
        if t.is_empty() {
            if in_list {
                body.push_str("</ul>\n");
                in_list = false;
            }
            continue;
        }
        if let Some(h) = t.strip_prefix("### ") {
            body.push_str(&format!("<h3>{}</h3>\n", inline_md_to_html(h)));
        } else if let Some(h) = t.strip_prefix("## ") {
            body.push_str(&format!("<h2>{}</h2>\n", inline_md_to_html(h)));
        } else if let Some(h) = t.strip_prefix("# ") {
            body.push_str(&format!("<h1>{}</h1>\n", inline_md_to_html(h)));
        } else if let Some(q) = t.strip_prefix("> ") {
            body.push_str(&format!("<blockquote>{}</blockquote>\n", inline_md_to_html(q)));
        } else if let Some(item) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
            if !in_list {
                body.push_str("<ul>\n");
                in_list = true;
            }
            body.push_str(&format!("<li>{}</li>\n", inline_md_to_html(item)));
        } else if t == "---" {
            body.push_str("<hr/>\n");
        } else {
            if in_list {
                body.push_str("</ul>\n");
                in_list = false;
            }
            body.push_str(&format!("<p>{}</p>\n", inline_md_to_html(t)));
        }
    }
    if in_list {
        body.push_str("</ul>\n");
    }

    let (bg, fg, muted, border, code_bg) = if dark {
        ("#0f1115", "#e5e7eb", "#94a3b8", "#27272a", "#18181b")
    } else {
        ("#ffffff", "#18181b", "#64748b", "#e4e4e7", "#f4f4f5")
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>{title_esc}</title>
<style>
  body {{ margin: 0; padding: 48px 24px; background: {bg}; color: {fg}; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; line-height: 1.75; }}
  article {{ max-width: 780px; margin: 0 auto; }}
  h1, h2, h3 {{ font-weight: 600; letter-spacing: -0.02em; }}
  h1 {{ font-size: 2rem; border-bottom: 1px solid {border}; padding-bottom: 0.4rem; }}
  h2 {{ font-size: 1.4rem; margin-top: 2rem; }}
  pre {{ background: {code_bg}; padding: 14px 16px; border-radius: 8px; overflow-x: auto; border: 1px solid {border}; }}
  code {{ font-family: ui-monospace, Consolas, monospace; font-size: 0.9em; background: {code_bg}; padding: 2px 5px; border-radius: 4px; }}
  pre code {{ background: none; padding: 0; }}
  blockquote {{ border-left: 3px solid #6366f1; margin: 1rem 0; padding: 8px 16px; background: {code_bg}; color: {muted}; border-radius: 0 6px 6px 0; }}
  hr {{ border: none; border-top: 1px solid {border}; margin: 2rem 0; }}
  @media print {{ body {{ padding: 0; background: #fff; color: #111; }} }}
</style>
</head>
<body><article>{body}</article></body>
</html>"#,
        title_esc = xml_escape(title)
    )
}

fn inline_md_to_html(s: &str) -> String {
    let mut out = xml_escape(s);
    let bold_re = Regex::new(r"\*\*(.+?)\*\*").unwrap();
    out = bold_re.replace_all(&out, "<strong>$1</strong>").into_owned();
    let italic_re = Regex::new(r"\*(.+?)\*").unwrap();
    out = italic_re.replace_all(&out, "<em>$1</em>").into_owned();
    let code_re = Regex::new(r"`([^`]+)`").unwrap();
    out = code_re.replace_all(&out, "<code>$1</code>").into_owned();
    out
}

fn render_html_to_pdf_with_edge(html: &str, pdf_out: &Path) -> Result<Vec<u8>, String> {
    let candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    ];
    let browser = candidates
        .iter()
        .find(|p| Path::new(p).exists())
        .ok_or_else(|| "No local Edge/Chrome available".to_string())?;

    let tmp_html = pdf_out.with_extension("vellum_tmp.html");
    fs::write(&tmp_html, html).map_err(|e| e.to_string())?;
    let file_url = format!("file:///{}", tmp_html.display().to_string().replace('\\', "/"));

    let status = Command::new(browser)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-pdf-header-footer",
            &format!("--print-to-pdf={}", pdf_out.display()),
            &file_url,
        ])
        .status()
        .map_err(|e| e.to_string())?;

    let _ = fs::remove_file(&tmp_html);
    if status.success() && pdf_out.exists() {
        fs::read(pdf_out).map_err(|e| e.to_string())
    } else {
        Err("Headless print-to-pdf did not produce file".into())
    }
}

fn import_csv_bytes(
    vault: &Vault,
    bytes: &[u8],
    stem: &str,
    folder: Option<&str>,
    as_db: bool,
) -> ConvertResult<(Vec<String>, String)> {
    let mut rdr = csv::ReaderBuilder::new().from_reader(bytes);
    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| ConvertError::Failed(format!("CSV header error: {e}")))?
        .iter()
        .map(|s| s.trim().to_string())
        .collect();

    let mut records: Vec<Vec<String>> = Vec::new();
    for rec in rdr.records().flatten() {
        records.push(rec.iter().map(|s| s.trim().to_string()).collect());
    }

    if !as_db {
        let mut md = format!("# {stem}\n\n| {} |\n| {} |\n", headers.join(" | "), vec!["---"; headers.len()].join(" | "));
        for r in &records {
            md.push_str(&format!("| {} |\n", r.join(" | ")));
        }
        let doc = vault.create_note(folder, stem, Some(&md), None)?;
        return Ok((vec![doc.path], format!("已将 CSV 转为 Markdown 表格（{} 行）", records.len())));
    }

    let db_folder = match folder {
        Some(f) if !f.is_empty() => format!("{f}/{}", sanitize_filename(stem)),
        _ => sanitize_filename(stem),
    };
    let db_manifest_rel = format!("{db_folder}/_database.json");
    let mut columns = vec![ColumnDef {
        id: "title".into(),
        name: headers.first().cloned().unwrap_or_else(|| "名称".into()),
        col_type: "title".into(),
        width: Some(220),
        options: vec![],
        relation_target: None,
        relation_reverse_column: None,
        rollup_relation: None,
        rollup_property: None,
        rollup_aggregation: None,
        formula: None,
    }];

    for (idx, h) in headers.iter().enumerate().skip(1) {
        let is_num = !records.is_empty()
            && records
                .iter()
                .filter_map(|r| r.get(idx))
                .filter(|v| !v.is_empty())
                .all(|v| v.parse::<f64>().is_ok());
        columns.push(ColumnDef {
            id: sanitize_filename(h).to_lowercase().replace(' ', "_"),
            name: h.clone(),
            col_type: if is_num { "number" } else { "text" }.into(),
            width: Some(150),
            options: vec![],
            relation_target: None,
            relation_reverse_column: None,
            rollup_relation: None,
            rollup_property: None,
            rollup_aggregation: None,
            formula: None,
        });
    }

    let cfg = DatabaseConfig {
        id: Uuid::new_v4().to_string(),
        name: stem.to_string(),
        icon: Some("📊".into()),
        description: Some(format!("由 {stem}.csv 一键导入生成")),
        mode: "folder".into(),
        source: QuerySource {
            folder: Some(db_folder.clone()),
            tags: vec![],
            all_vault: false,
        },
        columns: columns.clone(),
        views: vec![
            ViewConfig {
                id: "table".into(),
                name: "表格视图".into(),
                view_type: "table".into(),
                filters: vec![],
                sorts: vec![],
                group_by: None,
                date_property: None,
                cover_property: None,
                hidden_columns: vec![],
            },
            ViewConfig {
                id: "list".into(),
                name: "列表视图".into(),
                view_type: "list".into(),
                filters: vec![],
                sorts: vec![],
                group_by: None,
                date_property: None,
                cover_property: None,
                hidden_columns: vec![],
            },
        ],
    };
    DatabaseEngine::save_config(vault, &db_manifest_rel, &cfg)?;

    let mut created = vec![db_manifest_rel];
    for (r_idx, rec) in records.iter().enumerate() {
        let row_title = rec
            .first()
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| format!("记录 {}", r_idx + 1));
        let mut props = BTreeMap::new();
        for (c_idx, col) in columns.iter().enumerate().skip(1) {
            if let Some(val) = rec.get(c_idx) {
                let jv = if col.col_type == "number" {
                    val.parse::<f64>()
                        .ok()
                        .and_then(serde_json::Number::from_f64)
                        .map(JsonValue::Number)
                        .unwrap_or_else(|| JsonValue::String(val.clone()))
                } else {
                    JsonValue::String(val.clone())
                };
                props.insert(col.id.clone(), jv);
            }
        }
        let doc = vault.create_note(Some(&db_folder), &row_title, None, Some(props))?;
        created.push(doc.path);
    }

    Ok((
        created,
        format!("已将 CSV 一键导入为多维数据库「{stem}」（{} 条记录）", records.len()),
    ))
}

fn import_json_array_as_db(
    vault: &Vault,
    items: &[JsonValue],
    stem: &str,
    folder: Option<&str>,
) -> ConvertResult<Vec<String>> {
    let db_folder = match folder {
        Some(f) if !f.is_empty() => format!("{f}/{}", sanitize_filename(stem)),
        _ => sanitize_filename(stem),
    };
    let db_rel = DatabaseEngine::create_database(vault, &db_folder, stem, Some("🧩".into()))?;
    let mut created = vec![db_rel];
    for (idx, item) in items.iter().enumerate() {
        if let Some(obj) = item.as_object() {
            let title = obj
                .get("title")
                .or_else(|| obj.get("name"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Item {}", idx + 1));
            let props: BTreeMap<String, JsonValue> =
                obj.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            let doc = vault.create_note(Some(&db_folder), &title, None, Some(props))?;
            created.push(doc.path);
        }
    }
    Ok(created)
}

fn extract_pdf_text(bytes: &[u8]) -> ConvertResult<String> {
    let doc = lopdf::Document::load_mem(bytes)
        .map_err(|e| ConvertError::Failed(format!("PDF parse failed: {e}")))?;
    let pages: Vec<u32> = doc.get_pages().keys().copied().collect();
    let text = doc
        .extract_text(&pages)
        .map_err(|e| ConvertError::Failed(format!("PDF text extraction failed: {e}")))?;
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_docx_txt_html_csv_roundtrip() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();

        let md = "# 项目规格书\n\n这是**加粗**和`代码`以及[[双链页面|别名]]。\n\n- 列表一\n- 列表二\n\n| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n";
        let note = vault.create_note(None, "规格书", Some(md), None).unwrap();

        // Export to .docx -> re-import from .docx
        let exp_docx = DocumentConverter::export_note(
            &vault,
            &ExportRequest {
                note_path: note.path.clone(),
                format: "docx".into(),
                output_path: None,
                resolve_wikilinks: true,
                dark_theme: false,
            },
        )
        .unwrap();
        assert!(exp_docx.bytes_written > 400);

        let imp_docx = DocumentConverter::import_file(
            &vault,
            &ImportRequest {
                source_path: Some(exp_docx.output_path),
                filename: None,
                data_base64: None,
                target_folder: Some("Imports".into()),
                csv_as_database: true,
            },
        )
        .unwrap();
        assert_eq!(imp_docx.created_paths.len(), 1);
        let reimported = vault.read_note(&imp_docx.created_paths[0]).unwrap();
        assert!(reimported.body.contains("项目规格书"));
        assert!(reimported.body.contains("列表一"));

        // Export to .txt & .html
        let exp_txt = DocumentConverter::export_note(
            &vault,
            &ExportRequest {
                note_path: note.path.clone(),
                format: "txt".into(),
                output_path: None,
                resolve_wikilinks: true,
                dark_theme: false,
            },
        )
        .unwrap();
        assert!(exp_txt.bytes_written > 10);

        let exp_html = DocumentConverter::export_note(
            &vault,
            &ExportRequest {
                note_path: note.path,
                format: "html".into(),
                output_path: None,
                resolve_wikilinks: true,
                dark_theme: true,
            },
        )
        .unwrap();
        assert!(exp_html.bytes_written > 200);

        // CSV -> Database import
        let csv_data = "名称,工时,状态\n任务A,8,进行中\n任务B,4,已完成\n";
        let imp_csv = DocumentConverter::import_file(
            &vault,
            &ImportRequest {
                source_path: None,
                filename: Some("sprint.csv".into()),
                data_base64: Some(base64::engine::general_purpose::STANDARD.encode(csv_data)),
                target_folder: None,
                csv_as_database: true,
            },
        )
        .unwrap();
        assert_eq!(imp_csv.created_paths.len(), 3); // _database.json + 2 rows
    }

    #[test]
    fn export_and_import_paths_stay_within_vault_sandbox() {
        let outer = tempfile::tempdir().unwrap();
        let vault_dir = outer.path().join("vault");
        let vault = Vault::open(&vault_dir).unwrap();
        let note = vault
            .create_note(None, "SandboxNote", Some("# Safe\n\nContent"), None)
            .unwrap();

        // 1. Reject relative parent traversal and external absolute export paths
        let outside_file = outer.path().join("escaped.md");
        for bad_out in [
            "../escaped.md".to_string(),
            ".vellum/pwn.md".to_string(),
            outside_file.display().to_string(),
        ] {
            let res = DocumentConverter::export_note(
                &vault,
                &ExportRequest {
                    note_path: note.path.clone(),
                    format: "md".into(),
                    output_path: Some(bad_out),
                    resolve_wikilinks: true,
                    dark_theme: false,
                },
            );
            assert!(res.is_err());
        }
        assert!(!outside_file.exists());

        // 2. Allow relative export path inside vault and absolute path inside vault
        let ok_rel = DocumentConverter::export_note(
            &vault,
            &ExportRequest {
                note_path: note.path.clone(),
                format: "md".into(),
                output_path: Some("out/custom.md".into()),
                resolve_wikilinks: true,
                dark_theme: false,
            },
        )
        .unwrap();
        assert!(Path::new(&ok_rel.output_path).exists());

        let in_vault_abs = vault.root().join("exports_abs");
        let ok_abs = DocumentConverter::export_note(
            &vault,
            &ExportRequest {
                note_path: note.path.clone(),
                format: "txt".into(),
                output_path: Some(format!("{}/", in_vault_abs.display())),
                resolve_wikilinks: true,
                dark_theme: false,
            },
        )
        .unwrap();
        assert!(Path::new(&ok_abs.output_path).exists());

        // 3. Reject import target_folder traversal and hidden .vellum folder
        for bad_folder in ["../outside", ".vellum/plugins", "/abs/path"] {
            let res = DocumentConverter::import_file(
                &vault,
                &ImportRequest {
                    source_path: None,
                    filename: Some("ok.md".into()),
                    data_base64: Some(base64::engine::general_purpose::STANDARD.encode("# Hi")),
                    target_folder: Some(bad_folder.into()),
                    csv_as_database: false,
                },
            );
            assert!(res.is_err(), "expected traversal rejection for {bad_folder}");
        }

        // 4. Reject non-document source_path extensions before reading
        let secret_env = outer.path().join("secrets.env");
        fs::write(&secret_env, "API_KEY=do_not_read").unwrap();
        let res = DocumentConverter::import_file(
            &vault,
            &ImportRequest {
                source_path: Some(secret_env.display().to_string()),
                filename: None,
                data_base64: None,
                target_folder: None,
                csv_as_database: false,
            },
        );
        assert!(matches!(res, Err(ConvertError::Unsupported(_))));

        // 5. Reject importing ai_config.json even though .json is otherwise a supported format
        let fake_ai_cfg = outer.path().join("ai_config.json");
        fs::write(&fake_ai_cfg, r#"{"profiles":[{"api_key":"sk-secret"}]}"#).unwrap();
        let blocked_cfg = DocumentConverter::import_file(
            &vault,
            &ImportRequest {
                source_path: Some(fake_ai_cfg.display().to_string()),
                filename: None,
                data_base64: None,
                target_folder: None,
                csv_as_database: false,
            },
        );
        assert!(blocked_cfg.is_err());

        // 6. Refuse overwriting existing live vault notes or _database.json outside exports/
        let overwrite_attempt = DocumentConverter::export_note(
            &vault,
            &ExportRequest {
                note_path: note.path.clone(),
                format: "md".into(),
                output_path: Some(note.path.clone()),
                resolve_wikilinks: true,
                dark_theme: false,
            },
        );
        assert!(overwrite_attempt.is_err());

        // 7. batch_export into non-existent output_dir creates a directory and distinct files
        let second = vault
            .create_note(None, "SecondNote", Some("# Two\n\nBody"), None)
            .unwrap();
        let batch = DocumentConverter::batch_export(
            &vault,
            &[note.path, second.path],
            "txt",
            Some("batch_out"),
        );
        assert_eq!(batch.len(), 2);
        assert!(batch.iter().all(|b| b.ok));
        assert_ne!(batch[0].output_path, batch[1].output_path);
        assert!(vault.root().join("batch_out").is_dir());
    }
}
