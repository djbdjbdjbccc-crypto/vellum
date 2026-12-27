use std::path::PathBuf;
use vellum_app_lib::server::{resolve_web_dist_dir, start_http_server};
use vellum_app_lib::service::VellumService;

fn parse_cli_web_dist() -> Result<Option<PathBuf>, String> {
    let mut args = std::env::args().skip(1);
    let mut web_dist = None;
    while let Some(arg) = args.next() {
        if arg == "--web-dist" {
            let val = args
                .next()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "--web-dist 需要提供静态资源目录路径".to_string())?;
            web_dist = Some(PathBuf::from(val));
        } else if let Some(val) = arg.strip_prefix("--web-dist=") {
            if val.trim().is_empty() {
                return Err("--web-dist 需要提供静态资源目录路径".into());
            }
            web_dist = Some(PathBuf::from(val));
        }
    }
    Ok(web_dist)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let cli_dist = parse_cli_web_dist().unwrap_or_else(|msg| {
        eprintln!("{msg}");
        std::process::exit(1);
    });
    let env_dist = std::env::var_os("VELLUM_WEB_DIST")
        .filter(|s| !s.to_string_lossy().trim().is_empty())
        .map(PathBuf::from);
    let explicit_dist = cli_dist.or(env_dist);
    let has_explicit = explicit_dist.is_some();

    let exe_path = std::env::current_exe().ok();
    let cwd_path = std::env::current_dir().ok();
    let dist_dir = match resolve_web_dist_dir(
        explicit_dist.as_deref(),
        exe_path.as_deref(),
        cwd_path.as_deref(),
    ) {
        Ok(dir) => {
            tracing::info!("Serving Web UI from {}", dir.display());
            Some(dir)
        }
        Err(msg) if has_explicit => {
            eprintln!("Vellum Web 启动失败: {msg}");
            std::process::exit(1);
        }
        Err(msg) => {
            eprintln!("Vellum Web 提示: {msg}");
            None
        }
    };

    let vault_path = vellum_core::default_vault_path().unwrap_or_else(|message| {
        eprintln!("{message}");
        std::process::exit(1);
    });

    let port: u16 = std::env::var("VELLUM_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3847);

    let service = VellumService::new(&vault_path).unwrap_or_else(|e| {
        eprintln!("无法打开笔记库 ({}): {e}", vault_path.display());
        std::process::exit(1);
    });
    tracing::info!("Opened Vault at {}", vault_path.display());

    if let Err(e) = start_http_server(service, port, dist_dir).await {
        eprintln!("Server error: {e}");
        std::process::exit(1);
    }
}
