# 架构与开发指南 (Development Guide)

本文档面向希望阅读源码、定位问题或扩展功能的开发者，说明 Vellum 的目录职责、构建机制与测试体系。

---

## 1. 仓库目录地图

```text
.
├── Cargo.toml / Cargo.lock       # Rust Workspace 根配置与依赖锁（8 个工作区成员）
├── package.json / package-lock.json # 前端与 Playwright 测试依赖锁（保持 private: true）
├── crates/
│   ├── vellum-core/              # 本地 Vault 文件读写、YAML 头解析、双链重构、乐观并发合并与回收站
│   ├── vellum-index/             # SQLite FTS5（含 CJK 分词）派生索引、反链/未链接提及、图谱与 notify 监听
│   ├── vellum-db/                # 多维数据库（_database.json / .base.json）、双向 Relation、Rollup 与公式引擎
│   ├── vellum-converter/         # 纯 Rust 离线格式互转（MD / TXT / DOCX / HTML / CSV / JSON / 文字型 PDF）
│   ├── vellum-sync/              # 去重版本快照 Diff/回滚与原生 Git CLI 同步封装
│   ├── vellum-ai/                # 多协议 AI 提供商/中转站客户端、密钥脱敏与系统配置目录存储
│   └── vellum-mcp/               # MCP Server 核心（Stdio 二进制 vellum-mcp 与 HTTP 共享协议处理器）
├── src-tauri/
│   ├── src/main.rs               # 桌面端入口 vellum-desktop（Release 下启用 windows_subsystem = "windows"）
│   ├── src/bin/vellum_server.rs  # 独立本地 Web + HTTP API + MCP Streamable HTTP 服务入口
│   ├── src/service.rs            # 桌面 IPC 与本地 HTTP 共用的应用服务层及 Python 侧车探测/调用
│   ├── src/server.rs             # Axum 本机回环路由、CSP/CORS/令牌安全守卫与随包 dist 静态资源定位
│   ├── build.rs                  # Tauri 构建脚本（含带空格路径兼容与单一合并 Windows 清单处理）
│   └── tauri.conf.json           # 窗口、图标、资源映射与桌面端 CSP 安全策略
├── src/
│   ├── App.tsx                   # 根布局、分屏面板与按需懒加载路由（数据库/图谱/白板/设置/转换器等）
│   ├── components/editor/        # TipTap 富块与 CodeMirror 6 源码双模编辑器、附件、分栏、实时公式/图表块
│   ├── components/database/      # 表格/看板/画廊/日历/列表 5 视图与 Side/Center Peek
│   ├── components/sidebar/       # 文件树、右键新建、大纲、反链面板、局部图谱与 AI 问答检查器
│   ├── components/motion/        # 基于 LazyMotion 的零侵入微交互原语（自动适配减少动态效果）
│   ├── lib/markdownCodec.ts      # 富块 HTML/JSON 与本地 Markdown 双向无损往返编解码器
│   └── lib/drafts.ts             # 分库分页草稿会话、自动保存与冲突对比恢复状态机
├── tools/
│   ├── vellum_py_bridge.py       # 纯 Python 3 标准库可选侧车（XLSX/PPTX/EPUB/ODT/Notion ZIP 与健康体检）
│   └── test_vellum_py_bridge.py  # Python 侧车安全边界与功能单测
├── scripts/
│   ├── start-vellum.ps1          # 源码一键启动脚本（desktop / web / dev，支持 -Demo 临时副本）
│   ├── build-release.ps1         # 正式 --release --locked 打包、PE 子系统核验与 SHA-256 清单生成
│   ├── collect-licenses.cjs      # 收集锁定版本的第三方许可并复制对应的 Windows x64 加载器
│   ├── verify-release.ps1        # 实际解压便携包（含中文空格路径）并对包内程序执行端到端验包
│   ├── check-version.cjs         # Vellum 跨清单、锁文件、Git 标签与 EXE 版本一致性检查
│   ├── cargo-target.cjs          # Windows 非 ASCII 路径下自动分配纯英文编译缓存（兼容 MinGW dlltool）
│   ├── stage-source.cjs          # 仅复制允许清单内的文件，暂存后仍需检查内容与权属
│   └── install-mcp.ps1           # AI 客户端 MCP 配置预览（-DryRun）与自动备份合并脚本
└── tests/                        # 前端编解码单测（*.test.mjs）与 Playwright 端到端回归套件（*.cjs）
```

