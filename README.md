# Vellum

**本地优先的 Notion × Obsidian 通用工作空间（Windows x64 · Rust + Tauri v2 + React）**

Vellum 让你在**同一份本地 Markdown 文件夹**上同时拥有 **Notion 式的块编辑、嵌套子页与多维数据库（表格 / 看板 / 画廊 / 日历 / 列表 / 关联 / 汇总 / 公式）**，以及 **Obsidian 式的本地 `.md` 文件自主权、双向链接、段落引用、关系图谱与离线运行能力**。无需注册账号、无需联网、无需配置 AI 密钥或安装 Python，解压即可开始写作与管理项目。

---

**v0.2.3 工作区恢复**　打开笔记、数据库或白板，下次进入同一个库可继续使用原来的分屏和标签。右键点击标签或点标签栏的「…」管理标签。详见[本机缓存与备份](docs/data-and-backup.md)及[移动版规划](docs/roadmap.md)。

## 1. 下载与三步开始（Windows x64）

1. **下载并校验**：从 GitHub Releases 下载 `Vellum-<版本>-windows-x64.zip` 与同级 `.sha256`（或 `SHA256SUMS`），在 PowerShell 中核对哈希：
   ```powershell
   Get-FileHash .\Vellum-*-windows-x64.zip -Algorithm SHA256
   ```
   > **签名说明**：当前 Windows x64 便携版构建为**未进行商业代码签名的原生程序**。首次运行若遇到 Windows SmartScreen 提示，请在核对官方 SHA-256 一致后选择「更多信息 → 仍要运行」。已有重要笔记库在首次打开前请先备份副本。
2. **完整解压**：将压缩包解压到任意可写目录（支持中文与空格路径），保留同目录下的 `Vellum.exe`、`WebView2Loader.dll`、`vellum-server.exe`、`vellum-mcp.exe`、`dist/`、`tools/` 与 `scripts/`。
3. **双击启动**：打开 `Vellum.exe` 即可进入桌面工作空间。点击左上角库名可查看当前笔记目录在磁盘上的真实位置，或切换到任意本地文件夹。

---

## 2. 一段真实任务了解 Vellum

所有视图都直接读写同一份本地 Markdown 文件，不把你的资料锁进私有数据库：

1. **新建项目页**：按 `Alt+N`（或点左侧「新建」），选择「项目计划」模板创建 `产品发布计划.md`。
2. **写纪要与待办**：在富块编辑器中输入 `/` 插入待办清单、双栏或折叠块，记录会议结论与负责人。
3. **建立双链**：选中正文中的方案名称按 `Ctrl+Shift+K`（或输入 `[[`）链接到 `架构方案.md`，右侧「页面关联」实时展示反向引用与局部关联图。
4. **用看板推进度**：在多维数据库视图将任务卡片从「进行中」拖到「已完成」，卡片本身就是磁盘上一篇带 YAML 属性头的标准 `.md` 笔记。
5. **外部编辑器协同**：点击编辑器左下角路径在资源管理器定位该 `.md` 文件，用 VS Code / Obsidian / 记事本补充一段文字并保存——回到 Vellum 即自动刷新；若两边同时修改同一段，Vellum 会弹出双栏对比保护两份内容，绝不静默覆盖。

```mermaid
flowchart LR
  Vault["本地笔记库目录 (.md / assets / _database.json)"]
  Core["Rust 核心与派生索引 (vellum-core / db / index / converter)"]
  Desktop["桌面端 Vellum.exe (Tauri v2 WebView2)"]
  Web["独立本地 Web vellum-server.exe (127.0.0.1:3847)"]
  Mcp["AI 编程客户端 MCP (vellum-mcp.exe / HTTP /mcp)"]

  Vault <--> Core
  Core <--> Desktop
  Core <--> Web
  Core <--> Mcp
```

---

## 3. 核心能力与可选模块边界

| 模块 | 默认状态 | 说明 |
| --- | --- | --- |
| **双模块编辑与本地双链** | 核心常驻 | TipTap 所见即所得富块 ↔ CodeMirror 6 Markdown 源码即时往返；支持分栏、表格、KaTeX 公式、Mermaid、`[[双链]]`、`[[页面#^段落]]` 引用、JSON Canvas 白板与自动版本快照。 |
| **多维数据库与公式** | 核心常驻 | 兼容目录型 `_database.json` 与跨目录 `.base.json`；提供表格、看板、画廊、日历、列表 5 种视图、双向 `Relation`、`Rollup` 汇总与纯 Rust `Formula` 求值。 |
| **离线格式导入导出** | 核心常驻（Rust 原生） | 无需 Python 即可离线互转 `.md`、`.txt`、`.docx`、`.html`、`.csv`、`.json` 与文字型 `.pdf`。安装 Python 3.9+ 后自动解锁 `.xlsx`、`.pptx`、`.epub`、`.odt`、Notion `.zip` 导入及全库健康体检。 |
| **学习中心与思维导图** | 可选模块（可一键关闭） | 支持课程资料整理、出处溯源、30 分钟速复习与交互式知识导图。在「设置 → 核心与第三方插件」关闭后零界面打扰，工作空间保持纯粹通用体验。 |
| **AI 助手（官 Key / 中转站 / Ollama）** | 可选模块（默认未配密钥） | 支持 OpenAI 兼容协议（OneAPI / NewAPI / OpenRouter / DeepSeek）、Anthropic、Gemini 与本地 Ollama；密钥仅保存在系统应用配置目录，永不写入笔记库，未触发 AI 操作时零外部联网。 |
| **MCP 编程软件接口** | 可选本机接口 | 提供 `vellum-mcp.exe`（Stdio）与 `vellum-server.exe`（`127.0.0.1:3847/mcp`），支持 DeepSeek Harness、Qoder、WorkBuddy、Cursor、Claude Code、Codex、VS Code 等客户端在用户授权下检索或增量编辑本地笔记。 |

