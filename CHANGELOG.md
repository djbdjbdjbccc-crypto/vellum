# Changelog

本文件记录 Vellum 的公开发布及前置工程迭代记录。

## v0.2.3 — 工作区恢复与标签导航

- 各笔记库分别记住打开的文件标签、排列、固定状态、分屏和当前页面。再次进入时跳过已失效的文件。
- 富块和源码分别记住选区和阅读位置。从搜索、双链和大纲跳转时优先定位目标。
- 用标签栏箭头、Alt+← / Alt+→ 或鼠标侧键浏览本分屏的文件访问记录。右键或「…」可固定、移动、关闭其他或右侧标签，以及重新打开已关闭的文件。桌面版支持 Ctrl+Shift+T。
- 关闭前检查笔记保存结果。遇到写入失败或冲突时保留标签。标签和阅读位置缓存在本机，详见数据与备份指南。

## v0.2.2 — 页内查找与替换

- 从「更多页面操作」打开查找与替换。Ctrl+F 查找，Ctrl+H 展开替换，Enter 和 Shift+Enter 跳转，Esc 返回编辑。
- 富块模式匹配正文中的连续文本。源码模式包含 Markdown 标记和页面属性。支持区分大小写、选中文字直接查找、逐项替换和批量撤销。
- 批量修改多处前显示数量并确认。等待确认时如内容已更新，则中止替换。

## v0.2.1 — 本地 MCP 客户端接入

- 设置 → MCP 连接新增 DeepSeek Harness、Qoder 和 WorkBuddy。按客户端生成 Stdio 和 Streamable HTTP 两种配置，可复制 DeepSeek Harness 的独立字段或 Cordis YAML。
- 随包脚本支持三个新客户端的预览。Qoder 和 WorkBuddy 仅在明确指定 JSON 路径时才合并，DeepSeek Harness 使用手动配置，避免覆盖已有插件列表。

## v0.2.0 — 首次公开发布 (Windows x64)

- **首次开源发布**：以 MIT 许可证公开发布 Vellum Windows x64 便携版（桌面端 `Vellum.exe`、独立本地 Web 服务 `vellum-server.exe`、MCP 服务 `vellum-mcp.exe`）与完整源码，随包提供 `SHA256SUMS`、逐文件清单与完整 `THIRD_PARTY_LICENSES.txt`。
- **核心通用工作空间**：同一份本地 Markdown 文件夹同时支持 Notion 式富块编辑、嵌套页面、模板、多维数据库（表格/看板/画廊/日历/列表、双向关联、Rollup 与 Rust 公式）与 Obsidian 式双链、段落引用、关系图谱、白板、外部编辑实时同步及并发冲突双栏保护。
- **开箱即用与本地安全**：离线、无账号、无 AI 密钥、无 Python 时核心编辑与原生格式互转可用；启用桌面与 Web Content-Security-Policy、本地回环防 DNS 重绑定/跨端口隔离、路径沙箱与 AI 密钥脱敏保护；学习中心、AI 助手与 MCP 均保持按需可选。

## v0.1.20 — 大库启动、切库资源与发布检查

- 桌面窗口与浏览器标签统一显示 Vellum。
- 大批量读取笔记与目录预览时最多使用 8 个并行工作线程，维持原有顺序及单篇路径校验。目录只解析 YAML 文件头。索引按篇写入同一事务，发布前重新核对双链，无需同时在内存中保留全库正文。
- 切换知识库只拉取一次目录与标签。侧栏按需加载行操作，图谱在布局稳定或打开设置后暂停绘制。
- 关闭 AI 助手时同步关闭问答与行内工具，取消流式输出并隐藏命令面板入口。图片说明取消时同步恢复编辑器焦点。
- Windows 下保存笔记和课程清单时，如文件被短暂占用，最多等待 310 毫秒再试。每次替换前都会核对原文，遇到外部修改立即停止。
- CI 和发布流程逐条检查退出码。独立 Web 测试使用候选包资源。发布包增加第三方许可原文，验包时强制逐文件检查。浏览器测试由系统分配空闲端口。
- 正式构建会替换 Rust 诊断信息中的本机路径，并在打包和验包时检查三款 EXE，避免随程序分发构建者的用户名。

## v0.1.19 — 开源前安全自查与 5 项边界加固补丁

