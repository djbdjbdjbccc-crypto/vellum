---
id: welcome-vellum-001
title: 欢迎使用 Vellum
icon: ✦
cover: linear-gradient(135deg, #1e293b 0%, #334155 50%, #475569 100%)
tags:
  - guide
  - vellum
aliases:
  - Welcome
  - 开始指南
font: sans
full_width: false
---

# 欢迎使用 Vellum

**Vellum** 是一款基于 **Rust + Tauri v2 + React** 构建的 **Notion × Obsidian 聚合知识库**。你的每一篇笔记都是本地可读的 `.md` 文件，同时拥有多维数据库、双向链接、关系图谱、无限白板、一键格式转换与全协议 AI 助手。

> [!tip] 快速上手提示
> - 按 `Ctrl + K` 随时呼出全局命令面板与全文搜索（支持中英文检索与 `tag:#标签` / `path:目录` 过滤）。
> - 在编辑器中输入 `/` 呼出 Notion 风格斜杠块菜单，输入 `[[` 呼出 Obsidian 双向链接补全。
> - 点击右上角 **源码模式** 可在 TipTap 富块模式与 CodeMirror 6 纯文本 Markdown 之间一键切换。

## 核心融合能力一览

- **双向链接与知识图谱**：点击跳转到 [[架构设计/index|系统架构设计]] 或 [[研发路线图/_database.json|研发任务数据库]]，也可以在右侧栏查看本文的 **大纲**、**反向链接**、**未链接提及** 和 **局部图谱**。
- **Folder-Note 统一层级**：在左侧文件树中，[[架构设计/index|架构设计]] 既是一篇完整笔记，又包含多个子页面——你可以直接把任意页面拖成另一页面的子页面。
- **多维数据库 + 公式引擎**：查看 [[研发路线图/_database.json|研发路线图]] 体验表格、看板、画廊、日历、列表 5 大视图、双向关联 `Relation`、汇总 `Rollup` 与 Rust 原生公式 `Formula`。
- **无限白板（JSON Canvas）**：打开 [[产品架构白板.canvas]] 查看标准 `.canvas` 白板并自由拖拽卡片与连线。
- **一键格式转换**：点击右上角 **格式转换**，支持 `.md`、`.txt`、`.docx`、`.html`、`.csv`、`.pdf` 一键导入与导出。
- **官 Key / 中转站 AI 助手**：在设置中配置 OpenAI / Anthropic / Gemini / DeepSeek / 任意 OneAPI·NewAPI 中转站或本地 Ollama，即可使用行内 `/ai` 与全库 RAG 问答。

## 嵌入数据库视图示例

```database-embed
path: 研发路线图/_database.json
view: board
```

## 待办检查清单

- [x] 启动 Vellum 并浏览示例知识库
- [ ] 在编辑器里尝试 `/` 斜杠菜单与 `[[` 双链补全 📅 2026-12-22
- [ ] 切换右上角 **源码模式** 检查 Markdown 往返保真度
- [ ] 点击 **格式转换** 将本页一键导出为 `.docx` Word 文档 📅 2026-12-25 ^first-export

## 数学公式与 Mermaid 图表

行内与块级公式（KaTeX）：

$$
\text{Score}(q, d) = \sum_{t \in q} \text{IDF}(t) \cdot \frac{f(t, d) \cdot (k_1 + 1)}{f(t, d) + k_1 \cdot \left(1 - b + b \cdot \frac{|d|}{\text{avgdl}}\right)}
$$

```mermaid
flowchart LR
  MD["本地 Markdown / .canvas"] --> RUST["Rust 索引与查询引擎"]
  RUST --> DB["5 大数据库视图"]
  RUST --> GRAPH["双向链接图谱"]
  RUST --> CONV["一键 .docx/.txt/.html 转换"]
  RUST --> AI["官Key/中转站 RAG 助手"]
```