---

## 4. 数据位置与备份简表

详细迁移与恢复步骤请阅读 **[数据位置与备份恢复指南](docs/data-and-backup.md)**。

- **笔记与目录**：当前笔记库下的 `.md` 与子文件夹（文件夹笔记为 `<目录>/index.md`）——**唯一正文真相源**。
- **图片与附件**：`<笔记库>/assets/`。
- **多维数据库与白板**：`<目录>/_database.json`、`*.base.json`、`*.canvas`。
- **库内元数据与历史**：`<笔记库>/.vellum/`（其中 `index.sqlite*` 为可随时重建的派生全文索引；`history/`、`trash/`、`snippets/`、`themes/`、`plugins/`、`knowledge/`、`study/` 建议随库一同备份）。
- **本机应用配置与密钥**：`%APPDATA%\vellum\Vellum\config\ai_config.json`（不随笔记库同步，避免密钥外泄）；默认新建库位于 `%LOCALAPPDATA%\Vellum\VellumVault`（可通过 `VELLUM_VAULT` 或设置面板随时切换）。

---

## 5. 系统要求与从源码构建

### 运行要求（便携包用户）
- **操作系统**：Windows 10（1809+）或 Windows 11 x64。
- **运行库**：Microsoft Edge WebView2 Runtime（Windows 11 与新版 Windows 10 已内置）。
- **可选扩展**：Python 3.9+（仅 XLSX / PPTX / EPUB / ODT / Notion ZIP 扩展转换与全库体检需要）。

### 从源码构建与验证（贡献者）
准备 **PowerShell 7**、**Node.js 24 + npm**、**Rust 稳定版（MSVC 或 MinGW-w64 GCC + windres）**、**Edge / WebView2** 及可选 **Python 3.12 测试虚拟环境**。完整步骤见 **[首次运行与验证](docs/first-run.md)** 与 **[贡献指南](CONTRIBUTING.md)**：

```powershell
# 1. 启动独立演示副本（自动安装前端锁定依赖并构建，不改动示例原件）
.\scripts\start-vellum.ps1 -Mode desktop -Demo

# 2. 构建正式 Windows x64 便携发布包（--release --locked）并解压实测验包
.\scripts\build-release.ps1
.\scripts\verify-release.ps1
```

---

## 6. 已知限制

- **平台范围**：首版仅正式支持并验收 **Windows x64**；macOS / Linux 桌面打包、移动端与云同步尚未纳入支持范围。
- **单写者本地模型**：针对个人本机单用户设计；若通过云盘同步本地库目录，请避免两台设备同时并发编辑同一库。
- **本机服务信任边界**：`vellum-server.exe` 仅绑定 `127.0.0.1` 回环地址并提供同机源/令牌隔离，不提供多租户账号鉴权，**切勿将端口转发或暴露至公网**。
- **二进制未签名**：当前尚未接入商业 Authenticode 代码签名证书，请始终通过官方校验和验证压缩包完整性。

---

## 7. 文档导航与许可证

- [更新日志 (CHANGELOG.md)](CHANGELOG.md)
- [首次运行与开发验收 (docs/first-run.md)](docs/first-run.md)
- [数据位置与备份恢复 (docs/data-and-backup.md)](docs/data-and-backup.md)
- [架构与开发说明 (docs/development.md)](docs/development.md)
- [贡献指南 (CONTRIBUTING.md)](CONTRIBUTING.md)
- [安全策略 (SECURITY.md)](SECURITY.md) · [隐私说明 (docs/privacy.md)](docs/privacy.md)
- [MIT 许可证 (LICENSE)](LICENSE) · [第三方组件许可声明 (THIRD_PARTY_NOTICES.md)](THIRD_PARTY_NOTICES.md)

## 接入本机 Agent

打开设置 → MCP 连接，选择客户端和传输方式。建议先用 Stdio，确认笔记库路径后复制配置。详见[客户端接入说明](docs/mcp-clients.md)。

## 页内查找与替换

在笔记里按 Ctrl+F 查找或 Ctrl+H 替换，也可以通过「更多页面操作 → 查找与替换」打开。Enter 跳到下一处，Shift+Enter 返回上一处。关闭查找栏后按 Ctrl+Z 可撤销一次批量替换。

查找按字面匹配，不使用正则表达式。富块模式按段落内的连续文字查找，替换文字沿用匹配起点的格式。源码模式搜索整篇文件，包含 YAML 属性和标记。留空替换内容会删除匹配文字。
