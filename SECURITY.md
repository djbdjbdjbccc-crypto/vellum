# 安全策略 (Security Policy)

主报告渠道为 GitHub Private Vulnerability Reporting（**Security → Advisories → Report a vulnerability**）。


---

## 1. 受支持版本 (Supported Versions)

| 版本系列 | 安全更新支持状态 | 说明 |
| --- | --- | --- |
| `0.2.x` | 支持 | 首个公开发布系列，最新 `0.2.x` 补丁版接收安全修复 |
| `< 0.2.0`（`0.1.x` 内部迭代预览） | 预发布阶段 | 所有已知安全与隔离问题在公开前于 `0.1.x` 收口 |

---

## 2. 私下报告安全漏洞 (Reporting a Vulnerability)

**请勿在公开的 GitHub Issues、Pull Requests 或讨论区中直接披露尚未修复的安全漏洞细节。**

进入项目仓库的 **Security → Advisories → Report a vulnerability** 提交私密报告。若入口不可用，请先通过普通 Issue 提醒维护者开启私密报告，仅说明入口不可用，勿公开漏洞细节、日志或笔记内容。待入口启用后再提交详细报告。

### 建议包含的信息
1. 受影响的 Vellum 版本号、操作系统版本与运行模式（桌面 `Vellum.exe` / 独立服务 `vellum-server.exe` / `vellum-mcp.exe`）；
2. 使用**合成测试数据**构造的最小复现步骤或概念验证（PoC），切勿附带真实个人资料或有效密钥；
3. 潜在影响评估（例如跨库越权读写、路径沙箱逃逸、本机跨站请求伪造、渲染层脚本执行等）。

收到有效报告后，维护者将尽快确认复现、在私密分支准备修复与回归测试，并在发布修复补丁后再协调公开致谢与说明。

---

## 3. 安全模型与信任边界

理解 Vellum 的本地安全设计有助于区分预期行为与安全缺陷：

1. **严格的本机单用户边界**：
   - `vellum-server.exe` 固定绑定本机回环地址 `127.0.0.1`（默认端口 `3847`），**不设计用于公网或局域网多用户共享**。将端口通过反向代理、SSH 隧道或端口转发暴露至非受信网络属于不支持的高风险配置。
   - 本机 HTTP 接口默认启用 `Host` 防 DNS 重绑定校验、`Origin` / `Sec-Fetch-Site` / `Referer` 来源隔离、每进程随机 `X-Vellum-Token` 会话握手以及可选的 `VELLUM_API_TOKEN` 强令牌锁定模式。
2. **渲染层与脚本隔离**：
   - 桌面 WebView2 与独立 Web 界面均启用严格的 `Content-Security-Policy`（阻断渲染层向外部互联网直连 `connect-src`，禁用内联脚本 `script-src 'unsafe-inline'` 与插件对象 `object-src 'none'`；SVG 与未知附件强制附加 `Content-Security-Policy: sandbox`）。
   - **本地插件信任提示**：用户手动放入 `<Vault>/.vellum/plugins/<id>/main.js` 并启用的外部插件运行在前端工作区上下文中，具有调用应用命令与读写当前打开笔记的能力。**请仅启用你亲自审阅过源码的可信插件**，切勿直接打开来历不明且内置了 `.vellum/plugins/` 的第三方压缩包。
3. **路径沙箱与数据保护**：
   - 所有笔记读写、回收站恢复、文档导入与导出目标均被严格限制在当前打开的 Vault 根目录内，拦截 `..` 路径穿越、符号链接逃逸与 `.vellum` 内部配置覆写。
4. **MCP 客户端权限说明**：
   - 当你在 Cursor、Claude Code、Codex 等外部编程工具中配置 `vellum-mcp.exe` 或 `http://127.0.0.1:3847/mcp` 时，该外部客户端即获得对所选笔记库的读取及工具写入能力（17 个工具中 9 个标注为只读 `readOnlyHint: true`，8 个为写入/重命名/导出工具）。实际是否每次弹窗确认由外部 AI 客户端自身的权限设置决定。
5. **AI 密钥存储与外发控制**：
   - API Key、鉴权请求头与带凭据的代理地址仅存放在系统级用户配置目录（Windows `%APPDATA%\vellum\Vellum\config\ai_config.json`），向前端回读时全程脱敏（`••••`），永不写入笔记库目录。
   - Vellum **不包含任何后台遥测、崩溃自动上传或静默联网逻辑**；仅当用户主动点击 AI 测试连接、拉取模型、发起 AI 问答或执行行内 `/ai` 指令时，由 Rust 后端直接向用户所配置的 API 地址发送对应请求。详见 [隐私说明](docs/privacy.md)。
