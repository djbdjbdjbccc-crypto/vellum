export const shortcuts = {
  newNote: ["工作区", "新建笔记", "Alt+N"],
  daily: ["工作区", "打开日记", "Ctrl+Shift+D"],
  settings: ["工作区", "设置中心", "Ctrl+,"],
  theme: ["工作区", "切换主题", "Alt+Shift+T"],
  help: ["工作区", "快捷键速查表", "Ctrl+/"],
  palette: ["导航", "搜索与命令", "Ctrl+K", "Ctrl+P"],
  sidebar: ["导航", "切换左侧栏", "Ctrl+\\"],
  inspector: ["导航", "切换右侧检查器", "Ctrl+Shift+\\"],
  outline: ["导航", "页面大纲", "Ctrl+Shift+O"],
  graph: ["导航", "知识图谱", "Ctrl+Shift+G"],
  back: ["导航", "后退", "Alt+ArrowLeft"],
  forward: ["导航", "前进", "Alt+ArrowRight"],
  reopen: ["导航", "重新打开关闭的标签页", "Ctrl+Shift+T"],
  prev: ["导航", "上一个标签页", "Alt+["],
  next: ["导航", "下一个标签页", "Alt+]"],
  close: ["导航", "关闭当前标签页", "Alt+W"],
  focus: ["编辑排版", "专注写作", "Ctrl+Shift+F"],
  mode: ["编辑排版", "切换富块与源码", "Ctrl+E"],
  find: ["编辑排版", "页内查找", "Ctrl+F"],
  replace: ["编辑排版", "页内替换", "Ctrl+H"],
  save: ["编辑排版", "立即保存", "Ctrl+S"],
  duplicate: ["编辑排版", "复制当前块", "Ctrl+D"],
  moveUp: ["编辑排版", "上移块", "Alt+ArrowUp"],
  moveDown: ["编辑排版", "下移块", "Alt+ArrowDown"],
  larger: ["编辑排版", "增大字号", "Alt+="],
  smaller: ["编辑排版", "减小字号", "Alt+-"],
  link: ["编辑排版", "将选中的文字链接到页面", "Ctrl+Shift+K"],
} as const;
const bindings = new Map<string, keyof typeof shortcuts>();
for (const id of Object.keys(shortcuts) as (keyof typeof shortcuts)[]) {
  for (const key of shortcuts[id].slice(2)) bindings.set(key, id);
}
const symbols: Record<string, string> = {
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Slash: "/",
  Comma: ",",
};
export function composing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229;
}
export function shortcut(e: KeyboardEvent) {
  if (composing(e) || e.defaultPrevented || document.querySelector("dialog[open]")) return;
  if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
  const key = symbols[e.code] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return bindings.get(
    (e.ctrlKey || e.metaKey ? "Ctrl+" : "") +
      (e.altKey ? "Alt+" : "") +
      (e.shiftKey ? "Shift+" : "") +
      key,
  );
}
export function showShortcuts() {
  window.dispatchEvent(new Event("vellum:shortcuts"));
}
