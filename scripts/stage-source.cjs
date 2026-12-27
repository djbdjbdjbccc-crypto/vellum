// Create an isolated review tree. Do not commit, publish or copy build products.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { copySample } = require("./copy-sample.cjs");
const root = path.resolve(__dirname, "..");
const target = path.join(root, "target");
fs.mkdirSync(target, { recursive: true });
const dest = fs.mkdtempSync(path.join(target, "源码 review-"));
function copy(relative) {
  const src = path.join(root, relative);
  if (fs.realpathSync.native(src) !== src) throw Error("Unexpected link: " + relative);
  const out = path.join(dest, relative);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(src, out, fs.constants.COPYFILE_EXCL);
}
for (const file of [
  ".gitignore", ".agents/skills/vellum-product/SKILL.md", "AGENTS.md",
  "Cargo.toml", "Cargo.lock", "package.json", "package-lock.json",
  "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md",
  "index.html", "tsconfig.json", "vite.config.ts",
  "src-tauri/Cargo.toml", "src-tauri/build.rs", "src-tauri/tauri.conf.json",
  "src-tauri/capabilities/default.json", "src-tauri/icons/icon.ico", "src-tauri/icons/icon.png",
  "tools/vellum_py_bridge.py", "tools/test_vellum_py_bridge.py", "tests/requirements.txt",
]) copy(file);
for (const [dir, allowed] of [
  [".github", /\.(ya?ml|md)$/],
  ["src", /\.(tsx?|css)$/], ["src-tauri/src", /\.rs$/],
  ["crates", /(\.rs|\/Cargo\.toml)$/], ["tests", /\.(m?js|cjs|py)$/],
  ["scripts", /\.(ps1|cjs)$/], ["scripts/licenses", /\.txt$/], ["docs", /\.md$/],
  ["design/brand/folded-v", /\.(png|ico)$/],
]) {
  for (const name of fs.readdirSync(path.join(root, dir), { recursive: true })) {
    const file = name.replaceAll("\\", "/");
    if (file.split("/").some(part => part.startsWith(".") || part === "__pycache__")) continue;
    if (allowed.test(file)) copy(dir + "/" + file);
  }
}
copySample(path.join(dest, "sample-vault"));
const git = (...args) => execFileSync("git", args, { cwd: dest, encoding: "utf8", windowsHide: true });
git("init", "-q", "-b", "main");
git("-c", "core.autocrlf=false", "add", "--", ".");
const files = git("ls-files", "-z").split("\0").filter(Boolean);
if (files.some(f => /(^|\/)(\.vellum|node_modules|exports|target|dist|logs|__pycache__|\.venv)(\/|$)|\.(sqlite.*|docx|xlsx|pyc|exe|zip|log|bak)$/i.test(f)))
  throw Error("Unexpected local data in staged files");
console.error("Review " + files.length + " staged files before any commit. No remote configured.");
console.log(dest);
