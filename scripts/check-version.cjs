#!/usr/bin/env node
// 17-05: Strict Vellum version consistency verifier.
// Checks ONLY Vellum's own manifests, workspace lockfile entries, optional Git tag, and optional Windows EXEs.
// Never modifies files and never inspects or touches third-party dependency versions.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);

function readArg(flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return null;
  if (idx + 1 >= args.length) throw new Error(`Missing value after ${flag}`);
  return args[idx + 1];
}

const expectedTag = readArg("--tag");
const binDirArg = readArg("--bin-dir");
const errors = [];

// 1. package.json (root)
const pkgJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const targetVersion = pkgJson.version;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(targetVersion || "")) {
  errors.push(`package.json has invalid version: ${targetVersion}`);
}
if (pkgJson.private !== true) {
  errors.push(`package.json must retain "private": true (found ${pkgJson.private})`);
}

// 2. package-lock.json (root package ONLY)
const pkgLock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
if (pkgLock.version !== targetVersion) {
  errors.push(`package-lock.json root version (${pkgLock.version}) !== ${targetVersion}`);
}
if (pkgLock.packages?.[""]?.version !== targetVersion) {
  errors.push(`package-lock.json packages[""].version (${pkgLock.packages?.[""]?.version}) !== ${targetVersion}`);
}

// 3. src-tauri/tauri.conf.json
const tauriConf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
if (tauriConf.version !== targetVersion) {
  errors.push(`src-tauri/tauri.conf.json version (${tauriConf.version}) !== ${targetVersion}`);
}

// 4. Cargo.toml ([workspace.package] version)
const cargoToml = fs.readFileSync(path.join(root, "Cargo.toml"), "utf8");
const wsSection = cargoToml.split("[workspace.dependencies]")[0] || "";
const cargoVerMatch = wsSection.match(/^\s*version\s*=\s*"([^"]+)"/m);
if (!cargoVerMatch || cargoVerMatch[1] !== targetVersion) {
  errors.push(`Cargo.toml [workspace.package].version (${cargoVerMatch?.[1]}) !== ${targetVersion}`);
}

// 5. Cargo.lock (ONLY the 8 Vellum workspace crates)
const vellumCrates = [
  "vellum-ai",
  "vellum-app",
  "vellum-converter",
  "vellum-core",
  "vellum-db",
  "vellum-index",
  "vellum-mcp",
  "vellum-sync",
];
const cargoLock = fs.readFileSync(path.join(root, "Cargo.lock"), "utf8");
const seenCrates = new Set();
for (const block of cargoLock.split("[[package]]").slice(1)) {
  const name = (block.match(/^\s*name\s*=\s*"([^"]+)"/m) || [])[1];
  const ver = (block.match(/^\s*version\s*=\s*"([^"]+)"/m) || [])[1];
  const src = (block.match(/^\s*source\s*=\s*"([^"]+)"/m) || [])[1];
  if (vellumCrates.includes(name) && !src) {
    seenCrates.add(name);
    if (ver !== targetVersion) {
      errors.push(`Cargo.lock workspace package ${name} version (${ver}) !== ${targetVersion}`);
    }
  }
}
for (const expectedName of vellumCrates) {
  if (!seenCrates.has(expectedName)) {
    errors.push(`Cargo.lock missing workspace package entry: ${expectedName}`);
  }
}

// 6. Optional Git tag check (--tag v0.1.17 or 0.1.17)
if (expectedTag) {
  const normalizedTag = expectedTag.replace(/^refs\/tags\//, "").replace(/^v/, "");
  if (normalizedTag !== targetVersion) {
    errors.push(`Tag (${expectedTag} -> ${normalizedTag}) !== manifest version (${targetVersion})`);
  }
}

// 7. Optional Windows EXE PE VersionInfo check (--bin-dir <dir>)
if (binDirArg && process.platform === "win32") {
  const binDir = path.resolve(root, binDirArg);
  if (!fs.existsSync(binDir)) {
    errors.push(`Binary directory does not exist: ${binDir}`);
  } else {
    const desktopName = fs.existsSync(path.join(binDir, "Vellum.exe")) ? "Vellum.exe" : "vellum-desktop.exe";
    const privatePaths = [process.env.USERPROFILE, root, process.env.CARGO_HOME]
      .filter(Boolean)
      .map(dir => path.resolve(dir))
      .filter(dir => dir !== path.parse(dir).root)
      .flatMap(dir => [dir + "\\", dir.replaceAll("\\", "/") + "/"]);
    for (const exeName of [desktopName, "vellum-server.exe", "vellum-mcp.exe"]) {
      const exePath = path.join(binDir, exeName);
      if (!fs.existsSync(exePath)) {
        errors.push(`Missing executable in ${binDir}: ${exeName}`);
        continue;
      }
      if (desktopName === "Vellum.exe") {
        const bytes = fs.readFileSync(exePath);
        const leaked = privatePaths.some(dir =>
          bytes.includes(dir) || bytes.includes(Buffer.from(dir, "utf16le")));
        if (leaked || bytes.includes("\\.cargo\\registry\\src\\") || bytes.includes("/.cargo/registry/src/")) {
          errors.push(exeName + " contains a private build path. Rebuild with scripts/build-release.ps1.");
        }
      }
      const psCmd = '$v = (Get-Item -LiteralPath $env:VELLUM_CHECK_EXE).VersionInfo; Write-Output "$($v.FileVersion)|$($v.ProductVersion)"';
      const raw = execFileSync("powershell.exe", ["-NoProfile", "-Command", psCmd], {
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, VELLUM_CHECK_EXE: exePath },
      }).trim();
      const [fileVer, prodVer] = raw.split("|").map((s) => (s || "").trim());
      if (![fileVer, prodVer].every(v => v === targetVersion || v === targetVersion + ".0")) {
        errors.push(
          `${exeName} PE VersionInfo mismatch: FileVersion='${fileVer}', ProductVersion='${prodVer}', expected '${targetVersion}'`,
        );
      }
    }
  }
}

if (errors.length > 0) {
  console.error("Version consistency check FAILED:");
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}

console.log(
  `PASS version consistency verified: ${targetVersion}` +
    (expectedTag ? ` (tag=${expectedTag})` : "") +
    (binDirArg ? ` (bins=${path.resolve(root, binDirArg)})` : ""),
);
