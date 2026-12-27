import { useWorkspaceStore } from "../stores/useWorkspaceStore";

export function diskPath(root: string, rel = "") {
  root = root.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:)/i, "");
  const sep = /^(?:[a-z]:|\\)/i.test(root) ? "\\" : "/";
  const normalized = root.replace(/[\\/]/g, sep);
  return rel
    ? normalized.replace(/[\\/]+$/, "") + sep + rel.replace(/^[\\/]+/, "").replace(/[\\/]/g, sep)
    : normalized;
}
export function parentDir(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}
export async function copyPath(value: string) {
  const { notify } = useWorkspaceStore.getState();
  try {
    await navigator.clipboard.writeText(value);
    notify("已复制路径", "success");
  } catch {
    notify("无法写入剪贴板，请手动复制路径", "error");
  }
}
const key = (root: string) => "vellum.recent." + root;
export function recent(root: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(root)) || "[]");
    return Array.isArray(list)
      ? list.filter((p): p is string => typeof p === "string").slice(0, 12)
      : [];
  } catch {
    return [];
  }
}
export function remember(root: string, path?: string, map: Record<string, string> = {}) {
  if (!root) return;
  const list = recent(root).map((p) => map[p] ?? p);
  if (path) list.unshift(path);
  try {
    localStorage.setItem(key(root), JSON.stringify([...new Set(list)].slice(0, 12)));
  } catch {}
}
