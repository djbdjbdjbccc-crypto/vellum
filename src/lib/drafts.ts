import { useEffect, useMemo, useSyncExternalStore } from "react";
import { vellumApi } from "./api";
import type { NoteDocument } from "../types/vellum";
import { layoutProblem } from "./markdownCodec";

type Draft = {
  base: NoteDocument;
  body: string;
  props: Record<string, unknown>;
  source?: string;
};
type Snapshot = {
  draft?: Draft;
  status: "loading" | "saving" | "saved" | "error" | "conflict";
  message?: string;
  disk?: NoteDocument;
  warning?: string;
};

const sessions = new Map<string, PageSession>();
const initial = (base: NoteDocument): Draft => ({ base, body: base.body, props: base.properties });
const bodyOf = (raw: string) => raw.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\r?\n?/, "");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Each tab subscribes to the same immutable draft. The timer belongs to the
// session, not the editor, so tab unmounts never cancel pending edits.
export class PageSession {
  state: Snapshot = { status: "loading" };
  listeners = new Set<() => void>();
  timer?: number;
  saving?: Promise<void>;
  reading = 0;
  private cached?: string;
  key: string;
  path: string;
  root: string;
  constructor(root: string, path: string, key: string) {
    this.key = key;
    this.root = root;
    this.path = path;
    try {
      const text = localStorage.getItem(key);
      if (text) {
        const draft: Draft = JSON.parse(text);
        this.cached = text;
        // In source mode the body is already present in the Markdown buffer.
        if (draft.source !== undefined && draft.body === undefined) draft.body = bodyOf(draft.source);
        if (draft.base.path === path)
          this.state = { draft, status: "conflict", message: "发现未保存的草稿，请核对后恢复" };
      }
    } catch {
      this.state.warning = "本地草稿存储不可用";
    }
  }
  get = () => this.state;
  publish(next: Snapshot) {
    this.state = next;
    this.listeners.forEach((f) => f());
  }
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
      if (!this.listeners.size) {
        void this.flush();
        window.setTimeout(() => {
          if (!this.listeners.size && this.state.status === "saved" && sessions.get(this.key) === this)
            sessions.delete(this.key);
        }, 30000);
      }
    };
  };
  async read() {
    const ticket = ++this.reading;
    try {
      const disk = await vellumApi.readNote(this.path);
      if (ticket !== this.reading || this.saving) return;
      const { draft, status } = this.state;
      if (status === "conflict") {
        this.publish({ ...this.state, disk });
        return;
      }
      if (draft && (status !== "saved" || draft.base.raw === disk.raw)) return;
      this.publish({ draft: initial(disk), status: "saved" });
    } catch (e) {
      if (ticket === this.reading && !this.saving)
        this.publish({
          ...this.state,
          status: this.state.draft ? "conflict" : "error",
          disk: undefined,
          message: String(e),
        });
    }
  }
  persist(draft: Draft) {
    try {
      const text = JSON.stringify(draft.source === undefined ? draft : { ...draft, body: undefined });
      localStorage.setItem(this.key, text);
      this.cached = text;
    } catch {
      return "未能缓存草稿，请在离开前确认已保存";
    }
  }
  edit(patch: Partial<Draft>) {
    if (!this.state.draft) return;
    const draft = { ...this.state.draft, ...patch };
    const warning = this.persist(draft);
    clearTimeout(this.timer);
    if (this.state.status === "conflict") {
      this.publish({ ...this.state, draft, warning });
      return;
    }
    this.publish({ draft, status: "saving", warning });
    this.timer = window.setTimeout(() => void this.flush(), 400);
  }
  property(patch: Record<string, unknown>) {
    const draft = this.state.draft;
    if (!draft || draft.source !== undefined) return;
    const props = { ...draft.props, ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete props[key];
    this.edit({ props });
  }
  raw(text: string) {
    this.edit({ source: text, body: bodyOf(text) });
  }
  sourcePreview() {
    const d = this.state.draft;
    if (!d) return "";
    if (d.source !== undefined) return d.source;
    return (
      "---\n" +
      Object.entries(d.props)
        .map(([k, v]) => JSON.stringify(k) + ": " + JSON.stringify(v))
        .join("\n") +
      "\n---\n\n" +
      d.body
    );
  }
  clearCache() {
    try {
      // Another window may already have cached a newer draft of this page.
      if (this.cached && localStorage.getItem(this.key) === this.cached) localStorage.removeItem(this.key);
      this.cached = undefined;
    } catch {}
  }
  async saveNow() {
    if (this.state.status === "error" && this.state.draft) {
      await this.saving;
      if (this.state.status === "error") this.edit({});
    }
    return this.flush();
  }
  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
    if (!this.saving && this.state.status === "saving" && this.state.draft) {
      this.saving = this.drain().finally(() => {
        this.saving = undefined;
        // read() ignores responses while writing. Start conflict comparison only after releasing the writer.
        if (this.state.status === "conflict") void this.read();
      });
    }
    await this.saving;
    return this.state.status === "saved";
  }
  async drain() {
    while (this.state.status === "saving" && this.state.draft) {
      const sent = this.state.draft;
      this.reading++;
      try {
        if (layoutProblem(sent.body)) throw Error("分栏标记不完整，请先在源码中修复");
        const saved = await vellumApi.saveNote(
          this.path,
          sent.body,
          sent.props,
          sent.source,
          sent.base.raw,
          this.root,
        );
        const latest: Draft = this.state.draft;
        if (sent === latest) {
          this.clearCache();
          this.publish({ draft: initial(saved), status: "saved" });
        } else {
          // Preserve external edits that were merged into this acknowledgement.
          const conflictingKey = Object.keys({ ...latest.props, ...sent.props }).find(
            (key) =>
              !same(latest.props[key], sent.props[key]) &&
              !same(sent.props[key], saved.properties[key]) &&
              !same(latest.props[key], saved.properties[key]),
          );
          if (
            conflictingKey ||
            (latest.body !== sent.body && saved.body !== sent.body && latest.body !== saved.body)
          ) {
            throw Error("CONFLICT: 保存期间页面又发生了变化");
          }
          const props = { ...saved.properties };
          for (const key of new Set([...Object.keys(sent.props), ...Object.keys(latest.props)])) {
            if (same(latest.props[key], sent.props[key])) continue;
            if (key in latest.props) props[key] = latest.props[key];
            else delete props[key];
          }
          const draft = {
            ...latest,
            base: saved,
            props,
            body: latest.body === sent.body ? saved.body : latest.body,
          };
          this.publish({ status: "saving", draft, warning: this.persist(draft) });
        }
      } catch (e) {
        const message = String(e);
        const conflict = message.includes("CONFLICT:");
        this.publish({ ...this.state, status: conflict ? "conflict" : "error", message });
        return;
      }
    }
  }
  resolve(useDisk: boolean, manual?: string) {
    const { disk, draft } = this.state;
    if (!draft || !disk) return;
    if (useDisk) {
      this.clearCache();
      this.publish({ draft: initial(disk), status: "saved" });
    } else {
      const local = { ...draft, base: disk };
      this.publish({ draft: local, status: "saving" });
      if (manual !== undefined) this.raw(manual);
      else this.edit({});
      void this.flush();
    }
  }
}

