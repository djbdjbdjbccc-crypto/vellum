use super::*;

pub(super) fn snippets(bin:&str,vault:&str,url:&str)->Vec<IdeClientSnippet>{
    let local=json!({"command":bin,"args":["--vault",vault]});
    let quote=|value:&str|if cfg!(windows){format!("'{}'",value.replace('\'',"''"))}else{format!("'{}'",value.replace('\'',"'\\''"))};
    let cmd=format!("{} --vault {}",quote(bin),quote(vault));
    let json_text=|v:JsonValue|serde_json::to_string_pretty(&v).unwrap();
    let mut clients=vec![];
    for (id,name,path) in [
        ("deepseek-harness","DeepSeek Harness","设置 → MCP → 添加服务器"),
        ("qoder","Qoder","Qoder IDE 设置 → MCP → 我的服务 → 添加"),
        ("workbuddy","WorkBuddy","连接器 → 自定义连接器 → MCP"),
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
            "workbuddy"=>{stdio["type"]=json!("stdio");http["type"]=json!("streamableHttp");}
            "gemini"=>http=json!({"httpUrl":url}),
            "windsurf"|"antigravity"=>http=json!({"serverUrl":url}),
            "cline"=>http["type"]=json!("streamableHttp"),
            "roo"=>http["type"]=json!("streamable-http"),
            "opencode"=>{stdio=json!({"type":"local","command":[bin,"--vault",vault]});http["type"]=json!("remote");}
            _=>()
        }
        let (snippet,http_snippet)=match id{
            "codex"=>(format!("[mcp_servers.vellum]\ncommand = {}\nargs = [\"--vault\", {}]",json!(bin),json!(vault)),Some(format!("[mcp_servers.vellum]\nurl = {}",json!(url)))),
            // A single Cordis client row avoids replacing mcp-manager's servers map.
            // JSON-encoded strings/arrays are YAML-compatible, including Windows paths.
            "deepseek-harness"=>{
                let entry = "- id: mcp-vellum\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: vellum";
                let stdio = format!("{entry}\n    transport: stdio\n    command: {}\n    args: {}", json!(bin), json!(["--vault", vault]));
                let http = format!("{entry}\n    transport: streamable-http\n    url: {}", json!(url));
                (stdio, Some(http))
            }
            "streamable-http"=>(String::new(),Some(url.to_string())),
            _=>(json_text(json!({(root):{"vellum":stdio}})),(!matches!(id,"claude-desktop"|"trae")).then(||json_text(json!({(root):{"vellum":http}}))))
        };
        let (command,http_command)=match id{
            "codex"=>(Some(format!("codex mcp add vellum -- {cmd}")),Some(format!("codex mcp add vellum --url {url}"))),
            "claude-code"=>(Some(format!("claude mcp add --transport stdio vellum -- {cmd}")),Some(format!("claude mcp add --transport http vellum {url}"))),
            _=>(None,None)
        };
        clients.push(IdeClientSnippet{id:id.into(),name:name.into(),config_path_hint:path.into(),format:match id{"deepseek-harness"=>"yaml","codex"=>"toml","streamable-http"=>"url",_=>"json"}.into(),snippet,http_snippet,command,http_command,notes:match id{
            "deepseek-harness"=>"在设置中逐项填写即可。使用 Cordis 时，可改为将下面的 YAML 条目追加到配置列表。两种方式选一种。",
            "qoder"=>"将 vellum 合并到 mcpServers 并保存。展开服务，确认能看到 search_notes。",
            "workbuddy"=>"在本机桌面端添加自定义 MCP 连接器，粘贴 JSON 并启用。云电脑不能直接访问本机笔记库。",
            "antigravity"=>"旧版可能使用 ~/.gemini/antigravity/mcp_config.json，请以 MCP Servers 中复制的路径为准。",
            "claude-code"|"codex"=>"命令和配置文件任选其一。Windows 命令适用于 PowerShell。",
            _=>"将 vellum 项合并到已有配置，保留其他服务器。"
        }.into()})
    }
    clients
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_presets_preserve_paths_and_transport_fields() {
        let bin = r"C:\Local apps\Vellum\vellum-mcp.exe";
        let vault = r"C:\我的资料\Amy's vault #1";
        let url = "http://127.0.0.1:4876/mcp";
        let clients = snippets(bin, vault, url);
        let deepseek = clients.iter().find(|c| c.id == "deepseek-harness").unwrap();
        for (snippet, transport) in [
            (deepseek.snippet.as_str(), "stdio"),
            (deepseek.http_snippet.as_deref().unwrap(), "streamable-http"),
        ] {
            let rows: Vec<JsonValue> = serde_yaml::from_str(snippet).unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0]["name"], "@deepseek-ai/dsh-mcp-client");
            let config = &rows[0]["config"];
            assert_eq!(config["serverName"], "vellum");
            assert_eq!(config["transport"], transport);
            if transport == "stdio" {
                assert_eq!(config["command"], bin);
                assert_eq!(config["args"], json!(["--vault",vault]));
            } else {
                assert_eq!(config["url"], url);
                assert!(config.get("command").is_none());
            }
        }
        for id in ["qoder", "workbuddy"] {
            let item = clients.iter().find(|c| c.id == id).unwrap();
            let local: JsonValue = serde_json::from_str(&item.snippet).unwrap();
            let remote: JsonValue = serde_json::from_str(item.http_snippet.as_ref().unwrap()).unwrap();
            let local = &local["mcpServers"]["vellum"];
            let remote = &remote["mcpServers"]["vellum"];
            assert_eq!(local["command"], bin);
            assert_eq!(local["args"], json!(["--vault", vault]));
            assert_eq!(remote["url"], url);
            assert!(remote.get("args").is_none());
            if id == "workbuddy" {
                assert_eq!(local["type"], "stdio");
                assert_eq!(remote["type"], "streamableHttp");
            }
        }
    }
}
