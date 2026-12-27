use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use vellum_core::Vault;
use vellum_index::VaultIndex;
use vellum_mcp::{JsonRpcError, JsonRpcRequest, JsonRpcResponse, McpHandler};

/// Standalone Stdio MCP Server binary (`vellum-mcp --vault <path>`) compatible with
/// Cursor, Claude Code, VS Code Copilot, Cline, Roo Code, Windsurf, Antigravity, Zed, Codex CLI, and Claude Desktop.
fn main() {
    let vault_path = parse_vault_arg().unwrap_or_else(|err| {
        eprintln!("[vellum-mcp] {err}");
        std::process::exit(2);
    });
    if std::env::args().nth(1).as_deref() == Some("--print-vault") {
        println!("{}", vault_path.display());
        return;
    }
    if std::env::args().nth(1).as_deref()==Some("--print-config"){
        let port=std::env::var("VELLUM_PORT").ok().and_then(|x|x.parse().ok()).unwrap_or(3847);
        let info=McpHandler::build_integration_info(&vault_path,&std::env::current_exe().unwrap(),port);
        println!("{}",serde_json::to_string(&info.clients).unwrap());
        return;
    }
    let vault = match Vault::open(&vault_path) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[vellum-mcp] Failed to open vault at {}: {e}", vault_path.display());
            std::process::exit(1);
        }
    };
    let index = match VaultIndex::open(&vault) {
        Ok(i) => i,
        Err(e) => {
            eprintln!("[vellum-mcp] Failed to open SQLite index: {e}");
            std::process::exit(1);
        }
    };
    let mut known=stamps(&vault);
    if let Err(e)=index.rebuild_all(&vault){eprintln!("{e}");std::process::exit(1);}

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let response = match serde_json::from_str::<JsonRpcRequest>(trimmed) {
            Ok(req) => {
                if req.id.is_some() && needs_index(&req) {
                    if let Err(message)=refresh(&vault,&index,&mut known){
                        Some(JsonRpcResponse{jsonrpc:"2.0".into(),id:req.id,result:None,error:Some(JsonRpcError{code:-32603,message,data:None})})
                    }else{McpHandler::handle(&vault,&index,&req)}
                }else{McpHandler::handle(&vault,&index,&req)}
            },
            Err(e) => Some(JsonRpcResponse {
                jsonrpc: "2.0".into(),
                id: None,
                result: None,
                error: Some(JsonRpcError {
                    code: -32700,
                    message: format!("Parse error: {e}"),
                    data: None,
                }),
            }),
        };

        if let Some(resp) = response {
            if let Ok(json_line) = serde_json::to_string(&resp) {
                if writeln!(out, "{json_line}").is_err() || out.flush().is_err() {
                    break;
                }
            }
        }
    }
}

fn parse_vault_arg() -> Result<PathBuf, String> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let value = if arg == "--vault" || arg == "-v" {
            args.next().unwrap_or_default()
        } else if let Some(value) = arg.strip_prefix("--vault=") {
            value.to_string()
        } else {
            continue;
        };
        if value.trim().is_empty() || value.starts_with("--") {
            return Err("请在 --vault 后指定笔记库目录".into());
        }
        return Ok(value.into());
    }
    vellum_core::default_vault_path()
}

type Stamps=std::collections::BTreeMap<String,(u64,std::time::SystemTime)>;
fn stamps(v:&Vault)->Stamps{
    v.walk_vault_files().into_iter().filter_map(|e|{
        if e.path().extension()? != "md"{return None;}
        let meta=e.metadata().ok()?;
        Some((v.to_rel(e.path()).ok()?,(meta.len(),meta.modified().ok()?)))
    }).collect()
}
fn needs_index(req:&JsonRpcRequest)->bool{
    let Some(params)=&req.params else{return false};
    (req.method=="resources/read"&&params["uri"].as_str().is_some_and(|s|s.starts_with("vellum://database/")))||
    (req.method=="tools/call"&&matches!(params["name"].as_str(),Some("get_backlinks"|"get_knowledge_graph"|"query_database"|"search_notes"|"list_tasks"|"vault_health_audit")))
}
fn refresh(v:&Vault,index:&VaultIndex,known:&mut Stamps)->Result<(),String>{
    let next=stamps(v);
    for path in known.keys().filter(|p|!next.contains_key(*p)){index.remove_note(path).map_err(|e|e.to_string())?;}
    for (path,stamp) in &next{
        if known.get(path)!=Some(stamp){index.upsert_note(v,path).map_err(|e|e.to_string())?;}
    }
    *known=next;
    Ok(())
}
#[test]
fn refresh_external_change_and_delete(){
 let dir=tempfile::tempdir().unwrap();
 let v=Vault::open(dir.path()).unwrap();
 let i=VaultIndex::open(&v).unwrap();
 let path=dir.path().join("One.md");
 std::fs::write(&path,"initial").unwrap();
 i.rebuild_all(&v).unwrap();
 let mut known=stamps(&v);
 std::fs::write(&path,"newcontent inbox").unwrap();
 refresh(&v,&i,&mut known).unwrap();
 assert_eq!(i.search("inbox",3).unwrap().len(),1);
 std::fs::remove_file(path).unwrap();
 refresh(&v,&i,&mut known).unwrap();
 assert!(i.search("inbox",3).unwrap().is_empty());
}
