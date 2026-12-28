# Generate exactly the same snippets as the desktop app. DryRun never opens a vault.
param(
    [ValidateSet("deepseek-harness","qoder","workbuddy","cursor","vscode","windsurf","claude-desktop","claude-code","codex","antigravity","gemini","gemini-cli","cline","roo","zed","opencode","trae","streamable-http")]
    [string]$Client="cursor",
    [ValidateSet("stdio","http")][string]$Transport="stdio",
    [string]$Vault="",
    [string]$ConfigPath="",
    [string]$Binary="",
    [switch]$DryRun
)
$ErrorActionPreference="Stop"
$Root=Split-Path -Parent $PSScriptRoot
if ($Client -eq "gemini-cli") { $Client="gemini" }
if (!$Binary) {
    $buildRoot="$Root\target"
    if (Test-Path -LiteralPath "$Root\scripts\cargo-target.cjs") {
        $buildRoot=& node "$Root\scripts\cargo-target.cjs"
        if ($LASTEXITCODE -or !$buildRoot) { throw "Cannot resolve build directory." }
    }
    $Binary=@("$Root\vellum-mcp.exe","$buildRoot\debug\vellum-mcp.exe","$buildRoot\release\vellum-mcp.exe") |
        Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} |
        Sort-Object { (Get-Item -LiteralPath $_).LastWriteTimeUtc } -Descending | Select-Object -First 1
}
if (!$Binary) { throw "Build vellum-mcp first (cargo build --bin vellum-mcp)." }
$encoding=[Text.UTF8Encoding]::new($false)
$previous=[Console]::OutputEncoding
try {
    [Console]::OutputEncoding=$encoding
    if (!$Vault) {
        $Vault=& $Binary --print-vault
        if ($LASTEXITCODE -ne 0 -or !$Vault) { throw "Pass -Vault with your notes folder." }
    }
    if (!(Test-Path -LiteralPath $Vault -PathType Container)) { throw "Open the folder in Vellum first or pass -Vault." }
    $Vault=(Resolve-Path -LiteralPath $Vault).Path
    $raw=& $Binary --print-config --vault $Vault
    if ($LASTEXITCODE -ne 0) { throw "Configuration generation failed." }
    $item=($raw | ConvertFrom-Json) | Where-Object { $_.id -eq $Client }
    $snippet=if ($Transport -eq "http") { $item.http_snippet } else { $item.snippet }
    if (!$snippet) { throw "Unsupported client or transport ($Client / $Transport)." }
    $targets=@{
        cursor="$HOME\.cursor\mcp.json"
        vscode="$Root\.vscode\mcp.json"
        windsurf="$HOME\.codeium\windsurf\mcp_config.json"
        "claude-desktop"="$env:APPDATA\Claude\claude_desktop_config.json"
        "claude-code"="$Root\.mcp.json"
        codex="$HOME\.codex\config.toml"
        antigravity="$HOME\.gemini\config\mcp_config.json"
        gemini="$HOME\.gemini\settings.json"
        cline="$HOME\.cline\data\settings\cline_mcp_settings.json"
        roo="$Root\.roo\mcp.json"
        zed="$env:APPDATA\Zed\settings.json"
        opencode="$Root\opencode.json"
    }
    if (!$ConfigPath) { $ConfigPath=$targets[$Client] }
    if ($Transport -eq "http") { Write-Host "HTTP uses the running server's current vault. Verify it before connecting." }
    else { Write-Host "Vault: $Vault" }
    if ($DryRun) {
        if (!$ConfigPath) { $ConfigPath=$item.config_path_hint }
        Write-Output "Target: $ConfigPath ($Transport)"
        Write-Output $snippet
        return
    }
    if ($item.format -eq "yaml") { throw "Use -DryRun and append the Cordis YAML entry manually. No configuration files were changed." }
    if (!$ConfigPath -or $item.format -eq 'url') { throw "Use the client settings UI." }
    $path=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ConfigPath)
    Write-Host "Target: $path ($Transport)"
    $exists=Test-Path -LiteralPath $path -PathType Leaf
    $old=if ($exists) { [IO.File]::ReadAllText($path) } else { "" }
    if ($item.format -eq "toml") {
        $pattern='(?ms)^[ \t]*\[mcp_servers\.vellum\][^\r\n]*\r?\n.*?(?=^[ \t]*\[|\z)'
        if ($old -match '(?m)^\s*\[mcp_servers\.vellum\.') { throw "Nested Vellum tables need manual merging." }
        $out=([regex]::Replace($old,$pattern,'')).TrimEnd()
        $out=($out+[Environment]::NewLine+$snippet+[Environment]::NewLine).TrimStart()
    } else {
        $parsed=$snippet | ConvertFrom-Json
        $key=@($parsed.PSObject.Properties.Name)[0]
        $data=if ($old.Trim()) { $old | ConvertFrom-Json -ErrorAction Stop } else { [pscustomobject]@{} }
        if ($data -isnot [pscustomobject] -or (!$old.TrimStart().StartsWith("{") -and $old.Trim())) { throw "Expected a JSON object. File unchanged." }
        if (!$data.PSObject.Properties[$key]) { $data | Add-Member -NotePropertyName $key -NotePropertyValue ([pscustomobject]@{}) }
        if ($data.$key -isnot [pscustomobject]) { throw "Invalid server list. File unchanged." }
        $data.$key | Add-Member -NotePropertyName vellum -NotePropertyValue $parsed.$key.vellum -Force
        $out=$data | ConvertTo-Json -Depth 100 -WarningAction Stop
    }
    $parent=Split-Path -Parent $path
    [void][IO.Directory]::CreateDirectory($parent)
    $temp=Join-Path $parent ([IO.Path]::GetRandomFileName())
    [IO.File]::WriteAllText($temp,$out,$encoding)
    if ($exists) {
        if ([IO.File]::ReadAllText($path) -cne $old) { throw "Configuration changed. Please retry." }
        [IO.File]::Replace($temp,$path,"$path.bak")
    } else { [IO.File]::Move($temp,$path) }
    Write-Output "Configured $Client ($Transport) in $path"
} finally { [Console]::OutputEncoding=$previous }
