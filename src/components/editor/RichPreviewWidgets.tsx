import React, { useEffect, useRef, useState } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { DatabaseView } from "../database/DatabaseView";

interface MathBlockProps {
  tex: string;
}

export const MathBlockView: React.FC<MathBlockProps> = ({ tex }) => {
  const rendered = (() => {
    try {
      return {
        ok: true as const,
        html: katex.renderToString(tex.trim(), {
          displayMode: true,
          throwOnError: false,
        }),
      };
    } catch {
      return { ok: false as const };
    }
  })();

  const boxStyle: React.CSSProperties = {
    margin: "12px 0",
    padding: "14px 18px",
    borderRadius: "var(--radius-md)",
    background: "var(--bg-subtle)",
    border: "1px solid var(--border-subtle)",
    overflowX: "auto",
    textAlign: "center",
  };

  if (!rendered.ok) {
    return (
      <div style={boxStyle}>
        <code>{tex}</code>
      </div>
    );
  }

  return <div style={boxStyle} dangerouslySetInnerHTML={{ __html: rendered.html }} />;
};

interface MermaidBlockProps {
  code: string;
  dark: boolean;
}

export const MermaidBlockView: React.FC<MermaidBlockProps> = ({ code, dark }) => {
  const [svg, setSvg] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);
  const idRef = useRef(`mmd_${Math.random().toString(36).slice(2, 9)}`);

  useEffect(() => {
    let mounted = true;
    import("mermaid")
      .then(({ default: mermaid }) => {
        if (!mounted) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "neutral",
        });
        return mermaid.render(idRef.current + "_" + (dark ? "d" : "l"), code.trim());
      })
      .then((res) => {
        if (mounted && res) {
          setSvg(res.svg);
          setErr(null);
        }
      })
      .catch((e) => {
        if (mounted) {
          setErr(String(e));
        }
      });
    return () => {
      mounted = false;
    };
  }, [code, dark]);

  if (err) {
    return (
      <div
        style={{
          padding: 12,
          borderRadius: "var(--radius-md)",
          background: "var(--danger-soft)",
          color: "var(--danger)",
          fontSize: 12,
        }}
      >
        Mermaid 渲染语法提示: {err}
      </div>
    );
  }

  return (
    <div
      style={{
        margin: "12px 0",
        padding: "16px",
        borderRadius: "var(--radius-md)",
        background: "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
        overflowX: "auto",
        display: "flex",
        justifyContent: "center",
      }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

interface EmbeddedBlocksProps {
  markdown: string;
  dark: boolean;
}

/**
 * Extracts and renders interactive live widgets for Notion-style `database-embed` blocks,
 * Mermaid diagrams, and KaTeX display formulas declared in the note.
 */
export const EmbeddedBlocksRenderer: React.FC<EmbeddedBlocksProps> = ({ markdown, dark }) => {
  const embeds: Array<
    | { kind: "db"; path: string; view?: string }
    | { kind: "mermaid"; code: string }
    | { kind: "math"; tex: string }
  > = [];

  const fenceRe = /```(database-embed|mermaid)\s*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(markdown)) !== null) {
    if (m[1] === "mermaid") {
      embeds.push({ kind: "mermaid", code: m[2] });
    } else if (m[1] === "database-embed") {
      const pathMatch = m[2].match(/path:\s*(.+)/);
      const viewMatch = m[2].match(/view:\s*(.+)/);
      if (pathMatch) {
        embeds.push({
          kind: "db",
          path: pathMatch[1].trim(),
          view: viewMatch?.[1]?.trim(),
        });
      }
    }
  }

  const mathRe = /\$\$\s*\n([\s\S]*?)\n\$\$/g;
  while ((m = mathRe.exec(markdown)) !== null) {
    embeds.push({ kind: "math", tex: m[1] });
  }

  if (embeds.length === 0) return null;

  return (
    <div
      style={{
        marginTop: 28,
        paddingTop: 20,
        borderTop: "1px solid var(--border-subtle)",
        display: "flex",
        flexDirection: "column",
        gap: 16,
      }}
    >
      <div
        style={{
          fontSize: 11.5,
          fontWeight: 600,
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.04em",
        }}
      >
        实时渲染块（内嵌数据库 · KaTeX 公式 · Mermaid 图表）
      </div>
      {embeds.map((item, idx) => {
        if (item.kind === "math") {
          return <MathBlockView key={`math-${idx}`} tex={item.tex} />;
        }
        if (item.kind === "mermaid") {
          return <MermaidBlockView key={`mmd-${idx}`} code={item.code} dark={dark} />;
        }
        return (
          <div
            key={`db-${idx}`}
            style={{
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-lg)",
              overflow: "hidden",
              background: "var(--bg-app)",
            }}
          >
            <DatabaseView dbPath={item.path} initialViewId={item.view} embedded />
          </div>
        );
      })}
    </div>
  );
};