- **笔记路径沙箱收紧**：`Vault::resolve_rel` 统一复用 `checked_target` 校验，拦截符号链接/目录联接逃逸、`.` 开头隐藏目录（`.git` / `.vellum`）与 Windows NTFS 备用数据流（`:`）；`Vault::read_note` 强制校验 `.md` 扩展名。
- **Notion ZIP 导入防炸弹**：`tools/vellum_py_bridge.py` 的递归 ZIP 解压增加最大嵌套深度（`3` 层）、单文件解压上限（`32 MiB`）、累计解压上限（`128 MiB`）与文件总数上限（`5000`），按块读取不轻信 ZIP 头部声明体积。
- **公式兜底渲染消除原始 HTML 注入**：`MathBlockView` 在 KaTeX 抛出异常时直接返回 React `<code>{tex}</code>` 节点，不再向 `dangerouslySetInnerHTML` 拼接未转义文本。
- **Git 远程地址校验**：`GitSync::init` 校验并限定远程地址协议为 `https://`、`http://`、`ssh://` 或 `git@`，拒绝 `-` 开头及控制字符/空白注入，调用 `git remote add origin -- <url>`。
- **生产版收口 `:1420` 开发端口放行**：`src-tauri/src/server.rs` 仅在 debug 构建或显式设置 `VELLUM_ALLOW_DEV_ORIGIN=1`（如 `scripts/start-vellum.ps1 -Mode dev`）时放行 `:1420` 跨域来源，正式 Release 便携包默认拒绝跨端口 `:1420` 访问。

## v0.1.18 — 首次开源前冻结与双路径发布彩排

- **功能冻结、公开文件边界审计与可选模块开关对齐**：冻结 `v0.2.0` 首版功能范围，不新增运行时依赖；在「设置 → 核心与第三方插件」补齐 `study_hub`（学习中心）按需开关，关闭后自动收起已打开的学习中心标签并隐藏侧栏入口，与 `README.md` 及产品方向完全一致；复核独立暂存源码仓库（`scripts/stage-source.cjs`）的文件清单、许可证与文档链接完整性，确认不含本机配置、缓存、密钥或个人路径。
- **双路径非公开演练（源码冷构建 & 干净便携解压包）**：
  - **路径 A（贡献者源码视角）**：将干净暂存源码移至项目外含中文与空格的独立目录，修复源码目录本身含中文字符时 MinGW `windres` 读取 `resource.rc` 内 UTF-8 图标路径报 `Invalid argument` 的构建问题（构建期将 `icon.ico` 暂存至纯 ASCII `OUT_DIR`），验证首次完整构建与缓存后 `--offline` 离线构建，确认构建后 `git status --short` 零污染、不改写示例库。
  - **路径 B（普通用户便携包视角）**：将 `Vellum-0.1.18-windows-x64.zip` 校验 SHA-256 后解压至外部含中文与空格的目录，在离线、无账号、无 AI 密钥、无 Python 环境下，以及关闭学习中心、纯键盘、900 px 窄屏和减少动效条件下，完成「新建产品发布计划 → 会议纪要与待办 → 双链方案页与按需图谱 → 看板推进度 → 全局任务回写 → 插入与撤销 → 外部编辑器修改与并发冲突双栏保护」全链路实测并核对磁盘 `.md` / `_database.json` 原文。
- **升级、元数据备份恢复与旧版回退验证**：新增自动化彩排验收脚本 `tests/rehearsal.cjs`，验证旧版兼容合成库升级到 `v0.1.18`、备份恢复后由历史旧版二进制无损重新打开，同步修正 `docs/first-run.md` 正式构建与验包脚本说明。

## v0.1.17 — Release 构建、图谱按需加载与开源文档治理

- **真正的 `--release --locked` 构建与验包流水线（17-01 / 17-02 / 17-05）**：
  - 新增 `scripts/build-release.ps1` 与 `scripts/verify-release.ps1`，产出 `Vellum-0.1.17-windows-x64.zip`、`.sha256` 校验文件及逐文件 SHA-256 JSON 清单，解压至含中文与空格的临时目录后直接对包内二进制运行桌面、独立 Web 与 MCP 实测。
  - 根因修复 MinGW 链接器 `.rsrc merge failure: multiple non-default manifests` 警告：`src-tauri/build.rs` 合并单一 Windows 应用清单（`Common-Controls 6.0.0.0` + `longPathAware` + `UTF-8 activeCodePage` + `asInvoker` + Windows 10/11 兼容声明），并在 GNU 工具链下通过 `-B` 空 `default-manifest.o` 消除重复清单注入；`vellum-mcp.exe` 同步嵌入 `0.1.17` PE 版本信息与应用图标；核验 `Vellum.exe` 为 `WINDOWS_GUI` 无控制台子系统且已剥离 `.debug_info`。
  - 新增 `scripts/check-version.cjs` 严格核对 `Cargo.toml`、`Cargo.lock` 的 8 个 Vellum 成员、`package.json`（保留 `private: true`）、`package-lock.json` 根包、`src-tauri/tauri.conf.json`、可选 Git 标签及三款 EXE 的 PE `VersionInfo`。
  - 新增 `tests/resolve-binaries.cjs`，所有自动化测试统一支持 `--bin`、`--bin-dir`、`VELLUM_TEST_BIN_DIR`、`--release` 与 `--preview`，指定程序不存在时立即失败。
