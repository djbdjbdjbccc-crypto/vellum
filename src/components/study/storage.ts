import { vellumApi } from "../../lib/api";
import {
  type Course,
  type Page,
  type Part,
  type Role,
  type Source,
  uid,
  organize,
  outline,
  plain,
  labelId,
} from "./model";
export type FileItem = { name: string; file?: File; note?: string; role: Role };
export const supported = (name: string) => /\.(docx|pdf|pptx|txt|md)$/i.test(name);
export const limit = 32 * 1024 * 1024;
export function request<T>(root: string, op: string, data: Record<string, unknown> = {}) {
  return vellumApi.study<T>(root, { op, ...data });
}
export async function persist(root: string, data: Course) {
  data.updated = Date.now();
  const revision = await request<number>(root, "save", { revision: data.revision, id: data.id, data });
  return { ...data, revision };
}
export async function dropped(transfer: DataTransfer) {
  const entries = Array.from(transfer.items)
    .map((x) => x.webkitGetAsEntry?.())
    .filter((x): x is FileSystemEntry => !!x);
  if (!entries.length) return Array.from(transfer.files).map((file) => ({ file, name: file.name }));
  const all: { file: File; name: string }[] = [];
  async function walk(entry: FileSystemEntry) {
    if (entry.name.startsWith(".") || entry.name.startsWith("~$")) return;
    if (entry.isFile) {
      const file = await new Promise<File>((yes, no) => (entry as FileSystemFileEntry).file(yes, no));
      all.push({ file, name: entry.fullPath.slice(1) });
    } else {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const group = await new Promise<FileSystemEntry[]>((yes, no) => reader.readEntries(yes, no));
        if (!group.length) break;
        for (const part of group) await walk(part);
      }
    }
  }
  for (const entry of entries) await walk(entry);
  return all;
}
async function upload(root: string, s: Source, file: File) {
  const ext = supported(file.name) ? file.name.split(".").pop()!.toLowerCase() : "bin";
  if (file.size > limit) throw Error("超过 32 MiB，请拆分后重选");
  const step = 512 * 1024;
  for (let offset = 0; offset <= file.size; offset += step) {
    const chunk = await new Promise<string>((yes, no) => {
      const reader = new FileReader();
      reader.onload = () => yes(String(reader.result).split(",")[1]);
      reader.onerror = () => no(reader.error);
      reader.readAsDataURL(file.slice(offset, offset + step));
    });
    const key = await request<string | null>(root, "upload", {
      token: s.id,
      offset,
      size: file.size,
      chunk,
      ext,
    });
    if (key) return key;
  }
  throw Error("文件传输中断");
}
export async function download(root: string, s: Source) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (;;) {
    const { size, chunk } = await request<{ size: number; chunk: string }>(root, "download", {
      key: s.key,
      offset,
    });
    const bytes = Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0));
    parts.push(bytes);
    offset += bytes.length;
    if (offset >= size) break;
    if (!bytes.length) throw Error("文件传输中断");
  }
  const link = document.createElement("a");
  link.download = s.name.split("/").pop()!;
  link.href = URL.createObjectURL(new Blob(parts));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export type Extracts = Record<string, Part[]>;
