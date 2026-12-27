## 变更摘要 (What & Why)

<!-- 用两三句话说明本次修改解决了什么问题，以及为什么采用当前方案。 -->

## 数据兼容与安全核对

- [ ] **本地 Markdown 与元数据兼容**：未破坏现有 `.md`、YAML Frontmatter、`_database.json`、`.base.json` 与 `.canvas` 的读写往返（如有扩展语法已补充双向往返单测与迁移说明）。
- [ ] **安全与隐私边界**：未放宽 CSP、本机 HTTP 来源/令牌校验或路径沙箱；测试全程使用临时库与 `VELLUM_AI_CONFIG` 隔离配置，不包含任何个人路径、真实笔记或密钥。
- [ ] **轻量依赖约束**：未新增运行时依赖（若确需新增，已在下方写明不可替代原因、SPDX 许可证、构建体积与常驻内存影响）。

## 已执行的本地验证

- [ ] `node scripts/check-version.cjs`
- [ ] `npm test` 与 `npm run build`
- [ ] `cargo test --workspace --locked`
- [ ] `python -m unittest discover -s tools -v`
- [ ] `npm run test:startup -- --desktop`、`node tests/mcp-stdio.cjs`、`node tests/mcp-http.cjs`
- [ ] `npm run test:workspace`（若涉及界面改动，已额外核对 **900 px 窄窗口**、**纯键盘操作**、**减少动态效果 `--reduce`** 及 **关闭学习中心 `--after-study`**）

## 界面或体积变化说明（如适用）

<!-- 如有 UI 变动请附合成数据截图；如有前端 chunk 或二进制体积变化请列出前后实测数值。 -->