- **图谱按需分块与大库性能/内存基线（17-03 / 17-04）**：
  - 移除 `RightInspector.tsx` 对 `GraphView` 的静态导入，统一复用 `React.lazy` 按需加载，独立拆出 `GraphView-*.js` 异步 chunk，首屏不再加载图谱模块。
  - 升级 `tests/vault-performance.cjs`，支持小库、+500 篇与 +5000 篇同源合成库 7 次测量取中位数（启动到可输入、打开、搜索、保存、数据库表格/看板）以及空闲 60 秒和连续切库 20 次后的完整进程树（含 WebView2）内存记录。
- **开源首页、协作模板、CI 与许可证梳理**：
  - 重构 `README.md` 首页并将历史版本日志迁入 `CHANGELOG.md`；新增 `LICENSE`（MIT 草案，署名待用户确认）、`THIRD_PARTY_NOTICES.md`、`CONTRIBUTING.md`、`SECURITY.md`、`docs/data-and-backup.md`、`docs/development.md`、`docs/privacy.md`、`.github/ISSUE_TEMPLATE/*`、`.github/PULL_REQUEST_TEMPLATE.md` 及最小权限 `.github/workflows/ci.yml` 与 `release.yml`（仅本地演练，未推送或发布）。
  - 更新 `scripts/stage-source.cjs` 允许清单纳入上述公开文档与工作流，继续排除一切本地缓存、虚拟环境、密钥与构建产物。

## v0.1.16 — 独立运行与数据保护

- **独立 Web 服务随包运行（16-01）**：便携包附带 `dist` 前端静态资源，`vellum-server.exe` 优先按程序所在目录加载资源，支持从任意工作目录启动，也可通过 `--web-dist` 或 `VELLUM_WEB_DIST` 显式指定；缺少 `dist/index.html` 时在首页返回 `503` 中文恢复指引，同时保持 `/api/*` 与 `/mcp` 在线。
- **Python 可选扩展先探测、单次执行（16-02）**：随包固定从程序目录 `tools/vellum_py_bridge.py` 加载桥接脚本；调用前先无副作用探测可用的 Python 3.9+ 解释器（跳过无运行时的 `py` 启动器占位），确认后对业务任务仅执行一次。设置页实时显示真实 Python 状态；无 Python 时基础编辑与 DOCX/MD/TXT/HTML/CSV/JSON/PDF 原生转换照常可用。
- **桌面端 CSP 与构建配置收口（16-03）**：移除仓库级 `.cargo/config.toml`（`check-revoke = false`）；启用 Tauri 桌面与独立 Web 的 Content-Security-Policy，阻断 WebView 外部网络直连，同时兼容 IPC、KaTeX 公式、Mermaid、`blob:` 附件、主题/CSS 片段与本地插件。
- **数据保护与跨库流式隔离（16-04 / 16-05）**：AI 问答支持手动「停止生成」并在切库时自动中断旧流；新增 `VELLUM_AI_CONFIG` 测试配置隔离及密钥保留/替换/清除/地址绑定单测；补齐 `A → B → A` 切库、旧库迟到报错抑制、写盘失败后重载恢复草稿及文件夹回收站恢复同名冲突回归测试。

## v0.1.15 — 启动、选库与文件导入收口

- 新增 `.gitignore`、`scripts/stage-source.cjs` 与 `scripts/copy-sample.cjs`，建立干净源码审阅暂存流程，保护原示例库不被本地索引或导出污染。
- `scripts/start-vellum.ps1` 支持 `-Demo`、`-Vault`、`-Offline`、`-Check`、`-NoBrowser`、`-SkipBuild`，并由 `scripts/cargo-target.cjs` 兼容含中文路径的 Windows MinGW 构建；`vite.config.ts` 同步读取 `VELLUM_PORT`。
- `crates/vellum-core/src/vault_location.rs` 统一桌面端、Web 服务与 MCP 的选库优先级；`ConverterModal.tsx` 区分 Web 文件选择与桌面路径导入，写清各格式保留与限制；锁定 Playwright 1.62.1 开发依赖与 `tests/requirements.txt`。

