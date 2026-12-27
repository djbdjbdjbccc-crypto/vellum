# Source checkout launcher. Use -Demo to edit a disposable copy of the example vault.
param(
    [ValidateSet("web","desktop","dev")][string]$Mode="web",
    [string]$Vault="",
    [ValidateRange(1,65535)][int]$Port=3847,
    [switch]$Demo, [switch]$Offline, [switch]$SkipBuild, [switch]$NoBrowser, [switch]$Check
)
$ErrorActionPreference="Stop"
$Root=Split-Path -Parent $PSScriptRoot
if ($Vault -and $Demo) { throw "Choose either -Demo or -Vault." }
if ($Mode -eq "desktop" -and $Check) { throw "Use tests/workspace.cjs --desktop." }
if ($Port -eq 1420) { throw "Port 1420 is reserved for Vite." }
if (!$Vault -and !$Demo) { $Vault=$env:VELLUM_VAULT }
if ($Vault) { $Vault=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Vault) }

function Assert-VellumPort([int]$Number) {
    $socket=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Number)
    try { $socket.ExclusiveAddressUse=$true; $socket.Start() }
    catch { throw "Port $Number is unavailable. Stop the other service or change -Port." }
    finally { $socket.Stop() }
}
function Wait-VellumReady($Child, [string]$Url) {
    $limit=[DateTime]::UtcNow.AddSeconds(90)
    while ([DateTime]::UtcNow -lt $limit) {
        if ($Child.HasExited) { throw "Process exited ($($Child.ExitCode)) before $Url was ready." }
        try {
            $response=Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200 -and !$Child.HasExited) { return }
        } catch {
            if ($env:VELLUM_API_TOKEN -and [int]$_.Exception.Response.StatusCode -eq 401) { return }
        }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $Url"
}
$previous=@{}
foreach ($key in "Path","VELLUM_VAULT","VELLUM_PORT","VELLUM_WEB_DIST","VELLUM_ALLOW_DEV_ORIGIN","CARGO_TARGET_DIR") { $previous[$key]=[Environment]::GetEnvironmentVariable($key) }
$server=$null
$vite=$null
Push-Location -LiteralPath $Root
try {
    $env:Path="$HOME\.cargo\bin;$env:Path"
    $env:VELLUM_PORT="$Port"
    if ($Mode -ne "desktop") { Assert-VellumPort $Port }
    if ($Mode -eq "dev") { Assert-VellumPort 1420 }
    $env:CARGO_TARGET_DIR=& node scripts/cargo-target.cjs
    if ($LASTEXITCODE -or !$env:CARGO_TARGET_DIR) { throw "Cannot resolve build directory." }
    Write-Host "[Vellum] Cargo target: $env:CARGO_TARGET_DIR"
    if (!$SkipBuild) {
        foreach ($tool in "node","npm.cmd","cargo","rustc") { Get-Command $tool -ErrorAction Stop | Out-Null }
        if ([int](& node -p "process.versions.node.split('.')[0]") -lt 24) { throw "Use Node.js 24 or later." }
        if (!(Test-Path node_modules/vite/bin/vite.js) -or !(Test-Path node_modules/playwright/package.json)) {
            $npmArgs=@("ci","--no-audit","--no-fund")
            if ($Offline) { $npmArgs+="--offline" }
            & npm.cmd @npmArgs
            if ($LASTEXITCODE) { throw "npm ci failed. Check the network or your offline cache." }
        }
        if ($Mode -ne "dev" -or !(Test-Path dist/index.html)) {
            & npm.cmd run build
            if ($LASTEXITCODE) { throw "Frontend build failed." }
        }
        $cargoArgs=@("build","--workspace","--bins","--locked")
        if ($Offline) { $cargoArgs+="--offline" }
        & cargo @cargoArgs
        if ($LASTEXITCODE) { throw "Rust build failed. Check the toolchain and dependency cache." }
    }
    $program=if ($Mode -eq "desktop") { "vellum-desktop.exe" } else { "vellum-server.exe" }
    $binRoot=if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "target" }
    $exe=(Resolve-Path -LiteralPath (Join-Path $binRoot "debug\$program")).Path
    if ($Mode -ne "dev" -and !(Test-Path dist/index.html)) { throw "Missing dist/index.html. Re-run without -SkipBuild." }
    if ($Mode -eq "web") { $env:VELLUM_WEB_DIST=(Join-Path $Root "dist") }
    if ($Mode -eq "dev") { $env:VELLUM_ALLOW_DEV_ORIGIN="1" }
    if ($Demo) {
        $Vault=Join-Path $Root ("target\demo-"+[Guid]::NewGuid().ToString("N"))
        & node scripts/copy-sample.cjs $Vault
        if ($LASTEXITCODE) { throw "Demo copy failed." }
    }
    if ($Vault) { $env:VELLUM_VAULT=$Vault }
    Write-Host "[Vellum] $Mode / Vault: $(if ($Vault) { $Vault } else { 'system default' })"
    if ($Mode -eq "desktop") {
        Start-Process -FilePath $exe -WorkingDirectory $Root
        return
    }
    $server=Start-Process -FilePath $exe -WorkingDirectory $Root -PassThru -WindowStyle Hidden
    $url="http://127.0.0.1:$Port"
    Wait-VellumReady $server "$url/api/vault/info"
    $frontend=$server
    if ($Mode -eq "dev") {
        $vite=Start-Process -FilePath (Get-Command node).Source -ArgumentList "node_modules/vite/bin/vite.js","--host","127.0.0.1" -WorkingDirectory $Root -PassThru -WindowStyle Hidden
        $url="http://127.0.0.1:1420"
        Wait-VellumReady $vite "$url/api/vault/info"
        $frontend=$vite
    }
    Wait-VellumReady $frontend "$url/"
    Write-Host "[Vellum] Ready $url"
    if ($Check) { return }
    if (!$NoBrowser) { Start-Process $url }
    while (!$server.HasExited -and (!$vite -or !$vite.HasExited)) { Start-Sleep -Milliseconds 500 }
    throw "Vellum service exited unexpectedly."
} finally {
    foreach ($child in $vite,$server) {
        if ($child -and !$child.HasExited) { $child.Kill(); $child.WaitForExit() }
    }
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key,$previous[$key]) }
    Pop-Location
}
