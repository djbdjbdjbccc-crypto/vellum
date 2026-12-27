# 贡献指南 (Contributing to Vellum)

感谢你关注并参与 Vellum 的开发！Vellum 致力于成为一款**本地优先、轻量高效**的 Notion × Obsidian 通用工作空间。在提交 Issue 或 Pull Request 前，请先阅读以下约定。

---

## 1. 产品与工程边界

1. **通用工作空间优先**：核心体验围绕「块编辑 + 嵌套页面 + 多维数据库」与「本地 Markdown 文件自主权 + 双链/反链 + 外部编辑兼容」协同演进。学习中心、AI 助手、Python 侧车与 MCP 均保持为**按需启用的可选模块**——关闭这些模块后，用户仍能无阻碍地写作、管理项目与检索知识库。
2. **本地文件即真相源**：笔记正文必须以标准可读的本地 Markdown 为准。涉及富块与源码转换的修改，**必须补充双向往返（Roundtrip）测试**；遇到外部并发编辑或无法可靠转换的内容时，必须保护原文并提供源码或对比恢复，禁止静默覆盖。
3. **保护真实数据与隐私**：
   - 所有开发调试和自动化测试**必须**在 `target/` 或系统临时目录的合成样本库中运行（使用 `.\scripts\start-vellum.ps1 -Demo` 或测试套件自带的临时库）；
   - **严禁**在测试中读取开发者本机真实笔记、真实 API 密钥（测试统一通过 `VELLUM_AI_CONFIG` 指向临时文件并使用回环模拟服务）或直接改写本机 IDE 的 MCP 配置（测试脚本必须指定临时 `-ConfigPath` 或 `-DryRun`）。
4. **审慎引入依赖**：默认不新增运行时依赖。确有不可替代的理由需要引入新包时，请在 PR 中说明许可证（仅限与 MIT 兼容的宽松许可）、构建体积影响及常驻内存变化。

---

## 2. 环境准备与标准构建顺序

详细目录结构见 [docs/development.md](docs/development.md)，首次运行步骤见 [docs/first-run.md](docs/first-run.md)。

### 已验证工具链（Windows x64）
- **PowerShell 7+**（不在 `PATH` 时可设置 `$env:VELLUM_PWSH`）
- **Node.js 24 LTS** 与 **npm 11+**
- **Rust 稳定版**（MSVC 工具链需 VS C++ Build Tools + Windows SDK；GNU 工具链需 MinGW-w64 GCC + `windres`）
- **Microsoft Edge** 与 **WebView2 Runtime**（用于桌面运行及 Playwright 回归）
- **Python 3.12 虚拟环境**（可选，用于运行 `tools/` 侧车单测及生成学习/导入合成样本：`python -m pip install -r tests/requirements.txt`）

### 构建与最低必跑检查
前端资源会嵌入桌面二进制，因此**前端构建必须先于 Rust 桌面构建**：

```powershell
# 清空可能干扰锁版本的全局 NODE_PATH
Remove-Item Env:NODE_PATH -ErrorAction SilentlyContinue

npm ci
npm test
npm run build

$env:CARGO_TARGET_DIR = node scripts/cargo-target.cjs
node scripts/check-version.cjs
cargo test --workspace --locked
cargo build --workspace --bins --locked

# 若已准备隔离 Python 测试环境：
& $env:PYTHON -m unittest discover -s tools -v

# 启动、MCP 与浏览器全量回归
npm run test:startup -- --desktop
node tests/mcp-stdio.cjs
node tests/mcp-http.cjs
npm run test:workspace
```

---

## 3. 提交 Issue 与 Pull Request

- **报告缺陷（Bug Report）**：请使用 Issue 模板提供 Vellum 版本号、Windows 版本、运行入口（桌面 / 独立 Web / MCP）、**脱敏后的最小合成复现样本**与预期结果。请勿上传包含个人笔记、本机用户名绝对路径或令牌的原始日志。
- **提交代码（Pull Request）**：
  - 保持变更聚焦、易于审阅；
  - 涉及界面或交互改动时，请在 **常规宽屏（1440 px+）**、**窄窗口（900 px / 390 px）**、**纯键盘操作**、**系统减少动态效果（`prefers-reduced-motion: reduce`）** 及 **关闭学习中心后** 分别验证；
  - 切勿修改 `Cargo.lock` 或 `package-lock.json` 中无关第三方包的版本，切勿提交 `target/`、`dist/`、`.vellum/`、`node_modules/` 或任何本机配置文件（提交前可运行 `node scripts/stage-source.cjs` 自查公开文件范围）。