## v0.1.14 — 知识库隔离与 Markdown 保存修复

- 切换知识库后可直接重新体检，旧库迟到的结果与错误不会覆盖当前报告。
- 全局任务和富块编辑器识别不同长度的反引号、波浪线代码围栏，避免代码示例中的复选框被误判为待办任务；修复多次保存时嵌套数据库块缩进递增问题。
- 文件夹移至回收站后精确清理其下收藏并保留同名前缀兄弟文件；修复重命名弹窗向外拖选误关闭及系统减少动态效果下的位置弹窗过渡。

## v0.1.13 — 隔离、安全封锁与微交互收口

- 本地 HTTP 服务移除宽松 CORS，按路由严格校验 Loopback `Host`、`Origin`、`Sec-Fetch-Site`、`Referer`、`Content-Type` 与每进程随机 `X-Vellum-Token` 会话握手，并支持 `VELLUM_API_TOKEN` 严格令牌锁定模式；SVG 与未知附件响应附加 `Content-Security-Policy: sandbox`。
- 收藏夹与自定义主题按知识库根目录分库隔离，切库时清空动态 CSS、外部插件与右侧栏缓存；AI 密钥回读全程脱敏，导出与导入严格限制在当前 Vault 路径沙箱内。

## v0.1.12 — 稳固与交互打磨

- 全站移除浏览器 `window.prompt` / `window.confirm`，统一为双主题键盘友好的原生 `<dialog>`；`/database` 斜杠命令改为列出当前库真实多维数据库与 Bases 视图；全局任务页支持直接勾选回写本地 Markdown；Windows「在文件夹中显示」兼容空格、中文、逗号与 UNC 路径。

## v0.1.11 — 日常写作、快捷操作与 MCP

- 支持侧栏空白处与节点右键新建、透明展示保存路径、672 px 舒适阅读版心、40vh 文末留白、分屏标签滚动位置记忆、最近 5 篇笔记起始页及 `Ctrl+/` 快捷键速查表。
- MCP Server 支持 `2025-06-18` / `2025-03-26` / `2024-11-05` 三版协议协商、17 个工具（9 个只读）与主流 AI 客户端配置预览脚本 `scripts/install-mcp.ps1 -DryRun`。

## v0.1.10 — 动态 UI 与微交互

- 引入 `motion@12.43.0`（`LazyMotion` 异步加载 `domMax`），实现命令面板与检查器滑动高亮、自适应浮动工具栏、看板拖放描边、思维导图平滑定位与弹窗退场过渡，完整遵循 `prefers-reduced-motion: reduce`。

## v0.1.6 至 v0.1.9 — 多维数据库、双链段落引用、空库引导与阅读体验

- **v0.1.9**：富块正文字号（15/16/18/20 px）本地调节、滚动跟随大纲、块手柄拖拽落点指示、浅/深主题切换与「折页 V」应用图标。
- **v0.1.8**：空库快速引导、模板新建（空白页/会议纪要/项目计划）、普通笔记一键转为 `目录/index.md` 子页面层级与窄屏工具栏收纳。
- **v0.1.7**：`[[路径|别名]]` 与 `[[路径#^锚点|显示名]]` 段落级双链引用、反向链接与未链接提及转换、1–3 层局部关联图。
- **v0.1.6**：多维数据库双向 `Relation`、`Rollup` 汇总、纯 Rust `Formula` 公式引擎与 5 大视图（表格/看板/画廊/日历/列表）。

## v0.1.2 至 v0.1.5 — 块编辑、双模往返、知识导图与可选学习中心

- **v0.1.5**：双栏布局宽度拖拽与键盘微调、普通表格行列操作与 `<br>` 格内换行、`assets/` 本地附件（最大 32 MiB）及音视频/文件预览。
- **v0.1.4**：`Ctrl+Shift+F` 专注写作、`/` 与 `[[` 键盘补全、写盘失败重试与外部并发修改双栏对比合并。
- **v0.1.3**：基于本地标题与列表层级的交互式思维导图、联合知识网络及 Markdown/SVG/PNG 导出。
- **v0.1.2**：可选「学习中心」模块，支持本地解析课程资料、出处溯源与背诵/速复习流程。
