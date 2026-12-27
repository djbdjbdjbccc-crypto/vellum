const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

// MinGW dlltool cannot read .def files under some Unicode paths.
// Use a stable per-checkout cache on the same drive as the checkout (never dumping GBs onto C:\Temp);
// leave the source and the vault where they are.
const root = path.resolve(__dirname, "..");

function pickAsciiCacheBase() {
  const candidates = [];
  if (process.env.VELLUM_BUILD_ROOT && process.env.VELLUM_BUILD_ROOT.trim()) {
    candidates.push(path.resolve(process.env.VELLUM_BUILD_ROOT.trim()));
  }
  const driveRoot = path.parse(root).root;
  if (driveRoot) {
    candidates.push(path.join(driveRoot, "vellum-build"));
  }
  // Walk up from root to find a writable pure-ASCII ancestor on the same drive
  // (works even inside strict workspace sandboxes when building staged Unicode subdirs like target\源码 review-*).
  let cur = root;
  while (true) {
    if (!/[^\x00-\x7F]/.test(cur)) {
      candidates.push(cur === root ? path.join(cur, "target", ".vellum-build") : path.join(cur, ".vellum-build"));
      break;
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  candidates.push(os.tmpdir());

  for (const base of candidates) {
    if (/[^\x00-\x7F]/.test(base)) continue;
    try {
      fs.mkdirSync(base, { recursive: true });
      fs.accessSync(base, fs.constants.W_OK);
      return base;
    } catch {}
  }
  return os.tmpdir();
}

let target = path.resolve(root, process.env.CARGO_TARGET_DIR || "target");
if (process.platform === "win32" && /[^\x00-\x7F]/.test(target)) {
  const id = createHash("sha256").update(root).digest("hex").slice(0, 16);
  target = path.join(pickAsciiCacheBase(), "vellum-build-" + id);
  if (/[^\x00-\x7F]/.test(target))
    throw Error("Set CARGO_TARGET_DIR or VELLUM_BUILD_ROOT to a writable ASCII path for the Windows build.");
}
if (require.main === module) console.log(target);
module.exports = target;
