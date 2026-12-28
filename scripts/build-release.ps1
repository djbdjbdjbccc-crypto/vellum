param(
  [string]$OutDir = "",
  [string]$Tag = "",
  [switch]$SkipNpmCi,
  [switch]$Offline
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $Root
try {
  Remove-Item Env:NODE_PATH -ErrorAction SilentlyContinue

  # 1. Verify version consistency across Cargo.toml, Cargo.lock, package.json, package-lock.json, and tauri.conf.json
  $verArgs = @("scripts/check-version.cjs")
  if ($Tag) { $verArgs += @("--tag", $Tag) }
  & node @verArgs
  if ($LASTEXITCODE -ne 0) { throw "Version consistency check failed." }

  $PkgJson = Get-Content -Raw -Encoding UTF8 (Join-Path $Root "package.json") | ConvertFrom-Json
  $Version = [string]$PkgJson.version
  if ([string]::IsNullOrWhiteSpace($Version)) { throw "Empty version in package.json" }

  # 2. Frontend clean install & production build
  if (-not $SkipNpmCi) {
    Write-Host "==> Running npm ci..."
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $npmArgs = @("ci")
    if ($Offline) { $npmArgs += "--offline" }
    & npm @npmArgs
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($code -ne 0) { throw "npm ci failed with exit code $code" }
  }

  Write-Host "==> Building frontend production bundle (dist/)..."
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  & npm run build
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prevEap
  if ($code -ne 0) { throw "npm run build failed with exit code $code" }

  $DistIndex = Join-Path $Root "dist\index.html"
  if (-not (Test-Path -LiteralPath $DistIndex)) {
    throw "dist/index.html missing after npm run build"
  }

  # 3. Rust --release --locked build (preserving non-ASCII checkout compatibility via scripts/cargo-target.cjs)
  $CargoTarget = (& node scripts/cargo-target.cjs).Trim()
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($CargoTarget)) {
    throw "Failed resolving CARGO_TARGET_DIR via scripts/cargo-target.cjs"
  }
  $env:CARGO_TARGET_DIR = $CargoTarget
  New-Item -ItemType Directory -Force -Path (Join-Path $Root "target") | Out-Null
  $BuildLog = Join-Path $Root "target\build-release-$Version.log"

  $cargoArgs = @("build", "--workspace", "--bins", "--release", "--locked")
  if ($Offline) { $cargoArgs += "--offline" }

  Write-Host "==> Building Rust workspace release binaries (--release --locked)..."
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  # Panic locations and file!() can retain the builder's home even in stripped
  # binaries. Keep each mapping a single argument, including paths with spaces.
  $previousFlags = $env:CARGO_ENCODED_RUSTFLAGS
  try {
    $flags = @()
    if ($previousFlags) { $flags += $previousFlags }
    elseif ($env:RUSTFLAGS) { $flags += $env:RUSTFLAGS.Trim() -split '\s+' }
    $cargoHome = if ($env:CARGO_HOME) {
      [IO.Path]::GetFullPath($env:CARGO_HOME)
    } else { Join-Path $HOME ".cargo" }
    $flags += "--remap-path-prefix=$HOME=/build/home"
    $flags += "--remap-path-prefix=$cargoHome=/build/cargo"
    $flags += "--remap-path-prefix=$Root=/build/vellum"
    $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]31
    & cargo @cargoArgs 2>&1 | Tee-Object -FilePath $BuildLog
    $code = $LASTEXITCODE
  } finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $previousFlags
    $ErrorActionPreference = $prevEap
  }
  if ($code -ne 0) { throw "cargo build --release --locked failed with exit code $code" }

  if (Select-String -Path $BuildLog -Pattern "\.rsrc merge failure") {
    throw "Linker reported .rsrc merge failure (duplicate Windows manifests) in $BuildLog"
  }

  $ReleaseBinDir = Join-Path $CargoTarget "release"
  $SrcDesktop = Join-Path $ReleaseBinDir "vellum-desktop.exe"
  $SrcServer  = Join-Path $ReleaseBinDir "vellum-server.exe"
  $SrcMcp     = Join-Path $ReleaseBinDir "vellum-mcp.exe"

  foreach ($req in @($SrcDesktop, $SrcServer, $SrcMcp)) {
    if (-not (Test-Path -LiteralPath $req)) {
      throw "Expected release artifact not found: $req"
    }
  }

  # 4. Verify PE Subsystem (GUI no-console for desktop, CUI for server/mcp) & absence of debug sections
  function Get-PeInfo([string]$ExePath) {
    $bytes = [System.IO.File]::ReadAllBytes($ExePath)
    if ($bytes.Length -lt 512 -or $bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) {
      throw "Invalid MZ header: $ExePath"
    }
    $peOffset = [System.BitConverter]::ToInt32($bytes, 0x3C)
    if ([System.BitConverter]::ToUInt32($bytes, $peOffset) -ne 0x00004550) {
      throw "Invalid PE signature: $ExePath"
    }
    $numSections = [System.BitConverter]::ToUInt16($bytes, $peOffset + 6)
    $optHeaderSize = [System.BitConverter]::ToUInt16($bytes, $peOffset + 20)
    $optOffset = $peOffset + 24
    $subsystem = [System.BitConverter]::ToUInt16($bytes, $optOffset + 68)
    $secOffset = $optOffset + $optHeaderSize
    $sections = @()
    for ($i = 0; $i -lt $numSections; $i++) {
      $pos = $secOffset + ($i * 40)
      $nameBytes = $bytes[$pos..($pos + 7)] | Where-Object { $_ -ne 0 }
      $sections += [System.Text.Encoding]::ASCII.GetString($nameBytes)
    }
    return [pscustomobject]@{
      Subsystem = $subsystem
      Sections  = $sections
    }
  }

  $desktopPe = Get-PeInfo $SrcDesktop
  $serverPe  = Get-PeInfo $SrcServer
  $mcpPe     = Get-PeInfo $SrcMcp

  if ($desktopPe.Subsystem -ne 2) {
    throw "vellum-desktop.exe must use WINDOWS_GUI subsystem (2) for console-free startup, found $($desktopPe.Subsystem)"
  }
  if ($desktopPe.Sections -notcontains ".rsrc") {
    throw "vellum-desktop.exe is missing .rsrc Windows resource section (icon/version/manifest)"
  }
  if ($desktopPe.Sections -contains ".debug_info") {
    throw "vellum-desktop.exe contains unstripped .debug_info section; refusing to package debug binary as release"
  }
  if ($serverPe.Subsystem -ne 3 -or $mcpPe.Subsystem -ne 3) {
    throw "vellum-server.exe ($($serverPe.Subsystem)) and vellum-mcp.exe ($($mcpPe.Subsystem)) must use WINDOWS_CUI subsystem (3)"
  }

  # 5. Assemble clean portable directory
  $TargetOut = if ($OutDir) {
    if (-not (Test-Path -LiteralPath $OutDir)) {
      New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    }
    (Resolve-Path -LiteralPath $OutDir).Path
  } else {
    Join-Path $Root "target"
  }
  $PkgName = "Vellum-$Version-windows-x64"
  $StageRoot = Join-Path $TargetOut "release-pkg"
  $PkgDir = Join-Path $StageRoot $PkgName
  $ZipPath = Join-Path $TargetOut "$PkgName.zip"
  $ShaPath = Join-Path $TargetOut "$PkgName.zip.sha256"
  $ManifestPath = Join-Path $TargetOut "$PkgName-manifest.json"

  if (Test-Path -LiteralPath $PkgDir) { Remove-Item -Recurse -Force -LiteralPath $PkgDir }
  if (Test-Path -LiteralPath $ZipPath) { Remove-Item -Force -LiteralPath $ZipPath }

  New-Item -ItemType Directory -Force -Path $PkgDir, (Join-Path $PkgDir "scripts"), (Join-Path $PkgDir "tools") | Out-Null

  Copy-Item -LiteralPath $SrcDesktop -Destination (Join-Path $PkgDir "Vellum.exe")
  Copy-Item -LiteralPath $SrcServer  -Destination (Join-Path $PkgDir "vellum-server.exe")
  Copy-Item -LiteralPath $SrcMcp     -Destination (Join-Path $PkgDir "vellum-mcp.exe")
  Copy-Item -Recurse -LiteralPath (Join-Path $Root "dist") -Destination (Join-Path $PkgDir "dist")
  Copy-Item -LiteralPath (Join-Path $Root "tools\vellum_py_bridge.py") -Destination (Join-Path $PkgDir "tools\vellum_py_bridge.py")
  Copy-Item -LiteralPath (Join-Path $Root "scripts\install-mcp.ps1") -Destination (Join-Path $PkgDir "scripts\install-mcp.ps1")

  Copy-Item -LiteralPath (Join-Path $Root "docs/mcp-clients.md") -Destination (Join-Path $PkgDir "MCP.md")
  foreach ($docFile in @("LICENSE", "THIRD_PARTY_NOTICES.md")) {
    $docSrc = Join-Path $Root $docFile
    if (-not (Test-Path -LiteralPath $docSrc)) {
      throw "Required license/notice file missing in repo root: $docFile"
    }
    Copy-Item -LiteralPath $docSrc -Destination (Join-Path $PkgDir $docFile)
  }

  # tauri-build copies the DLL to target/release for GNU only. Get the x64
  # loader from the locked crate on both toolchains, never a stale profile file.
  & node scripts/collect-licenses.cjs --package-dir $PkgDir
  if ($LASTEXITCODE -ne 0) { throw "Third-party license collection failed" }
  $Loader = Get-Item -LiteralPath (Join-Path $PkgDir "WebView2Loader.dll")
  if ($Loader.VersionInfo.ProductVersion -ne "1.0.3800.47") {
    throw "Review WebView2Loader license for this version"
  }

  $PortableGuide = @"
