// Generate an offline, target-specific inventory. Never include local registry paths.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const read = file => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
const extra = name => read(path.join(__dirname, "licenses", name + ".txt"));
const texts = new Map();
const inventory = [];
function add(component, license, source, contents) {
  if (!contents.length || contents.some(t => !t || t.includes("\0"))) {
    throw Error("Missing or invalid license for " + component);
  }
  const refs = contents.map(t => {
    if (!texts.has(t)) texts.set(t, texts.size + 1);
    return "[" + texts.get(t) + "]";
  });
  inventory.push([component, license, refs.join(" "), source].join(" | "));
}
function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && /^(licen[cs]e|copying|notice|copyright|unlicense)([._-]|$)/i.test(f.name))
    .map(f => path.join(dir, f.name)).sort().map(read);
}
const packages = require("../package-lock.json").packages;
for (const [dir, entry] of Object.entries(packages)) {
  if (!dir || entry.dev) continue;
  const pkg = JSON.parse(read(path.join(dir, "package.json")));
  if (entry.version !== pkg.version || !dir.endsWith("node_modules/" + pkg.name)) {
    throw Error("Installed package differs from lockfile at " + dir);
  }
  const contents = files(dir);
  if (pkg.name.startsWith("@tiptap/")) contents.push(extra("tiptap-" + pkg.version));
  if (["strictdom", "fastdom"].includes(pkg.name)) {
    contents.push(read(path.join(dir, "README.md")).split("## License")[1]?.trim());
  }
  add("npm " + pkg.name + "@" + pkg.version, entry.license || pkg.license,
    "https://www.npmjs.com/package/" + pkg.name + "/v/" + pkg.version, contents);
}

// Name ID 13 in each TTF contains its copyright and Reserved Font Name.
function fontNotice(file) {
  const data = fs.readFileSync(file);
  const u16 = offset => data.readUInt16BE(offset);
  for (let i = 0; i < u16(4); i++) {
    const table = 12 + 16 * i;
    if (data.toString("ascii", table, table + 4) !== "name") continue;
    const base = data.readUInt32BE(table + 8);
    for (let j = 0; j < u16(base + 2); j++) {
      const record = base + 6 + j * 12;
      if (u16(record) !== 3 || u16(record + 6) !== 13) continue;
      const start = base + u16(base + 4) + u16(record + 10);
      return Buffer.from(data.subarray(start, start + u16(record + 8))).swap16().toString("utf16le");
    }
  }
  throw Error("Missing font license " + file);
}
const fonts = "node_modules/katex/dist/fonts";
const notices = fs.readdirSync(fonts).filter(f => f.endsWith(".ttf")).sort()
  .map(f => fontNotice(path.join(fonts, f)));
if (!notices.length || notices.some(n => !n.includes("SIL Open Font License"))) {
  throw Error("Review KaTeX font licensing");
}
add("KaTeX fonts", "OFL-1.1", "https://github.com/KaTeX/KaTeX", [
  [...new Set(notices)].join("\n\n"), extra("OFL-1.1"),
]);
const run = (cmd, args) => execFileSync(cmd, args, {
  encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024,
});
const host = run("rustc", ["-vV"]).match(/^host: (\S+)/m)[1];
const meta = JSON.parse(run("cargo", ["metadata", "--locked", "--offline",
  "--filter-platform", host, "--format-version", "1"]));
const registry = meta.packages.filter(p => p.source);
const sibling = name => files(path.dirname(registry.find(p => p.name === name).manifest_path));
for (const pkg of registry) {
  const contents = files(path.dirname(pkg.manifest_path));
  if (pkg.name.startsWith("webview2-com")) {
    const version = pkg.name === "webview2-com-macros" && pkg.version === "0.8.1" ? "0.39.1" : pkg.version;
    contents.push(extra("webview2-rs-" + version));
  }
  if (pkg.name === "alloc-stdlib") contents.push(...sibling("alloc-no-stdlib"));
  if (pkg.name === "selectors") contents.push(...sibling("cssparser"));
  add("cargo " + pkg.name + "@" + pkg.version, pkg.license,
    "https://crates.io/crates/" + pkg.name + "/" + pkg.version, contents);
}
add("WebView2Loader.dll 1.0.3800.47", "Microsoft WebView2 SDK",
  "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47/License",
  [extra("WebView2Loader-1.0.3800.47")]);
const output = ["Vellum third-party licenses (" + host + ")", ...inventory.sort()];
for (const [text, id] of texts) output.push("\n========== [" + id + "] ==========\n", text);
const packaged = process.argv[2] === "--package-dir";
const outDir = packaged ? process.argv[3] : "target";
fs.mkdirSync(outDir, { recursive: true });
if (packaged) {
  const loaders = registry.filter(p => p.name === "webview2-com-sys");
  if (loaders.length !== 1 || !host.startsWith("x86_64-pc-windows-")) {
    throw Error("Expected one locked x64 Windows WebView2 dependency");
  }
  fs.copyFileSync(
    path.join(path.dirname(loaders[0].manifest_path), "x64", "WebView2Loader.dll"),
    path.join(outDir, "WebView2Loader.dll"),
    fs.constants.COPYFILE_EXCL,
  );
}
fs.writeFileSync(path.join(outDir, "THIRD_PARTY_LICENSES.txt"), output.join("\n") + "\n");
console.log("PASS license inventory:", inventory.length, "entries,", texts.size, "distinct texts");
