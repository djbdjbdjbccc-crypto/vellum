# 首次运行与验证 · Windows x64

下载便携版只需完整解压后打开 Vellum.exe，保留随包文件并安装 WebView2。以下步骤供从源码运行的开发者使用。首次试用请用演示副本或备份过的测试库。

## 1. 从源码打开工作空间

准备 PowerShell 7、Node.js 24 与 npm、Rust 稳定工具链及对应的 Windows 编译工具、WebView2。MSVC 需要 Visual Studio C++ 构建工具和 Windows SDK，GNU 工具链需要 MinGW 的 GCC 与 windres。终端切到仓库根目录。每次只运行一个示例，Web 与开发模式用 Ctrl+C 停止。

```powershell
.\scripts\start-vellum.ps1 -Mode desktop -Demo
.\scripts\start-vellum.ps1 -Mode web -Demo
.\scripts\start-vellum.ps1 -Mode dev -Demo -Port 4189
```

- `-Demo` 将审核清单内的示例复制到 `target/demo-<随机标识>`。这个目录可能随构建缓存被清理，正式内容请保存在独立的库中。使用 `-Vault 'D:\Notes'` 可明确指定库，不能同时使用 -Demo。
- 不指定时依次使用 VELLUM_VAULT、已有的本地应用数据目录 Vellum/VellumVault、已有的文档目录 VellumVault。首次使用在本地应用数据目录创建。打开已有库会写入元数据，先用副本试用。
- 首次缺少前端工具时脚本运行 npm ci，再构建前端和 Rust。切换版本或更新锁文件后请手动执行 npm ci。该命令会重新安装项目 node_modules。锁定依赖首次下载需要访问 npm 和 crates.io。缓存齐全后用 -Offline。已有当前构建时可用 -SkipBuild，改过源码请重新构建。
- Web 访问 127.0.0.1 的 3847 端口，开发模式访问 1420，API 使用 -Port 指定的端口。冲突时停止占用服务或改端口。-NoBrowser 保持服务运行但不打开页面，-Check 验证服务响应后退出。严格令牌模式留给已配置凭据的客户端。
- 本地 Web 主推文件选择。桌面可输入路径。DOCX、MD、TXT、HTML、CSV、JSON、文字型 PDF 导入无需 Python。扩展转换和体检请先准备可用的 Python 3。测试用的 PYTHON 变量只控制样本生成器。

## 2. 配置和还原 MCP

先打开笔记库，再在项目根目录或便携包目录执行。示例只预览，不写配置。Stdio 使用给定路径。HTTP 使用运行中的服务所选的库，设置 VELLUM_PORT 与服务端口一致后再预览。不要将本机接口暴露到公网。

```powershell
.\scripts\install-mcp.ps1 -Client cursor -Vault 'D:\Notes' -DryRun
```

核实目标文件、库和程序路径后才移除 -DryRun。已有配置将备份为同路径加 .bak，下一次写入可能更新该备份。恢复前关闭客户端，另外保存现配置，核对备份后将其复制回原路径。新建配置没有旧备份。

## 3. 开发验收

浏览器回归还需要 Edge，测试样本用 Python 3.12。若本机没有 py 启动器，请直接用 Python 3.12 的完整路径创建虚拟环境。请勿在真实笔记库中进行写入测试。

```powershell
npm ci
npm run build
$env:CARGO_TARGET_DIR = node scripts/cargo-target.cjs
cargo build --workspace --bins --locked
py -3.12 -m venv .venv
$env:PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
& $env:PYTHON -m pip install -r tests/requirements.txt
& $env:PYTHON -m unittest discover -s tools -v
cargo test --workspace --locked
npm test
npm run test:startup
npm run test:startup -- --desktop
node tests/mcp-stdio.cjs
node tests/mcp-http.cjs
npm run test:workspace
node tests/workspace.cjs --desktop --import
```

启动专项需要 3847 和 1420 空闲，其他隔离测试端口由操作系统分配。PowerShell 7 不在 PATH 时可指定 VELLUM_PWSH。Windows 构建路径含中文时，脚本会为当前源码副本选择独立的临时编译缓存，以兼容 MinGW。若临时目录同样含中文，请把 CARGO_TARGET_DIR 设为可写的纯英文绝对路径。正式 `--release --locked` 构建与解压验包请运行 `.\scripts\build-release.ps1` 与 `.\scripts\verify-release.ps1`。请将 ZIP、同名 .zip.sha256 校验文件和 -manifest.json 逐文件清单保存在同一目录。

## 4. 生成可审查的源码副本

在原项目运行 `node scripts/stage-source.cjs`。脚本只在新建的 target 子目录初始化本地 Git 并暂存候选文件，不提交、不设置远端、不上传。不会复制 .cargo 本机配置、示例库索引、导出、插件与自定义样式。请将副本移到项目外再作独立机器验证，避免继承父目录配置。

在副本运行 `git ls-files`、`git diff --cached --stat`、`git diff --cached`，构建后用 `git status --short` 区分原暂存文件和新增改动。脚本负责筛选路径，公开前仍要人工检查内容、许可和隐私。后续增加目录或新文件类型时同步更新允许清单。

### 发布验收与性能复测

先构建 Windows x64 便携包，再用 PowerShell 7 运行以下命令。验收会在独立目录使用合成笔记，不需要提供个人资料。

```powershell
.\scripts\verify-release.ps1
node tests/release-guards.cjs
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$package = "target/release-pkg/Vellum-$version-windows-x64"
node tests/workspace-suite.cjs --bin-dir $package
node tests/vault-performance.cjs --bin-dir $package --out target/performance.json
node tests/vault-performance.cjs --bin-dir $package --memory-only --memory-rounds 5 --idle-after-switches --out target/switching.json
node tests/vault-performance.cjs --bin-dir $package --long-notes --out target/index-memory.json
```

常规性能测试在 10、510、5,010 篇笔记上各冷启动 7 次，并统计到编辑器接受输入的中位数。切库专项每轮切换 20 次，在同一库静置 15 秒后重新采样，统计范围含 WebView2，不手动触发垃圾回收。长文档专项在示例库之外额外写入 1,024 篇各含 64 KiB 正文的合成笔记，记录独立服务进程在建索引和读取目录期间的峰值。内存数字以 MiB 为单位，Windows 进程树的工作集可能重复计入共享内存。

若需指定临时构建位置，可将 VELLUM_BUILD_ROOT 设为可写的纯英文、无空格目录。正式源码验收副本可使用单独的 CARGO_TARGET_DIR。验包脚本要求 ZIP、SHA-256 校验文件和逐文件清单同时存在。
