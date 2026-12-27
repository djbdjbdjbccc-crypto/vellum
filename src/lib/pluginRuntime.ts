import type { NoteDocument, PluginManifest } from "../types/vellum";

export interface RegisteredCommand {
  id: string;
  title: string;
  category: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

export interface PluginApiContext {
  registerCommand: (cmd: RegisteredCommand) => void;
  notify: (message: string, kind?: "info" | "success" | "error") => void;
  getActiveNote: () => NoteDocument | null;
  openNote: (path: string) => void;
}

export interface CorePluginDef {
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  defaultEnabled: boolean;
}

export const CORE_PLUGINS: CorePluginDef[] = [
  {
    id: "graph",
    nameZh: "知识图谱 (Graph View)",
    nameEn: "Knowledge Graph",
    descZh: "全局与局部力导向双向链接关系图谱",
    descEn: "Global and local force-directed wikilink graph",
    defaultEnabled: true,
  },
  {
    id: "canvas",
    nameZh: "无限白板 (JSON Canvas)",
    nameEn: "Infinite Canvas",
    descZh: "兼容 Obsidian JSON Canvas 1.0 规范的可视化空间白板",
    descEn: "Obsidian-compatible JSON Canvas 1.0 infinite whiteboard",
    defaultEnabled: true,
  },
  {
    id: "databases",
    nameZh: "多维数据库与公式引擎",
    nameEn: "Databases & Formulas",
    descZh: "表格/看板/画廊/日历/列表 5 大视图、Relation/Rollup 与 Rust 公式",
    descEn: "Table, Board, Gallery, Calendar, List views with Rust formulas",
    defaultEnabled: true,
  },
  {
    id: "backlinks",
    nameZh: "反向链接与未链接提及",
    nameEn: "Backlinks & Unlinked Mentions",
    descZh: "实时追踪双链入链、出链与正文隐式提及",
    descEn: "Track incoming, outgoing, and unlinked text mentions",
    defaultEnabled: true,
  },
  {
    id: "daily_notes",
    nameZh: "每日日记与模板",
    nameEn: "Daily Notes & Templates",
    descZh: "一键创建或打开当日日记及套用自定义模板",
    descEn: "One-click daily journal notes and reusable templates",
    defaultEnabled: true,
  },
  {
    id: "converter",
    nameZh: "一键文档格式转换器",
    nameEn: "One-Click Format Converter",
    descZh: "离线互转 .md / .txt / .docx / .html / .csv / .pdf",
    descEn: "Offline bidirectional .md/.txt/.docx/.html/.csv/.pdf converter",
    defaultEnabled: true,
  },
  {
    id: "history_git",
    nameZh: "自动快照历史与 Git 同步",
    nameEn: "Snapshot History & Git Sync",
    descZh: "本地版本时间轴 Diff 回滚与原生 Git 仓库拉取推送",
    descEn: "Local version snapshots with diff/restore and native Git sync",
    defaultEnabled: true,
  },
  {
    id: "study_hub",
    nameZh: "学习中心（课程整理与速复习）",
    nameEn: "Study Hub (Course Notes & Quick Review)",
    descZh: "可选课程资料解析、出处溯源与 30 分钟速复习模块，关闭后隐藏学习中心入口",
    descEn: "Optional course material extraction and quick review module; zero UI footprint when off",
    defaultEnabled: true,
  },
  {
    id: "ai_copilot",
    nameZh: "AI 助手（自定义 API）",
    nameEn: "AI Copilot (Official / Relay / Ollama)",
    descZh: "行内 /ai 写作指令与全库 FTS5-RAG 智能问答，关闭后零界面占用",
    descEn: "Inline /ai commands and Vault FTS5-RAG chat; zero footprint when off",
    defaultEnabled: true,
  },
];

/**
 * Execute enabled external JS plugins from `.vellum/plugins/<id>/main.js`
 * and collect all commands they register into Vellum's Command Palette.
 */
export function loadExternalPlugins(
  manifests: PluginManifest[],
  ctx: Omit<PluginApiContext, "registerCommand">
): { commands: RegisteredCommand[]; errors: string[] } {
  const commands: RegisteredCommand[] = [];
  const errors: string[] = [];

  for (const plugin of manifests) {
    if (!plugin.enabled || !plugin.code) continue;
    try {
      const moduleObj: { exports: unknown } = { exports: {} };
      const runner = new Function("module", "exports", plugin.code);
      runner(moduleObj, moduleObj.exports);
      const registerFn =
        typeof moduleObj.exports === "function"
          ? moduleObj.exports
          : typeof (moduleObj.exports as Record<string, unknown>)?.default === "function"
            ? (moduleObj.exports as Record<string, unknown>).default
            : null;

      if (typeof registerFn === "function") {
        const api: PluginApiContext = {
          ...ctx,
          registerCommand: (cmd) => {
            commands.push({
              ...cmd,
              id: `${plugin.id}:${cmd.id}`,
            });
          },
        };
        registerFn(api);
      }
    } catch (err) {
      errors.push(`${plugin.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { commands, errors };
}