export function sessionFor(root: string, path: string) {
  const key = "vellum:draft:" + JSON.stringify([root, path]);
  let session = sessions.get(key);
  if (!session) {
    session = new PageSession(root, path, key);
    sessions.set(key, session);
  }
  return session;
}

export function usePage(root: string, path: string) {
  const session = useMemo(() => sessionFor(root, path), [root, path]);
  const snapshot = useSyncExternalStore(session.subscribe, session.get);
  useEffect(() => {
    void session.read();
  }, [session]);
  return { session, ...snapshot };
}

export function dropSessions(root: string, paths: string[]) {
  if (!root || !paths.length) return;
  const matchesTarget = (candidate: string) =>
    paths.some((p) => candidate === p || candidate.startsWith(p + "/"));

  for (const [k, s] of sessions.entries()) {
    if (s.root === root && matchesTarget(s.path)) {
      clearTimeout(s.timer);
      s.reading++;
      s.clearCache();
      sessions.delete(k);
    }
  }

  try {
    const prefix = "vellum:draft:";
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      try {
        const parsed = JSON.parse(k.slice(prefix.length));
        if (
          Array.isArray(parsed) &&
          parsed[0] === root &&
          typeof parsed[1] === "string" &&
          matchesTarget(parsed[1])
        ) {
          toRemove.push(k);
        }
      } catch {}
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {}
}

export function refreshPages(root: string, paths?: string[]) {
  for (const s of sessions.values())
    if (s.root === root && s.listeners.size && (!paths || paths.includes(s.path))) void s.read();
}

export async function flushPages(root: string, allowConflict = false, paths?: Set<string>) {
  for (const s of sessions.values()) {
    if (
      s.root === root &&
      (!paths || paths.has(s.path)) &&
      s.state.draft &&
      !(allowConflict && s.state.status === "conflict") &&
      !(await s.flush())
    )
      throw Error("请先处理未保存的页面：" + s.path);
  }
}
