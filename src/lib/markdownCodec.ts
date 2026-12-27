import { closesFence, nextFence, openingFence, safeCodeFence } from "./markdownFences.ts";

/**
 * Clean bidirectional Markdown <-> HTML codec designed for TipTap rich blocks + Obsidian syntax.
 * Handles headings, lists, checklists, tables, callouts, toggles, math blocks, mermaid,
 * database-embed blocks, code blocks, inline formatting, [[wikilinks]], ![[embeds]], and #tags.
 */

export function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unescapeHtml(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function inlineMdToHtml(md: string): string {
  // Do not run emphasis rules over URLs, attributes or code. Choose a token
  // that is absent from the line so literal placeholder text also survives.
  let prefix = "\uE000";
  while (md.includes(prefix)) prefix += "\uE000";
  const slots: string[] = [];
  const slot = (html: string) => prefix + (slots.push(html) - 1) + "\uE001";
  let out = escapeHtml(md);
  out = out.replace(/\x60([^\x60]+)\x60/g, (_, code) => slot("<code>" + code + "</code>"));
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, label: string, url: string) => {
    const width = label.match(/\|(\d{1,4})$/);
    const alt = width ? label.slice(0, -width[0].length) : label;
    const attr = width ? ' width="' + width[1] + '"' : "";
    const src = url.startsWith("assets/") ? "/api/" + url : url;
    return slot('<img src="' + src + '" alt="' + alt + '"' + attr + " />");
  });
  out = out.replace(/(!?)\[\[([^\[\]]+)\]\]/g, (_, bang, inner) => {
    const [targetPart, alias] = unescapeHtml(inner).split("|");
    const label = (alias || targetPart).trim();
    const target = targetPart.trim();
    const cls = bang ? "vellum-embed-chip" : "vellum-wikilink";
    return slot(
      `<a href="vellum-wikilink://${encodeURIComponent(target)}" class="${cls}" data-wikilink="${escapeHtml(target)}" data-embed="${bang ? "true" : "false"}">${escapeHtml(bang ? "↗ " + label : label)}</a>`,
    );
  });
  out = out.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_, text, url) => slot('<a href="' + url + '">') + text + slot("</a>"),
  );
  out = out.replace(/&lt;u&gt;(.*?)&lt;\/u&gt;/g, "<u>$1</u>");
  out = out.replace(/==(.+?)==/g, "<mark>$1</mark>");
  out = out.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/~~(.+?)~~/g, "<s>$1</s>");
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
  const token = new RegExp(prefix + "(\\d+)\\uE001", "g");
  return out.replace(token, (_, i) => slots[Number(i)]);
}

function splitRow(row: string) {
  const cells: string[] = [];
  let current = "",
    wiki = false,
    code = false;
  const text = row.trim().slice(1).replace(/\|$/, "");
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith("\\|", i)) {
      current += "|";
      i++;
      continue;
    }
    if (text.startsWith("[[", i)) wiki = true;
    if (text.startsWith("]]", i)) wiki = false;
    if (text[i] === "`") code = !code;
    if (text[i] === "|" && !wiki && !code) {
      cells.push(current.trim());
      current = "";
    } else current += text[i];
  }
  return [...cells, current.trim()];
}

function listItem(line: string) {
  const m = /^(\s*)([-+*]|\d+\.)(?:\s+(?:\[([ xX])\](?:\s+|$))?)(.*)$/.exec(line);
  if (!m) return null;
  return {
    indent: m[1].length,
    contentIndent: m[1].length + m[2].length + 1,
    kind: m[3] ? "task" : m[2].endsWith(".") ? "ol" : "ul",
    checked: m[3] !== " ",
    start: parseInt(m[2], 10),
    text: m[4],
  };
}

// Equal columns keep the original marker; other widths store the left percentage.
const columnsStart = /^<!-- vellum:columns(?: (2\d|[3-7]\d|80))? -->$/;
export function layoutProblem(md: string) {
  const stack: boolean[] = [];
  let fenced = "";
  for (const line of md.split(/\r?\n/)) {
    const text = line.trim();
    fenced = nextFence(line, fenced);
    if (fenced || !text.startsWith("<!-- vellum:")) continue;
    if (columnsStart.test(text) && stack.length < 12) stack.push(false);
    else if (text === "<!-- vellum:next -->" && stack.at(-1) === false) stack[stack.length - 1] = true;
    else if (text === "<!-- vellum:end -->" && stack.at(-1)) stack.pop();
    else return true;
  }
  return stack.length !== 0;
}

