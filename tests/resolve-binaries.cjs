// Shared candidate binary resolver for all Vellum automated tests (17-02).
// Preserves scripts/cargo-target.cjs non-ASCII checkout compatibility and fails hard if any requested candidate binary is missing.

const fs = require("node:fs");
const path = require("node:path");

function readFlagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1) return null;
  if (idx + 1 >= argv.length || !argv[idx + 1]) {
    throw new Error(`Missing path value after ${flag}`);
  }
  return argv[idx + 1];
}

function mustExistFile(filePath, label) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`Candidate ${label} binary not found: ${resolved}`);
  }
  return resolved;
}

function resolveBinDir(argv = process.argv.slice(2)) {
  const explicitDir = readFlagValue(argv, "--bin-dir") || process.env.VELLUM_TEST_BIN_DIR || null;
  if (explicitDir) {
    const dir = path.resolve(explicitDir);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Candidate package directory not found: ${dir}`);
    }
    return { dir, packaged: fs.existsSync(path.join(dir, "Vellum.exe")) };
  }

  if (argv.includes("--preview") || argv.includes("--package")) {
    const ver = require("../package.json").version;
    const releasePkg = path.resolve("target", "release-pkg", `Vellum-${ver}-windows-x64`);
    const legacyPreview = path.resolve("target", `Vellum-${ver}-preview`);
    if (fs.existsSync(releasePkg)) return { dir: releasePkg, packaged: true };
    if (fs.existsSync(legacyPreview)) return { dir: legacyPreview, packaged: true };
    throw new Error(
      `Candidate package directory not found (checked ${releasePkg} and ${legacyPreview}). Run scripts/build-release.ps1 or pass --bin-dir <extracted-zip-dir>.`,
    );
  }

  const cargoTarget = require("../scripts/cargo-target.cjs");
  if (argv.includes("--release")) {
    const dir = path.join(cargoTarget, "release");
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Release target directory not found: ${dir}`);
    }
    return { dir, packaged: false };
  }

  const dir = path.join(cargoTarget, "debug");
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`Debug target directory not found: ${dir}`);
  }
  return { dir, packaged: false };
}

/**
 * Resolve one specific binary ("desktop" | "server" | "mcp"), allowing `--bin <exe>`,
 * optional positional first arg (when `allowPositional` is true), `--bin-dir <dir>`,
 * `VELLUM_TEST_BIN_DIR`, `--release`, or `--preview`.
 */
function resolveCandidateBinary(kind, { argv = process.argv.slice(2), allowPositional = false } = {}) {
  const explicitBin = readFlagValue(argv, "--bin");
  if (explicitBin) {
    return mustExistFile(explicitBin, kind);
  }
  if (allowPositional && argv[0] && !argv[0].startsWith("-")) {
    return mustExistFile(argv[0], kind);
  }
  const { dir, packaged } = resolveBinDir(argv);
  if (kind === "desktop") {
    const exeName = packaged || fs.existsSync(path.join(dir, "Vellum.exe")) ? "Vellum.exe" : "vellum-desktop.exe";
    return mustExistFile(path.join(dir, exeName), "desktop");
  }
  if (kind === "server") {
    return mustExistFile(path.join(dir, "vellum-server.exe"), "server");
  }
  if (kind === "mcp") {
    return mustExistFile(path.join(dir, "vellum-mcp.exe"), "mcp");
  }
  throw new Error(`Unknown binary kind: ${kind}`);
}

function resolveAllCandidateBinaries(argv = process.argv.slice(2)) {
  const { dir, packaged } = resolveBinDir(argv);
  const desktopName = packaged || fs.existsSync(path.join(dir, "Vellum.exe")) ? "Vellum.exe" : "vellum-desktop.exe";
  return {
    binDir: dir,
    packaged,
    desktopExe: mustExistFile(path.join(dir, desktopName), "desktop"),
    server: mustExistFile(path.join(dir, "vellum-server.exe"), "server"),
    mcp: mustExistFile(path.join(dir, "vellum-mcp.exe"), "mcp"),
  };
}

module.exports = {
  resolveBinDir,
  resolveCandidateBinary,
  resolveAllCandidateBinaries,
};
