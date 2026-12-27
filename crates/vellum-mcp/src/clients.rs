use super::*;

pub(super) fn snippets(bin:&str,vault:&str,url:&str)->Vec<IdeClientSnippet>{
    let local=json!({"command":bin,"args":["--vault",vault]});
    let quote=|value:&str|if cfg!(windows){format!("'{}'",value.replace('\'',"''"))}else{format!("'{}'",value.replace('\'',"'\\''"))};
    let cmd=format!("{} --vault {}",quote(bin),quote(vault));
    let json_text=|v:JsonValue|serde_json::to_string_pretty(&v).unwrap();
    let mut clients=vec![];
    for (id,name,path) in [
        ("cursor","Cursor","~/.cursor/mcp.json"),
        ("claude-code","Claude Code CLI",".mcp.json"),
        ("codex","OpenAI Codex CLI","~/.codex/config.toml"),
        ("vscode","VS Code (GitHub Copilot)",".vscode/mcp.json"),
        ("antigravity","Antigravity","~/.gemini/config/mcp_config.json"),
        ("claude-desktop","Claude Desktop",if cfg!(windows){r"%APPDATA%\Claude\claude_desktop_config.json"}else{"~/Library/Application Support/Claude/claude_desktop_config.json"}),
        ("gemini","Gemini CLI","~/.gemini/settings.json"),
        ("windsurf","Windsurf (Cascade)","~/.codeium/windsurf/mcp_config.json"),
        ("cline","Cline","CLI ~/.cline/data/settings/cline_mcp_settings.json · 扩展中打开 MCP Servers 配置"),
        ("roo","Roo Code",".roo/mcp.json"),
        ("trae","Trae","设置 → MCP → 添加服务器 → JSON"),
        ("zed","Zed Editor",if cfg!(windows){r"%APPDATA%\Zed\settings.json"}else{"~/.config/zed/settings.json"}),
        ("opencode","OpenCode","opencode.json"),
        ("streamable-http","Streamable HTTP","POST /mcp")
    ]{
        let mut stdio=local.clone();
        let mut http=json!({"url":url});
        let root=match id{
            "vscode"=>"servers","zed"=>"context_servers","opencode"=>"mcp",_=>"mcpServers"
        };
        match id {
            "vscode"|"claude-code"=>{stdio["type"]=json!("stdio");http["type"]=json!("http");}
            "gemini"=>http=json!({"httpUrl":url}),
            "windsurf"|"antigravity"=>http=json!({"serverUrl":url}),
            "cline"=>http["type"]=json!("streamableHttp"),
            "roo"=>http["type"]=json!("streamable-http"),
            "opencode"=>{stdio=json!({"type":"local","command":[bin,"--vault",vault]});http["type"]=json!("remote");}
            _=>()
        }
        let (snippet,http_snippet)=match id{
            "codex"=>(format!("[mcp_servers.vellum]\ncommand = {}\nargs = [\"--vault\", {}]",json!(bin),json!(vault)),Some(format!("[mcp_servers.vellum]\nurl = {}",json!(url)))),
            "streamable-http"=>(String::new(),Some(url.to_string())),
            _=>(json_text(json!({(root):{"vellum":stdio}})),(!matches!(id,"claude-desktop"|"trae")).then(||json_text(json!({(root):{"vellum":http}}))))
        };
        let (command,http_command)=match id{
            "codex"=>(Some(format!("codex mcp add vellum -- {cmd}")),Some(format!("codex mcp add vellum --url {url}"))),
            "claude-code"=>(Some(format!("claude mcp add --transport stdio vellum -- {cmd}")),Some(format!("claude mcp add --transport http vellum {url}"))),
            _=>(None,None)
        };
        clients.push(IdeClientSnippet{id:id.into(),name:name.into(),config_path_hint:path.into(),format:match id{"codex"=>"toml","streamable-http"=>"url",_=>"json"}.into(),snippet,http_snippet,command,http_command,notes:match id{
            "antigravity"=>"旧版可能使用 ~/.gemini/antigravity/mcp_config.json，请以 MCP Servers 中复制的路径为准。",
            "claude-code"|"codex"=>"命令和配置文件任选其一。Windows 命令适用于 PowerShell。",
            _=>"将 vellum 项合并到已有配置，保留其他服务器。"
        }.into()})
    }
    clients
}