export function markdownToEditorHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;
  const brokenLayout = layoutProblem(markdown);
  let last = -1;
  while (i < lines.length) {
    if (last === i) throw Error("无法解析第 " + (i + 1) + " 行");
    last = i;
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code blocks (including mermaid & database-embed)
    const marker = openingFence(line);
    if (marker) {
      const lang = trimmed.slice(marker.length).trim();
      const indent = line.search(/\S/);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closesFence(lines[i], marker)) {
        const row = lines[i++];
        codeLines.push(row.slice(Math.min(indent, row.length - row.trimStart().length)));
      }
      if (i < lines.length) i++;
      const codeText = escapeHtml(codeLines.join("\n"));
      blocks.push(`<pre><code class="language-${escapeHtml(lang || "text")}">${codeText}</code></pre>`);
      continue;
    }

    // Display math block $$ ... $$
    if (trimmed === "$$") {
      const mathLines: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== "$$") {
        mathLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(`<pre><code class="language-math">${escapeHtml(mathLines.join("\n"))}</code></pre>`);
      continue;
    }

    const columns = trimmed.match(columnsStart);
    if (columns && !brokenLayout) {
      let depth = 0;
      let right = false;
      let fenced = "";
      const sides: string[][] = [[], []];
      i++;
      while (i < lines.length) {
        const row = lines[i++];
        fenced = nextFence(row, fenced);
        if (!fenced && columnsStart.test(row.trim())) depth++;
        if (!fenced && row.trim() === "<!-- vellum:end -->") {
          if (!depth) break;
          depth--;
        }
        if (!fenced && !depth && row.trim() === "<!-- vellum:next -->") {
          right = true;
          continue;
        }
        sides[Number(right)].push(row);
      }
      blocks.push(
        (columns[1] ? '<div data-columns data-ratio="' + columns[1] + '">' : "<div data-columns>") +
          sides
            .map((side) => "<div data-column>" + markdownToEditorHtml(side.join("\n")) + "</div>")
            .join("") +
          "</div>",
      );
      continue;
    }
    if (/^<details[ >]/i.test(trimmed)) {
      let raw = line;
      i++;
      let level = 1;
      while (i < lines.length && !raw.endsWith("</details>") && level > 0) {
        const row = lines[i++];
        if (row.trim().startsWith("<details")) level++;
        if (row.trim() === "</details>") level--;
        raw += "\n" + row;
        if (level && row.trim() === "</details>") raw += "\n";
      }
      const match = /^<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*)<\/details>\s*$/i.exec(
        raw.trim(),
      );
      if (match)
        blocks.push(
          "<details><summary>" +
            inlineMdToHtml(match[1]) +
            "</summary>" +
            markdownToEditorHtml(match[2].trim()) +
            "</details>",
        );
      else blocks.push("<p>" + escapeHtml(raw).replace(/\n/g, "<br>") + "</p>");
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push("<hr />");
      i++;
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      blocks.push(`<h${level}>${inlineMdToHtml(hMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote / Obsidian Callout (`> [!tip] Title`)
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const pHtml = qLines
        .filter((l) => l.length > 0)
        .map((l) => `<p>${inlineMdToHtml(l)}</p>`)
        .join("");
      blocks.push(`<blockquote>${pHtml || "<p></p>"}</blockquote>`);
      continue;
    }

    // Markdown table
    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      i + 1 < lines.length &&
      /^\|(?:\s*:?-+:?\s*\|)+$/.test(lines[i + 1].trim())
    ) {
      const tblRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = splitRow(lines[i]);
        tblRows.push(cells);
        i++;
      }
      if (tblRows.length >= 2) {
        const cellHtml = (value: string) => inlineMdToHtml(value).replace(/&lt;br\s*\/?&gt;/gi, "<br>");
        const header = tblRows[0];
        const bodyRows = tblRows.slice(2);
        const headHtml = `<tr>${header.map((c) => `<th><p>${cellHtml(c)}</p></th>`).join("")}</tr>`;
        const bodyHtml = bodyRows
          .map((r) => `<tr>${r.map((c) => `<td><p>${cellHtml(c)}</p></td>`).join("")}</tr>`)
          .join("");
        blocks.push(`<table><tbody>${headHtml}${bodyHtml}</tbody></table>`);
        continue;
      }
    }

    const first = listItem(line);
    if (first) {
      const items: string[] = [];
      while (i < lines.length) {
        const item = listItem(lines[i]);
        if (!item || item.indent !== first.indent || item.kind !== first.kind) break;
        i++;
        const nested: string[] = [];
        while (i < lines.length) {
          const row = lines[i];
          const indent = row.search(/\S/);
          if (indent < 0) {
            let next = i + 1;
            while (next < lines.length && !lines[next].trim()) next++;
            if (next === lines.length || lines[next].search(/\S/) <= item.indent) break;
            while (i < next) nested.push(lines[i++].slice(item.contentIndent));
            continue;
          }
          if (indent <= item.indent) break;
          // Each recursive level owns only its list prefix, never the code's own indentation.
          nested.push(row.slice(Math.min(indent, item.contentIndent)));
          i++;
        }
        const attr =
          item.kind === "task" ? ' data-type="taskItem" data-checked="' + item.checked + '"' : "";
        items.push(
          "<li" +
            attr +
            "><p>" +
            inlineMdToHtml(item.text) +
            "</p>" +
            (nested.length ? markdownToEditorHtml(nested.join("\n")) : "") +
            "</li>",
        );
      }
      const tag = first.kind === "ol" ? "ol" : "ul";
      blocks.push(
        "<" +
          tag +
          (tag === "ol" && first.start !== 1 ? ' start="' + first.start + '"' : "") +
          (first.kind === "task" ? ' data-type="taskList"' : "") +
          ">" +
          items.join("") +
          "</" +
          tag +
          ">",
      );
      continue;
    }

    // Paragraph (join contiguous non-blank lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(?:<!-- vellum:|<details|#{1,6}\s|[-*+]\s|\d+\.\s|>|`{3,}|~{3,}|\$\$|\||---|\*\*\*)/.test(
        lines[i].trim(),
      )
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(`<p>${inlineMdToHtml(paraLines.join("\n")).replace(/\n/g, "<br>")}</p>`);
  }

  return blocks.join("") || "<p></p>";
}