---

## 2. 关键构建机制说明

1. **中文与空格路径兼容**：
   - 如果编译输出路径包含非 ASCII 字符，MinGW 的 `dlltool.exe` 可能失败。`scripts/cargo-target.cjs` 会优先在 `VELLUM_BUILD_ROOT` 下创建按源码路径区分的编译缓存，其次尝试同盘的 `vellum-build`、可写的上级目录和系统临时目录。运行 `node scripts/cargo-target.cjs` 可以查看实际位置。
   - MinGW `windres.exe` 在含空格的 `OUT_DIR` 下可能解析参数异常，`src-tauri/build.rs` 与 `crates/vellum-mcp/build.rs` 会自动中转至无空格临时输出目录后再同步回 `OUT_DIR`。
2. **本机路径保护**。正式构建用 Rust 的 `--remap-path-prefix` 将用户目录、Cargo 缓存与项目路径映射到通用路径。打包时和解压后，`scripts/check-version.cjs` 都会扫描三款 EXE，发现本机目录或默认 Cargo 注册表源码路径时停止。公开前仍须单独核对源码和要上传的附件。
3. **Windows 单一应用清单（Manifest）**：
   - `src-tauri/build.rs` 显式注入包含 `Common-Controls 6.0.0.0`、`longPathAware`、`UTF-8 activeCodePage` 与 `asInvoker` 的统一清单，并在 GNU 工具链下覆盖默认 `default-manifest.o`，确保链接零 `.rsrc` 冲突警告且图标、版本信息与清单完整。
4. **重型前端模块按需分块**：
   - `GraphView`、`DatabaseView`、`CanvasView`、`SettingsModal`、`ConverterModal`、`TasksView`、`TrashModal`、`Knowledge`、`StudyHub`、`RichPreviewWidgets`（KaTeX / Mermaid）及 `motion` `domMax` 均采用动态导入。请勿在首屏常驻组件中新增对上述模块的顶层静态 `import`。

---

## 3. 测试与性能基准命令速查

所有测试脚本均通过 `tests/resolve-binaries.cjs` 解析待测二进制：
- 默认测试 `<CARGO_TARGET_DIR>/debug/`；
- 传入 `--release` 测试 `<CARGO_TARGET_DIR>/release/`；
- 传入 `--bin-dir <解压目录>`（或环境变量 `VELLUM_TEST_BIN_DIR`）直接测试任意解压后的候选发布包，若指定路径不存在会立即报错退出，不会静默回退到旧构建。

```powershell
# 1. 解压实际 Release 压缩包并执行完整验包
.\scripts\verify-release.ps1

# 2. 针对指定解压目录跑窄屏 + 减少动态效果 + 先关闭学习中心的专项回归
node tests/workspace.cjs --bin-dir D:\Tmp\Extracted --isolation --narrow --reduce --after-study
node tests/workspace.cjs --bin-dir D:\Tmp\Extracted --polish --narrow --reduce --after-study
node tests/workspace.cjs --bin-dir D:\Tmp\Extracted --import --narrow --reduce --after-study

# 加上 --desktop 在 WebView2 中复跑。两端都会核对窗口宽度和减少动效设置。
node tests/workspace.cjs --bin-dir D:\Tmp\Extracted --desktop --isolation --narrow --reduce --after-study

# 3. 运行小库 / 500 篇 / 5000 篇合成库与进程树内存基准测试
node tests/vault-performance.cjs --release
```

完整的验包、100 次切库与长文档内存测试见[首次运行与验证](first-run.md#发布验收与性能复测)。
