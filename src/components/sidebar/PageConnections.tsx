import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Network, RefreshCw } from "lucide-react";
import { vellumApi } from "../../lib/api";
import { flushPages, refreshPages } from "../../lib/drafts";
import { openLinkedPage, pageTarget, safeWiki } from "../../lib/pageLinks";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { BacklinksPanelData, UnlinkedMention, NoteDocument } from "../../types/vellum";

export function PageConnections({ doc }: { doc: NoteDocument }) {
  const { revision, setRightTab, corePlugins, notify, vaultInfo, bumpRevision } = useWorkspaceStore();
  const root = vaultInfo?.root_path || "";
  const [data, set] = useState<BacklinksPanelData>();
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    let current = true;
    vellumApi
      .getBacklinks(doc.path)
      .then((result) => {
        if (current) {
          set(result);
          fail("");
        }
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [revision, doc.path, doc.updated_at]);
  const convert = async (item: UnlinkedMention) => {
    if (busy) return;
    pending(true);
    try {
      const path = item.source_path;
      if (!safeWiki(doc.path) || doc.path.includes("#"))
        throw Error("当前路径包含链接保留字符，请先重命名");
      await flushPages(root, false, new Set([path]));
      const src = await vellumApi.readNote(path);
      const lines = src.body.split("\n");
      const line = lines[item.line - 1];
      if (line?.trim() !== item.context) throw Error("来源已变化，请刷新后核对");
      const match = new RegExp(item.matched_term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu").exec(
        line,
      );
      if (!match) throw Error("未找到原来的文字");
      const label = match[0],
        target = pageTarget(doc.path);
      const link = "[[" + target + (target === label ? "" : "|" + label) + "]]";
      lines[item.line - 1] = line.slice(0, match.index) + link + line.slice(match.index + label.length);
      await vellumApi.saveNote(path, lines.join("\n"), src.properties, null, src.raw, root);
      refreshPages(root, [path]);
      bumpRevision();
      notify("已在「" + item.source_title + "」中添加链接", "success");
    } catch (e) {
      notify(String(e), "error");
    } finally {
      pending(false);
    }
  };
  return (
    <section className="page-connections">
      <header>
        <strong>页面关联</strong>
        {corePlugins.graph && (
          <button className="vellum-pill-btn" onClick={() => setRightTab("graph")}>
            <Network size={13} />
            查看关联图
          </button>
        )}
      </header>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button className="vellum-pill-btn" onClick={bumpRevision}>
            <RefreshCw size={13} />
            重新加载
          </button>
        </>
      ) : !data ? (
        <p>正在查找关联…</p>
      ) : (
        <>
          <h4>
            <ArrowDownLeft />
            引用此页 <span>{data.linked.length}</span>
          </h4>
          {!data.linked.length && <p>其他笔记链接到这里后，会显示引用的原文。</p>}
          {data.linked.map((b, i) => (
            <button
              key={i}
              className="connection-row"
              title={b.source_path + " · 第 " + b.line + " 行"}
              onClick={() =>
                openLinkedPage(b.source_path, b.source_title, {
                  mention: {
                    line: b.line,
                    context: b.context,
                    target: b.target_raw,
                    occurrence: data.linked
                      .slice(0, i)
                      .filter(
                        (x) =>
                          x.source_path === b.source_path &&
                          x.line === b.line &&
                          x.target_raw === b.target_raw,
                      ).length,
                  },
                })
              }
            >
              <strong>{b.source_title}</strong>
              <small>
                {b.source_path} · 第 {b.line} 行
              </small>
              <span>
                {b.context.replace(
                  /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
                  (_, path, label) => label || path,
                )}
              </span>
            </button>
          ))}
          <h4>
            <ArrowUpRight />
            此页链接到 <span>{data.outgoing.length}</span>
          </h4>
          {!data.outgoing.length && <p>选中正文里的文字，点「链接到页面」即可添加。</p>}
          {data.outgoing.map((o, i) => {
            const fragment = o.block_id ? "^" + o.block_id : o.heading || "";
            return (
              <button
                className="connection-row"
                key={i}
                disabled={!o.target_path}
                onClick={() =>
                  o.target_path && openLinkedPage(o.target_path, o.target_title, { fragment })
                }
              >
                <strong>
                  {o.target_title}
                  {o.block_id ? " · 段落" : o.heading ? " · " + o.heading : ""}
                </strong>
                <small>{o.target_path || "未找到唯一页面，点击正文中的链接选择"}</small>
              </button>
            );
          })}
          {data.unlinked.length > 0 && (
            <details>
              <summary>提到此页，尚未链接 · {data.unlinked.length}</summary>
              {data.unlinked.map((u, i) => (
                <div className="connection-row" key={i}>
                  <button
                    type="button"
                    className="link-source"
                    title={u.source_path}
                    onClick={() => openLinkedPage(u.source_path, u.source_title)}
                  >
                    {u.source_title}
                  </button>
                  <span>{u.context}</span>
                  <button className="vellum-pill-btn" disabled={busy} onClick={() => void convert(u)}>
                    在原文中添加链接
                  </button>
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