/**
 * Convert TipTap HTML back into clean, human-readable Markdown preserving wikilinks,
 * callouts, task lists, tables, math blocks, mermaid, and database-embed fences.
 */
export function editorHtmlToMarkdown(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const parts: string[] = [];

  for (const node of Array.from(doc.body.childNodes)) {
    const md = serializeBlock(node);
    if (md !== null) {
      parts.push(md);
    }
  }
  return parts.join("\n\n").replace(/\n+$/, "") + "\n";
}

function serializeBlock(node: ChildNode): string | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node.textContent?.trim();
    return t ? t : null;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    return `${"#".repeat(level)} ${serializeInline(el).trim()}`;
  }
  const children = () => Array.from(el.children).map(serializeBlock).join("\n\n");
  if (el.hasAttribute("data-columns"))
    return (
      "<!-- vellum:columns" +
      (el.dataset.ratio && el.dataset.ratio !== "50" ? " " + el.dataset.ratio : "") +
      " -->\n\n" +
      Array.from(el.children).map(serializeBlock).join("\n\n<!-- vellum:next -->\n\n") +
      "\n\n<!-- vellum:end -->"
    );
  if (el.hasAttribute("data-column")) return children();
  if (tag === "details")
    return (
      "<details>\n<summary>" +
      serializeInline(el.children[0] as HTMLElement) +
      "</summary>\n\n" +
      Array.from(el.children).slice(1).map(serializeBlock).join("\n\n") +
      "\n\n</details>"
    );
  if (tag === "img")
    return (
      "![" +
      (el.getAttribute("alt") || "") +
      "](" +
      (el.getAttribute("src") || "").replace(/^\\?\/api\/assets\//, "assets/") +
      ")"
    );
  if (tag === "p") {
    return serializeInline(el).trim();
  }
  if (tag === "hr") {
    return "---";
  }
  if (tag === "pre") {
    const codeEl = el.querySelector("code");
    const cls = codeEl?.className || "";
    const langMatch = cls.match(/language-([\w-]+)/);
    const lang = langMatch ? langMatch[1] : "";
    const content = codeEl?.textContent || el.textContent || "";
    if (lang === "math") {
      return `$$\n${content.trim()}\n$$`;
    }
    const fence = safeCodeFence(content);
    return `${fence}${lang === "text" ? "" : lang}\n${content}\n${fence}`;
  }
  if (tag === "blockquote") {
    const innerBlocks: string[] = [];
    for (const child of Array.from(el.childNodes)) {
      const m = serializeBlock(child);
      if (m !== null) innerBlocks.push(m);
    }
    return innerBlocks
      .join("\n")
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
  }
  if (tag === "ul") {
    const isTask = el.getAttribute("data-type") === "taskList";
    const lines: string[] = [];
    for (const li of Array.from(el.children)) {
      const checked = li.getAttribute("data-checked") === "true";
      const text = serializeListItem(li as HTMLElement);
      if (isTask) {
        lines.push(`- [${checked ? "x" : " "}] ${text}`);
      } else {
        lines.push(`- ${text}`);
      }
    }
    return lines.join("\n");
  }
  if (tag === "ol") {
    const lines: string[] = [];
    Array.from(el.children).forEach((li, idx) => {
      const prefix = `${idx + Number(el.getAttribute("start") ?? 1)}. `;
      lines.push(prefix + serializeListItem(li as HTMLElement, " ".repeat(prefix.length)));
    });
    return lines.join("\n");
  }
  if (tag === "table") {
    const rows = Array.from(el.querySelectorAll("tr"));
    if (!rows.length) return null;
    const mdRows = rows.map((tr) =>
      Array.from(tr.children).map((cell) =>
        Array.from(cell.children)
          .map((block) => serializeInline(block as HTMLElement))
          .join("\n")
          .trim()
          .replace(/\n/g, "<br>")
          .replace(/\|/g, "\\|"),
      ),
    );
    const colCount = Math.max(...mdRows.map((r) => r.length), 1);
    const lines: string[] = [];
    mdRows.forEach((r, idx) => {
      const padded = [...r];
      while (padded.length < colCount) padded.push("");
      lines.push(`| ${padded.join(" | ")} |`);
      if (idx === 0) {
        lines.push(`| ${Array(colCount).fill("---").join(" | ")} |`);
      }
    });
    return lines.join("\n");
  }
  return serializeInline(el).trim() || null;
}

