# 让本机 AI 客户端连接 Vellum

在 Vellum 的「设置 → MCP 连接」选择客户端。建议先使用 Stdio，程序与笔记库路径都指向当前电脑。移动便携目录或更换笔记库后，重新复制配置。仅在客户端确认过权限后再执行写入操作。

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.zh.md) 在设置中添加 MCP 服务。名称填 vellum，命令填程序路径，参数分两行填 --vault 和完整笔记库路径，无需自行加引号。使用 Cordis 配置的用户可以改为追加 YAML 条目，不要整份覆盖配置，也不要同时添加两次。
- [Qoder IDE](https://docs.qoder.com/zh/user-guide/chat/model-context-protocol) 打开 MCP 的「我的服务」，选择添加，粘贴 JSON 并保存。已有服务时只合并 mcpServers 下的 vellum 项。
- [WorkBuddy](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector) 在桌面端连接器页面选择自定义连接器，按 [MCP 配置格式](https://www.codebuddy.cn/docs/ide/User-guide/MCP) 添加并启用。云端任务无法通过本机回环地址访问电脑上的服务。

## 验证与切换

本机自检会请求工具清单并搜索笔记。在客户端再发起一次只读检索，核对笔记标题和库路径。若使用 Streamable HTTP，请先启动 vellum-server，确认其当前库和端口。启用 VELLUM_API_TOKEN 时请另设认证头。不要在公开日志或截图里分享密钥、私有笔记和本机路径。

使用随包 scripts/install-mcp.ps1 可指定 -Client deepseek-harness、qoder 或 workbuddy，搭配 -DryRun 预览。DeepSeek Harness 只预览。Qoder 和 WorkBuddy 如需合并 JSON 文件，必须明确指定 -ConfigPath，脚本会为已有文件创建 .bak 备份。
