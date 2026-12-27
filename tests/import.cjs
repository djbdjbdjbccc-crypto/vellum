const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

module.exports = async ({ page, root, vault, eventually, desktop }) => {
  const outside = path.join(root, "外部方案.docx");
  execFileSync(process.env.PYTHON || "python", ["-c",
    "from docx import Document; import sys; d=Document(); d.add_paragraph('fixture proposal'); d.save(sys.argv[1])",
    outside], { windowsHide: true });
  const inside = path.join(vault, "同名项目.md");
  fs.writeFileSync(inside, "fixture local");
  await page.getByTitle(/^一键格式转换/).first().click();
  await page.getByRole("button", { name: /^一键导入/ }).click();
  const upload = page.locator('input[type="file"][accept*=".docx"][accept*=".epub"]').first();
  await upload.waitFor({ state: "attached" });
  const disk = page.getByRole("button", { name: "路径导入" });
  assert.equal(await disk.count(), desktop ? 1 : 0);
  await upload.setInputFiles(outside);
  const imported = (name) => path.join(vault, "Imports", name + ".md");
  const has = (name, text) => fs.readFileSync(imported(name), "utf8").includes(text);
  await eventually(() => has("外部方案", "fixture proposal"), "external DOCX by user selection");
  if (desktop) {
    await page.getByPlaceholder(/Documents.*docx/).fill(inside);
    await disk.click();
  } else {
    await upload.setInputFiles(inside);
  }
  await eventually(() => has("同名项目", "fixture local"), "vault file");
  assert.equal(fs.readFileSync(inside, "utf8"), "fixture local");
  await upload.setInputFiles({ name: "无效.xyz", mimeType: "application/octet-stream", buffer: Buffer.from("test") });
  await page.getByText(/暂不支持此文件格式/).first().waitFor();
  assert.ok(!fs.existsSync(imported("无效")));
  console.log("PASS import external DOCX, local Markdown, unsupported format", desktop ? "desktop" : "web");
};
