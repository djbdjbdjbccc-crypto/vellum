// Exercise the negative cases on a real built archive, without changing it.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const version = require("../package.json").version;
const name = "Vellum-" + version + "-windows-x64";
const manifest = JSON.parse(fs.readFileSync(path.resolve("target", name + "-manifest.json"), "utf8"));
const tmp = fs.mkdtempSync(path.resolve("target", "release-guards-"));
const shell = process.env.VELLUM_PWSH || "pwsh.exe";
const opts = { windowsHide: true, encoding: "utf8", timeout: 90000 };
function rejected(label, data, expected) {
  const file = path.join(tmp, label + ".json");
  if (data) fs.writeFileSync(file, JSON.stringify(data));
  const result = spawnSync(shell, [
    "-NoProfile", "-File", "scripts/verify-release.ps1", "-ManifestPath", file, "-SkipDesktopUi",
  ], opts);
  if (result.error) throw result.error;
  const log = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, "");
  assert.notEqual(result.status, 0, label + " must fail");
  assert.match(log, expected);
  assert(!log.includes("PASS version consistency"), "Do not run candidate binaries on failed integrity checks");
  console.log("PASS rejected", label, "exit", result.status);
}

try {
  for (const workflow of ["ci", "release"]) {
    const lines = fs.readFileSync(".github/workflows/" + workflow + ".yml", "utf8").split(/\r?\n/);
    const checks = lines.flatMap((line, i) =>
      /^          (?:npm |python |node |cargo |& \$|\$env:CARGO_TARGET_DIR = )/.test(line)
        ? [lines[i + 1].trim()] : []);
    assert(checks.length > 0);
    for (const guard of checks) assert.equal(guard, "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }");
    const probe = spawnSync(shell, ["-NoProfile", "-Command",
      ["node -e 'process.exit(7)'", checks[0], "node scripts/check-version.cjs"].join("\n"),
    ], opts);
    if (probe.error) throw probe.error;
    assert.equal(probe.status, 7, "An earlier failure must stop " + workflow);
    console.log("PASS", workflow, "native exit 7 preserved across", checks.length, "guarded commands");
  }
  rejected("missing", null, /Required file manifest not found/);
  rejected("wrong-version", { ...manifest, version: "invalid" }, /Manifest product, version/);
  const copy = structuredClone(manifest);
  copy.files[0].sha256 = "0".repeat(64);
  rejected("wrong-hash", copy, /Per-file SHA-256 mismatch/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