function serializeListItem(li: HTMLElement, indent = "  "): string {
  const parts: string[] = [];
  for (const child of Array.from(li.childNodes)) {
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      (child as HTMLElement).tagName.toLowerCase() === "label"
    ) {
      continue; // skip TipTap checkbox <label> wrapper
    }
    if (child.nodeType === Node.ELEMENT_NODE) {
      const c = child as HTMLElement;
      const t = c.tagName.toLowerCase();
      if (t === "div") {
        parts.push(serializeListItem(c, indent));
      } else if (t === "p") {
        parts.push(serializeInline(c).trim());
      } else if (t === "ul" || t === "ol" || t === "pre") {
        const nested = serializeBlock(c);
        if (nested) {
          parts.push(
            "\n" +
              nested
                .split("\n")
                .map((l) => l ? indent + l : "")
                .join("\n"),
          );
        }
      } else {
        parts.push(serializeInline(c).trim());
      }
    } else if (child.nodeType === Node.TEXT_NODE) {
      const txt = child.textContent?.trim();
      if (txt) parts.push(txt);
    }
  }
  return parts.filter(Boolean).reduce((text, part) =>
    text && !part.startsWith("\n") ? text + " " + part : text + part, "");
}

function serializeInline(el: HTMLElement): string {
  let out = "";
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent || "";
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const c = child as HTMLElement;
      const tag = c.tagName.toLowerCase();
      const inner = serializeInline(c);
      if (tag === "u") {
        out += "<u>" + inner + "</u>";
      } else if (tag === "strong" || tag === "b") {
        out += `**${inner}**`;
      } else if (tag === "em" || tag === "i") {
        out += `*${inner}*`;
      } else if (tag === "s" || tag === "del" || tag === "strike") {
        out += `~~${inner}~~`;
      } else if (tag === "mark") {
        out += `==${inner}==`;
      } else if (tag === "code") {
        out += `\`${c.textContent || ""}\``;
      } else if (tag === "br") {
        out += "\n";
      } else if (tag === "img") {
        const rawSrc = c.getAttribute("src") || "";
        const src = rawSrc.startsWith("/api/assets/") ? rawSrc.replace(/^\/api\//, "") : rawSrc;
        const alt = c.getAttribute("alt") || "";
        const width = c.getAttribute("width");
        out += `![${alt}${width ? "|" + width : ""}](${src})`;
      } else if (tag === "a") {
        const href = c.getAttribute("href") || "";
        const wikiTarget = c.getAttribute("data-wikilink");
        const isEmbed = c.getAttribute("data-embed") === "true";
        if (wikiTarget || href.startsWith("vellum-wikilink://")) {
          const target = wikiTarget || decodeURIComponent(href.replace("vellum-wikilink://", ""));
          const cleanLabel = inner.replace(/^↗\s*/, "").trim();
          const prefix = isEmbed ? "!" : "";
          if (cleanLabel && cleanLabel !== target) {
            out += `${prefix}[[${target}|${cleanLabel}]]`;
          } else {
            out += `${prefix}[[${target}]]`;
          }
        } else {
          out += `[${inner}](${href})`;
        }
      } else {
        out += inner;
      }
    }
  }
  return out;
}
