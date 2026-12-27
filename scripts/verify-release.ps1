param(
  [string]$ZipPath = "",
  [string]$Sha256Path = "",
  [string]$ManifestPath = "",
  [switch]$SkipDesktopUi
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $Root
$ExtractRoot = $null
try {
  Remove-Item Env:NODE_PATH -ErrorAction SilentlyContinue
  $PkgJson = Get-Content -Raw -Encoding UTF8 (Join-Path $Root "package.json") | ConvertFrom-Json
  $Version = [string]$PkgJson.version
  $PkgName = "Vellum-$Version-windows-x64"

  if (-not $ZipPath) { $ZipPath = Join-Path $Root "target\$PkgName.zip" }
  $ZipPath = [System.IO.Path]::GetFullPath($ZipPath)
  if (-not (Test-Path -LiteralPath $ZipPath)) {
    throw "Candidate release archive not found: $ZipPath"
  }

  if (-not $Sha256Path) { $Sha256Path = "$ZipPath.sha256" }
  if (-not $ManifestPath) {
    $ManifestPath = Join-Path ([System.IO.Path]::GetDirectoryName($ZipPath)) "$PkgName-manifest.json"
  }

  if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw "Required file manifest not found: $ManifestPath"
  }

  # 1. Verify archive SHA-256 checksum
  $ActualZipSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $ZipPath).Hash.ToUpperInvariant()
  if (Test-Path -LiteralPath $Sha256Path) {
    $ExpectedLine = (Get-Content -Raw -Encoding UTF8 -LiteralPath $Sha256Path).Trim()
    $ExpectedSha = ($ExpectedLine -split "\s+")[0].ToUpperInvariant()
    if ($ActualZipSha -ne $ExpectedSha) {
      throw "Archive SHA-256 mismatch! Expected $ExpectedSha (from $Sha256Path), actual $ActualZipSha"
    }
    Write-Host "PASS Archive SHA-256 verified: $ActualZipSha"
  } else {
    throw "Required checksum file not found: $Sha256Path"
  }

  # 2. Extract actual ZIP into an isolated non-ASCII + space temporary folder (prefer same drive as repo to avoid C:\Temp bloat)
  $RandId = [System.Guid]::NewGuid().ToString("N").Substring(0, 8)
  $DriveRoot = [System.IO.Path]::GetPathRoot($Root)
  $TempCandidates = @()
  if ($env:VELLUM_BUILD_ROOT -and $env:VELLUM_BUILD_ROOT.Trim()) {
    $TempCandidates += (Join-Path $env:VELLUM_BUILD_ROOT.Trim() "tmp")
  }
  if ($DriveRoot) {
    $TempCandidates += (Join-Path $DriveRoot "vellum-build\tmp")
  }
  $TempCandidates += (Join-Path $Root "target\.vellum-tmp")
  $TempCandidates += ([System.IO.Path]::GetTempPath())
  $TempBase = $null
  foreach ($cand in $TempCandidates) {
    try {
      New-Item -ItemType Directory -Force -Path $cand -ErrorAction Stop | Out-Null
      $TempBase = $cand
      break
    } catch {}
  }
  if (-not $TempBase) { $TempBase = [System.IO.Path]::GetTempPath() }
  $ExtractRoot = Join-Path $TempBase "Vellum 发行验包-$RandId"
  $ExtractedDir = Join-Path $ExtractRoot "pkg"
  New-Item -ItemType Directory -Force -Path $ExtractedDir | Out-Null
  Expand-Archive -LiteralPath $ZipPath -DestinationPath $ExtractedDir -Force

  # 3. Verify required files, forbidden artifacts, and per-file SHA-256 manifest
  $RequiredFiles = @(
    "Vellum.exe",
    "vellum-server.exe",
    "vellum-mcp.exe",
    "WebView2Loader.dll",
    "dist/index.html",
    "tools/vellum_py_bridge.py",
    "scripts/install-mcp.ps1",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "THIRD_PARTY_LICENSES.txt",
    "使用说明.md"
  )
  foreach ($req in $RequiredFiles) {
    $full = Join-Path $ExtractedDir ($req.Replace("/", "\"))
    if (-not (Test-Path -LiteralPath $full)) {
      throw "Extracted archive is missing required file: $req"
    }
  }

  $Licenses = Get-Content -LiteralPath (Join-Path $ExtractedDir "THIRD_PARTY_LICENSES.txt") -Raw -Encoding UTF8
  foreach ($marker in @("Copyright (c) 2013-2020 Khan Academy", "SIL OPEN FONT LICENSE", "Microsoft Corporation", "Tiptap GmbH")) {
    if (-not $Licenses.Contains($marker)) { throw "Missing license text: $marker" }
  }

  $AllExtracted = Get-ChildItem -LiteralPath $ExtractedDir -Recurse -File | Sort-Object FullName
  foreach ($f in $AllExtracted) {
    $rel = $f.FullName.Substring($ExtractedDir.Length + 1).Replace("\", "/")
    if ($rel -match '(^|/)(\.vellum|node_modules|target|__pycache__|ai_config\.json)(\/|$)|\.(pdb|d|sqlite.*|bak|log)$') {
      throw "Forbidden local/debug file found inside release archive: $rel"
    }
  }

  $Manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath $ManifestPath | ConvertFrom-Json
  if ($Manifest.archiveSha256 -ne $ActualZipSha) {
    throw "Manifest archiveSha256 ($($Manifest.archiveSha256)) !== actual ($ActualZipSha)"
  }
  if ($AllExtracted.Count -ne [int]$Manifest.fileCount) {
    throw "Extracted file count ($($AllExtracted.Count)) !== manifest fileCount ($($Manifest.fileCount))"
  }
  if ($Manifest.product -cne "Vellum" -or $Manifest.version -cne $Version -or
      $Manifest.archive -cne "$PkgName.zip" -or $Manifest.archiveBytes -ne (Get-Item -LiteralPath $ZipPath).Length -or
      $Manifest.files.Count -ne $AllExtracted.Count) {
    throw "Manifest product, version, archive or file count mismatch"
  }
  $ManifestMap = [System.Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
  foreach ($entry in $Manifest.files) { $ManifestMap.Add($entry.path, $entry) }
  foreach ($f in $AllExtracted) {
    $rel = $f.FullName.Substring($ExtractedDir.Length + 1).Replace("\", "/")
    if (-not $ManifestMap.ContainsKey($rel)) {
      throw "Unexpected file not listed in manifest: $rel"
    }
    $h = (Get-FileHash -Algorithm SHA256 -LiteralPath $f.FullName).Hash.ToUpperInvariant()
    if ($f.Length -ne $ManifestMap[$rel].bytes -or $h -ne $ManifestMap[$rel].sha256) {
      throw "Per-file SHA-256 mismatch for ${rel}: expected $($ManifestMap[$rel].sha256), actual $h"
    }
  }
  Write-Host "PASS All $($AllExtracted.Count) extracted files match manifest SHA-256"

  # 4. Verify EXE PE VersionInfo, GUI/CUI subsystem, and console-free error reporting
  & node scripts/check-version.cjs --bin-dir $ExtractedDir
  if ($LASTEXITCODE -ne 0) { throw "Extracted EXE version verification failed" }

  $desktopBytes = [System.IO.File]::ReadAllBytes((Join-Path $ExtractedDir "Vellum.exe"))
  $peOff = [System.BitConverter]::ToInt32($desktopBytes, 0x3C)
  $subsys = [System.BitConverter]::ToUInt16($desktopBytes, $peOff + 24 + 68)
  if ($subsys -ne 2) {
    throw "Extracted Vellum.exe subsystem must be 2 (WINDOWS_GUI, no console), got $subsys"
  }

  # Verify desktop error reporting when vault path is invalid (writes diagnostic file cleanly without console crash)
  $BadVaultFile = Join-Path $ExtractRoot "not-a-directory.txt"
  $ErrOutFile = Join-Path $ExtractRoot "startup-error.txt"
  [System.IO.File]::WriteAllText($BadVaultFile, "occupied")
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = Join-Path $ExtractedDir "Vellum.exe"
  $psi.WorkingDirectory = $ExtractRoot
  $psi.UseShellExecute = $false
  $psi.Environment["VELLUM_VAULT"] = $BadVaultFile
  $psi.Environment["VELLUM_ERROR_FILE"] = $ErrOutFile
  $psi.Environment["VELLUM_NO_MSGBOX"] = "1"
  $proc = [System.Diagnostics.Process]::Start($psi)
  if (-not $proc.WaitForExit(15000)) {
    $proc.Kill()
    throw "Vellum.exe hung on invalid vault startup test"
  }
  if ($proc.ExitCode -eq 0 -or -not (Test-Path -LiteralPath $ErrOutFile)) {
    throw "Vellum.exe did not report startup diagnostic on invalid vault (exit=$($proc.ExitCode))"
  }
  $errMsg = Get-Content -Raw -Encoding UTF8 -LiteralPath $ErrOutFile
  if ($errMsg -notmatch "无法打开笔记库") {
    throw "Unexpected startup diagnostic content: $errMsg"
  }
  Write-Host "PASS Console-free GUI subsystem & startup diagnostic verified"

  # 5. Execute functional tests directly against the extracted ZIP binaries
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"

  & node tests/mcp-stdio.cjs --bin-dir $ExtractedDir
  if ($LASTEXITCODE -ne 0) { throw "mcp-stdio failed against extracted package" }

  & node tests/mcp-http.cjs --bin-dir $ExtractedDir
  if ($LASTEXITCODE -ne 0) { throw "mcp-http failed against extracted package" }

  if (-not $SkipDesktopUi) {
    & node tests/startup.cjs --desktop --bin-dir $ExtractedDir
    if ($LASTEXITCODE -ne 0) { throw "startup.cjs --desktop failed against extracted package" }

    & node tests/workspace.cjs --desktop --import --bin-dir $ExtractedDir
    if ($LASTEXITCODE -ne 0) { throw "workspace.cjs --desktop --import failed against extracted package" }
  } else {
    & node tests/startup.cjs --bin-dir $ExtractedDir
    if ($LASTEXITCODE -ne 0) { throw "startup.cjs failed against extracted package" }
  }
  $ErrorActionPreference = $prevEap

  Write-Host "PASS Release archive verified end-to-end from clean non-ASCII extracted folder: $ZipPath"
} finally {
  Pop-Location
  if ($ExtractRoot -and (Test-Path -LiteralPath $ExtractRoot)) {
    Start-Sleep -Milliseconds 300
    Remove-Item -Recurse -Force -LiteralPath $ExtractRoot -ErrorAction SilentlyContinue
  }
}
