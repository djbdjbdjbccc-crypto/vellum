const { spawnSync } = require("node:child_process");
const modes = [
  "",
  "--writing",
  "--find",
  "--session",
  "--blocks",
  "--database",
  "--links",
  "--navigation",
  "--knowledge",
  "--study",
  "--motion",
  "--comfort",
  "--polish",
  "--isolation",
  "--import",
];
const args = process.argv.slice(2);
const selected = args.some((a) => modes.includes(a) || a === "--real-course") ? [""] : modes;
for (const mode of selected) {
  console.log("Starting", mode || "workspace");
  const result = spawnSync(process.execPath, ["tests/workspace.cjs", ...args, ...(mode ? [mode] : [])], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