# Vellum v$Version · Windows x64 便携版使用说明

## 1. 三步开始
1. 将压缩包**完整解压**到任意可写目录（支持含中文与空格的路径），保留同目录下的 ``WebView2Loader.dll``、``dist``、``tools`` 与 ``scripts``。
2. 双击 **``Vellum.exe``** 打开桌面工作空间（需 Windows 10/11 x64 与系统自带的 Microsoft Edge WebView2 Runtime；当前包未做商业代码签名，若遇 SmartScreen 提示请核对 SHA-256 后选择仍要运行）。
3. 首次试用建议先用备份副本或新建独立测试目录；已有笔记库请在「设置 → 知识库与索引」中打开前先备份原目录。

## 2. 三种运行入口
- **桌面应用（推荐）**：直接运行 ``Vellum.exe``（无控制台窗口，离线可用，无需账号或 AI 密钥）。
- **独立本地 Web 服务**：运行 ``.\vellum-server.exe``（默认监听 ``http://127.0.0.1:3847``，自动加载同目录 ``dist/`` 前端静态资源；可通过 ``VELLUM_PORT`` 修改端口，``VELLUM_VAULT`` 指定笔记库）。
- **页内查找** 在笔记中用 Ctrl+F 查找、Ctrl+H 替换，Esc 返回正文。源码模式还会匹配属性和 Markdown 标记。
- **MCP 连接**
  - 打开设置 → MCP 连接，选择 DeepSeek Harness、Qoder、WorkBuddy 等客户端，按提示复制对应配置。只接入可信客户端。
  - Stdio 模式：由客户端按需调用 ``vellum-mcp.exe --vault "D:\Notes"``。
  - Streamable HTTP 模式：保持 ``vellum-server.exe`` 在本机运行，连接 ``http://127.0.0.1:3847/mcp``。
  - 可用随包脚本先预览配置（不落盘）：``.\scripts\install-mcp.ps1 -Client cursor -Vault "D:\Notes" -DryRun``。

