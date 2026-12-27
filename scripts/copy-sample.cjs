const fs = require("node:fs");
const path = require("node:path");

// Explicit fixtures only. A developer may have opened this folder in Vellum.
const files = [
  "产品架构白板.canvas", "欢迎使用 Vellum.md", "全库知识总览.base.json",
  "Daily/2026-12-20.md", "Templates/会议纪要模板.md",
  "架构设计/存储与索引设计.md", "架构设计/公式与转换引擎.md", "架构设计/index.md",
  "研发路线图/_database.json", "研发路线图/纯 Rust 多维数据库与公式引擎.md",
  "研发路线图/离线格式一键双向转换器.md", "研发路线图/全协议 AI 接口与 RAG 问答.md",
  "研发路线图/双模块编辑器与无损 Markdown 往返.md",
];
function copySample(destination) {
  const source = path.join(__dirname, "..", "sample-vault");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.mkdirSync(destination);
  for (const file of files) {
    const input = path.join(source, file);
    if (fs.realpathSync.native(input) !== input) throw Error("Unexpected sample link: " + file);
    const output = path.join(destination, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL);
  }
}
if (require.main === module) copySample(path.resolve(process.argv[2]));
module.exports = { copySample, files };
