---
id: arch-root-001
title: 架构设计
icon: 🏛️
tags:
  - architecture
  - rust
aliases:
  - Architecture
  - 系统架构
---

# Vellum 系统架构设计

本节点演示 **Folder-Note 统一层级**：它本身是 `架构设计/index.md`，在侧边栏同时作为父页面和目录容器承载子页面 [[存储与索引设计]] 与 [[公式与转换引擎]]。

## 核心设计原则

1. **Local-First 零锁定**：所有笔记、数据库配置与白板均以可读文件存于本地 Vault 目录。
2. **SQLite 仅作派生缓存**：删除 `.vellum/index.sqlite` 后重启即可无损重建全部 FTS5 搜索、反链与图谱索引。
3. **Rust 原生重算下沉**：文件系统监听、中文分词 FTS5、Formula 公式求值、`.docx` OpenXML 双向转换与多协议 SSE AI 流式代理全部由 Rust 高速完成。

> [!note] 关联页面
> - 详细索引机制参见 [[存储与索引设计]]
> - 离线格式转换与数据库公式见 [[公式与转换引擎]]
> - 回到 [[欢迎使用 Vellum]]