export async function readSources(
  root: string,
  course: Course,
  extracts: Extracts,
  report: (s: string) => void,
) {
  for (const s of course.sources) {
    if (!s.key || s.archived || !s.count || extracts[s.key]) continue;
    try {
      const item = await request<{ parts: Part[]; missing: boolean }>(root, "read", { key: s.key });
      if (item.missing) report(s.name + " 原件丢失，已保留摘录，请重新导入");
      extracts[s.key] = item.parts;
    } catch (e) {
      report(s.name + " 请重新解析 · " + String(e));
    }
  }
}
export async function importFiles(
  root: string,
  course: Course,
  items: FileItem[],
  extracts: Extracts,
  report: (s: string) => void,
  update: (course: Course, extracts: Extracts) => void,
  stop: () => boolean,
  retry?: Source,
) {
  const files = new Map<string, File>();
  const queue = retry
    ? [{ ...retry, error: undefined }]
    : items.map<Source>((item) => {
        const id = uid();
        if (item.file) files.set(id, item.file);
        return { id, name: item.name, note: item.note, role: item.role, size: item.file?.size || 0 };
      });
  // Persist each archive before invoking parsers. A restart can resume from its immutable key.
  let current = {
    ...course,
    sources: [
      ...course.sources.filter((s) =>
        retry ? s.id !== retry.id : !(!s.key && items.some((f) => f.name === s.name)),
      ),
      ...queue,
    ],
  };
  const save = async () => {
    current = await persist(root, current);
    update(current, { ...extracts });
  };
  await save();
  let duplicates = 0,
    done = 0;
  for (const item of queue) {
    if (stop()) break;
    report("整理 " + (done + 1) + " / " + queue.length + " · " + item.name);
    const s = { ...item };
    current = { ...current, sources: current.sources.map((x) => (x.id === s.id ? s : x)) };
    try {
      if (!s.key) {
        if (s.note) s.key = await request<string>(root, "archive", { path: s.note });
        else if (files.has(s.id)) s.key = await upload(root, s, files.get(s.id)!);
        else throw Error("请重新选择原文件");
      }
    } catch (e) {
      s.error = String(e);
    }
    const match = s.key && current.sources.find((x) => x.id !== s.id && x.key === s.key);
    if (match) {
      duplicates++;
      current.sources = current.sources.filter((x) => x.id !== s.id);
      // Reimporting a whole folder must not reactivate superseded exam ranges.
    } else if (s.key) {
      await save();
      let parsed: Partial<Source>;
      try {
        parsed = await request<{ count: number; warnings: string[] }>(root, "parse", { key: s.key });
        delete extracts[s.key];
      } catch (e) {
        parsed = { error: String(e) };
      }
      current = {
        ...current,
        sources: current.sources.map((x) => (x.id === s.id ? { ...s, ...parsed } : x)),
      };
    }
    await readSources(root, current, extracts, report);
    await save();
    done++;
  }
  return {
    current,
    remaining: items.slice(done),
    summary: (stop() ? "已暂停 · " : "") + "处理 " + done + " 份，重复 " + duplicates + " 份",
  };
}

export async function publish(
  root: string,
  course: Course,
  extracts: Extracts,
  mode: "all" | "weak" | "copy",
  update: (course: Course) => void,
) {
  const cards = organize(course, extracts);
  if (!cards.length) return { course, errors: [], path: "" };
  let next = { ...course, pages: { ...course.pages } };
  const errors: string[] = [];
  const write = async (key: string, title: string, body: string) => {
    if (new TextEncoder().encode(body).length > 1500000) throw Error(title + " 内容过长，请先拆分章节");
    const page = await request<Page>(root, "publish", {
      folder: course.name,
      title: title.slice(0, 65),
      body,
      previous: mode === "copy" ? null : next.pages[key],
    });
    if (mode !== "copy") {
      next.pages[key] = page;
      next = await persist(root, next);
      update(next);
    }
    return page.path;
  };
  if (mode !== "all") {
    const subset =
      mode === "weak" ? cards.filter((c) => c.mark.grade === 1 || c.mark.grade === 2) : cards;
    if (!subset.length) throw Error("目前没有标为不会或模糊的条目");
    const title = mode === "weak" ? "薄弱点清单" : "复习提纲（对照稿）";
    return { course: next, errors, path: await write(mode, title, outline(title, subset)) };
  }
  const chapters = new Map<string, typeof cards>();
  for (const c of cards) {
    if (!chapters.has(c.chapter)) chapters.set(c.chapter, []);
    chapters.get(c.chapter)!.push(c);
  }
  const links: string[] = [];
  for (const [chapter, group] of chapters) {
    const key = labelId(chapter);
    try {
      await write(key, chapter, outline(chapter, group));
    } catch (e) {
      if (!/手写修改|未自动重建/.test(String(e))) throw e;
      errors.push(String(e));
    }
    const page = next.pages[key];
    if (page)
      links.push(
        "- [" +
          plain(chapter) +
          "](" +
          encodeURIComponent(page.path.split("/").pop()!) +
          ") · " +
          group.length +
          " 条",
      );
  }
  const body =
    "# " +
    plain(course.name) +
    " · 复习总览\n\n" +
    cards.length +
    " 条摘录 · " +
    cards.filter((c) => c.required).length +
    " 条老师明确要求\n\n" +
    links.join("\n") +
    "\n";
  try {
    await write("overview", "复习总览", body);
  } catch (e) {
    errors.push(String(e));
  }
  return { course: next, errors, path: next.pages.overview?.path || "" };
}