## 3. 数据位置、备份与可选扩展
- 笔记正文均为标准本地 ``.md`` 文件，附件位于库内 ``assets/``，多维数据库配置位于 ``_database.json`` / ``.base.json``，派生索引与快照/回收站位于 ``.vellum/``。
- API Key 与中转站配置仅存于本机系统目录 ``%APPDATA%\vellum\Vellum\config\ai_config.json``，**永不写入笔记库**。
- 基础编辑、双链、多维数据库、白板以及 DOCX / MD / TXT / HTML / CSV / JSON / 文字型 PDF 转换均由纯 Rust 原生提供，**无需安装 Python**；安装 Python 3.9+ 后可额外启用 XLSX / PPTX / EPUB / ODT / Notion ZIP 导入与知识库体检。
- 许可证与第三方组件声明见同目录 LICENSE、THIRD_PARTY_NOTICES.md 和 THIRD_PARTY_LICENSES.txt。
"@
  [System.IO.File]::WriteAllText((Join-Path $PkgDir "使用说明.md"), $PortableGuide, (New-Object System.Text.UTF8Encoding($false)))

  # 6. Verify EXE VersionInfo across all three packaged executables
  & node scripts/check-version.cjs --bin-dir $PkgDir
  if ($LASTEXITCODE -ne 0) { throw "Packaged EXE VersionInfo verification failed." }

  # 7. Create ZIP archive, SHA-256 file, and deterministic JSON file manifest
  Compress-Archive -Path (Join-Path $PkgDir "*") -DestinationPath $ZipPath -CompressionLevel Optimal -Force
  $ZipBytes = (Get-Item -LiteralPath $ZipPath).Length
  $ZipSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $ZipPath).Hash.ToUpperInvariant()
  [System.IO.File]::WriteAllText($ShaPath, "$ZipSha  $PkgName.zip`n", (New-Object System.Text.UTF8Encoding($false)))

  $PkgResolved = (Resolve-Path -LiteralPath $PkgDir).Path
  $FileEntries = Get-ChildItem -LiteralPath $PkgResolved -Recurse -File | Sort-Object FullName | ForEach-Object {
    $rel = $_.FullName.Substring($PkgResolved.Length + 1).Replace("\", "/")
    [ordered]@{
      path   = $rel
      bytes  = $_.Length
      sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToUpperInvariant()
    }
  }

  $Manifest = [ordered]@{
    product        = "Vellum"
    version        = $Version
    target         = "x86_64-pc-windows"
    profile        = "release"
    archive        = "$PkgName.zip"
    archiveBytes   = $ZipBytes
    archiveSha256  = $ZipSha
    fileCount      = $FileEntries.Count
    peVerification = [ordered]@{
      desktopSubsystem = $desktopPe.Subsystem
      serverSubsystem  = $serverPe.Subsystem
      mcpSubsystem     = $mcpPe.Subsystem
      desktopHasRsrc   = ($desktopPe.Sections -contains ".rsrc")
      desktopStripped  = ($desktopPe.Sections -notcontains ".debug_info")
    }
    files          = $FileEntries
  }
  [System.IO.File]::WriteAllText($ManifestPath, ($Manifest | ConvertTo-Json -Depth 6) + "`n", (New-Object System.Text.UTF8Encoding($false)))

  Write-Host "PASS Release package built:"
  Write-Host "  ZIP     : $ZipPath ($ZipBytes bytes)"
  Write-Host "  SHA-256 : $ZipSha"
  Write-Host "  FILES   : $($FileEntries.Count) files (manifest: $ManifestPath)"
} finally {
  Pop-Location
}
