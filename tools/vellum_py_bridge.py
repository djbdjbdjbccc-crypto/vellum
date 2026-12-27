#!/usr/bin/env python3
"""
Vellum Polyglot Python 3.13 Sidecar Engine (Zero External Dependencies).

Provides high-value capabilities complementing the Rust core:
  1. Extended office/ebook format imports: .xlsx (Excel -> Notion DB / MD),
     .pptx (PowerPoint slides & notes -> MD), .epub (chapters -> MD), .odt -> MD.
  2. Notion Export ZIP migration (strips 32-char hex UUID suffixes, converts
     relative links to [[wikilinks]], turns CSV tables into Vellum databases,
     and copies embedded images into assets/).
  3. Native Microsoft Excel (.xlsx) workbook exporter for Vellum Databases.
  4. Deep Vault Health Auditor (broken wikilinks, orphan notes, unused assets,
     duplicate titles, hub ranking, tag/folder analytics).

Invoked by Vellum Rust backend via:
    py -3 tools/vellum_py_bridge.py <subcommand> [args...]
Outputs clean UTF-8 JSON to stdout.
"""

from __future__ import annotations

import base64
import csv
import html
import io
import json
import os
import re
import sys
import uuid
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote

# Ensure UTF-8 stdout/stderr on Windows
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


# ─── Utilities ───────────────────────────────────────────────────────────────

def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*]+', "_", name.strip()).strip(".")
    return cleaned or "Untitled"


def strip_notion_uuid(name: str) -> str:
    """Strip Notion's trailing 32-char hex UUID (e.g. 'Roadmap 4a9b...12ef' -> 'Roadmap')."""
    return re.sub(r"\s+[0-9a-fA-F]{32}$", "", name).strip() or name


def xml_escape(text: str) -> str:
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def ensure_unique_path(base_dir: Path, stem: str, ext: str = ".md") -> Path:
    safe = sanitize_filename(stem)
    candidate = base_dir / f"{safe}{ext}"
    idx = 2
    while candidate.exists():
        candidate = base_dir / f"{safe} {idx}{ext}"
        idx += 1
    return candidate


def write_note_with_frontmatter(
    dest_path: Path, title: str, body: str, extra_props: dict[str, Any] | None = None
) -> None:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    props: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "title": title,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    if extra_props:
        props.update(extra_props)

    lines = ["---"]
    for k, v in props.items():
        if v is None:
            continue
        if isinstance(v, bool):
            lines.append(f"{k}: {'true' if v else 'false'}")
        elif isinstance(v, (int, float)):
            lines.append(f"{k}: {v}")
        elif isinstance(v, list):
            lines.append(f"{k}:")
            for item in v:
                lines.append(f"  - {json.dumps(str(item), ensure_ascii=False)}")
        else:
            lines.append(f"{k}: {json.dumps(str(v), ensure_ascii=False)}")
    lines.append("---\n")
    dest_path.write_text("\n".join(lines) + body, encoding="utf-8")


# ─── 1. Excel (.xlsx) Reader & Writer (Pure Stdlib OOXML) ────────────────────

def _col_letters_to_index(ref: str) -> int:
    letters = "".join(ch for ch in ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _index_to_col_letters(idx: int) -> str:
    res = ""
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def parse_xlsx_sheets(xlsx_bytes: bytes) -> list[tuple[str, list[list[str]]]]:
    """Parse all worksheets of an .xlsx file into [(sheet_name, rows), ...]."""
    sheets: list[tuple[str, list[list[str]]]] = []
    with zipfile.ZipFile(io.BytesIO(xlsx_bytes)) as zf:
        # Shared strings
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    parts = [
                        t.text or ""
                        for t in si.iter()
                        if t.tag.endswith("}t") or t.tag == "t"
                    ]
                    shared_strings.append("".join(parts))

        # Sheet names & order from workbook.xml
        sheet_names: list[str] = []
        if "xl/workbook.xml" in zf.namelist():
            wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
            for elem in wb_root.iter():
                if elem.tag.endswith("}sheet") or elem.tag == "sheet":
                    sheet_names.append(elem.attrib.get("name", f"Sheet{len(sheet_names)+1}"))

        sheet_files = sorted(
            [n for n in zf.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n)],
            key=lambda s: int(re.search(r"(\d+)\.xml$", s).group(1)),
        )

        for idx, sf in enumerate(sheet_files):
            name = sheet_names[idx] if idx < len(sheet_names) else f"Sheet{idx + 1}"
            s_root = ET.fromstring(zf.read(sf))
            rows: list[list[str]] = []
            for row_el in s_root.iter():
                if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                    continue
                row_map: dict[int, str] = {}
                max_col = -1
                for cell in row_el:
                    if not (cell.tag.endswith("}c") or cell.tag == "c"):
                        continue
                    ref = cell.attrib.get("r", "")
                    col_idx = _col_letters_to_index(ref) if ref else (max_col + 1)
                    max_col = max(max_col, col_idx)
                    c_type = cell.attrib.get("t", "")
                    val = ""
                    if c_type == "inlineStr":
                        val = "".join(
                            t.text or ""
                            for t in cell.iter()
                            if t.tag.endswith("}t") or t.tag == "t"
                        )
                    else:
                        v_el = next(
                            (ch for ch in cell if ch.tag.endswith("}v") or ch.tag == "v"),
                            None,
                        )
                        if v_el is not None and v_el.text is not None:
                            if c_type == "s":
                                s_idx = int(v_el.text)
                                val = (
                                    shared_strings[s_idx]
                                    if 0 <= s_idx < len(shared_strings)
                                    else v_el.text
                                )
                            elif c_type == "b":
                                val = "true" if v_el.text == "1" else "false"
                            else:
                                val = v_el.text
                    row_map[col_idx] = val.strip()
                if max_col >= 0:
                    row_list = [row_map.get(c, "") for c in range(max_col + 1)]
                    if any(cell != "" for cell in row_list):
                        rows.append(row_list)
            if rows:
                sheets.append((name, rows))
    return sheets


def build_xlsx_bytes(sheet_name: str, headers: list[str], rows: list[list[Any]]) -> bytes:
    """Build a genuine, standards-compliant Microsoft Excel (.xlsx) workbook."""
    safe_sheet = re.sub(r"[\[\]:*?/\\]", "_", sheet_name)[:31] or "Data"

    row_xml_parts: list[str] = []
    # Header row (style s="1" bold shaded)
    h_cells = []
    for c_idx, h in enumerate(headers):
        ref = f"{_index_to_col_letters(c_idx)}1"
        h_cells.append(
            f'<c r="{ref}" t="inlineStr" s="1"><is><t>{xml_escape(h)}</t></is></c>'
        )
    row_xml_parts.append(f'<row r="1">{"".join(h_cells)}</row>')

    # Data rows
    for r_idx, row in enumerate(rows, start=2):
        cells = []
        for c_idx, val in enumerate(row):
            ref = f"{_index_to_col_letters(c_idx)}{r_idx}"
            if val is None:
                continue
            if isinstance(val, bool):
                cells.append(f'<c r="{ref}" t="b"><v>{1 if val else 0}</v></c>')
            elif isinstance(val, (int, float)):
                cells.append(f'<c r="{ref}"><v>{val}</v></c>')
            else:
                if isinstance(val, list):
                    text = ", ".join(str(x) for x in val)
                else:
                    text = str(val)
                cells.append(
                    f'<c r="{ref}" t="inlineStr"><is><t>{xml_escape(text)}</t></is></c>'
                )
        row_xml_parts.append(f'<row r="{r_idx}">{"".join(cells)}</row>')

    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(row_xml_parts)}</sheetData>'
        "</worksheet>"
    )

    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Calibri"/></font>'
        '<font><b/><sz val="11"/><name val="Calibri"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="2">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )

    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f'<sheets><sheet name="{xml_escape(safe_sheet)}" sheetId="1" r:id="rId1"/></sheets>'
        "</workbook>"
    )

    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    )

    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        "</Types>"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/styles.xml", styles_xml)
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)
    return buf.getvalue()


# ─── 2. PowerPoint (.pptx), EPUB (.epub), OpenDocument (.odt) Parsers ────────

def pptx_bytes_to_markdown(title: str, data: bytes) -> tuple[str, list[tuple[str, bytes]]]:
    """Extract slides, headings, bullets, tables, speaker notes, and images from .pptx."""
    lines = [f"# {title}\n"]
    media: list[tuple[str, bytes]] = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for name in zf.namelist():
            if name.startswith("ppt/media/") and not name.endswith("/"):
                media.append((Path(name).name, zf.read(name)))

        slides = sorted(
            [n for n in zf.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)],
            key=lambda s: int(re.search(r"(\d+)\.xml$", s).group(1)),
        )

        for idx, sf in enumerate(slides, start=1):
            root = ET.fromstring(zf.read(sf))
            paragraphs: list[str] = []
            for p_el in root.iter():
                if p_el.tag.endswith("}p") or p_el.tag == "p":
                    texts = [
                        t.text or ""
                        for t in p_el.iter()
                        if t.tag.endswith("}t") or t.tag == "t"
                    ]
                    joined = "".join(texts).strip()
                    if joined:
                        paragraphs.append(joined)

            slide_title = paragraphs[0] if paragraphs else f"Slide {idx}"
            lines.append(f"## 幻灯片 {idx}：{slide_title}\n")
            for p in paragraphs[1:]:
                lines.append(f"- {p}")

            # Speaker notes if present
            note_file = f"ppt/notesSlides/notesSlide{idx}.xml"
            if note_file in zf.namelist():
                n_root = ET.fromstring(zf.read(note_file))
                n_texts = [
                    t.text.strip()
                    for t in n_root.iter()
                    if (t.tag.endswith("}t") or t.tag == "t") and t.text and t.text.strip()
                ]
                if n_texts:
                    lines.append("\n> [!note] 演讲者备注")
                    lines.append(f"> {' '.join(n_texts)}")
            lines.append("\n---\n")

    return "\n".join(lines), media


def epub_bytes_to_markdown(title: str, data: bytes) -> str:
    """Extract readable chapters from an .epub e-book into Markdown."""
    sections = [f"# {title}\n"]
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        html_files = sorted(
            [
                n
                for n in zf.namelist()
                if n.lower().endswith((".xhtml", ".html", ".htm"))
                and "toc" not in n.lower()
                and "nav" not in n.lower()
            ]
        )
        for hf in html_files[:80]:
            raw = zf.read(hf).decode("utf-8", errors="ignore")
            md = simple_html_to_md(raw).strip()
            if len(md) > 20:
                sections.append(md)
                sections.append("\n---\n")
    return "\n\n".join(sections)


def odt_bytes_to_markdown(title: str, data: bytes) -> str:
    """Extract headings and paragraphs from LibreOffice .odt files."""
    out = [f"# {title}\n"]
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        if "content.xml" not in zf.namelist():
            return "\n".join(out)
        root = ET.fromstring(zf.read("content.xml"))
        for el in root.iter():
            tag = el.tag.rsplit("}", 1)[-1]
            text = "".join(el.itertext()).strip()
            if not text:
                continue
            if tag == "h":
                level = int(el.attrib.get("{urn:oasis:names:tc:opendocument:xmlns:text:1.0}outline-level", "2"))
                out.append(f"{'#' * min(max(level, 1), 6)} {text}")
            elif tag == "p":
                out.append(text)
    return "\n\n".join(out)


def simple_html_to_md(raw_html: str) -> str:
    s = re.sub(r"(?is)<(script|style|head)\b[^>]*>.*?</\1>", "", raw_html)
    for lvl in range(1, 7):
        s = re.sub(
            rf"(?is)<h{lvl}\b[^>]*>(.*?)</h{lvl}>",
            lambda m, h="#" * lvl: f"\n\n{h} {re.sub(r'<[^>]+>', '', m.group(1)).strip()}\n\n",
            s,
        )
    s = re.sub(r"(?is)<li\b[^>]*>(.*?)</li>", lambda m: f"\n- {re.sub(r'<[^>]+>', '', m.group(1)).strip()}", s)
    s = re.sub(r"(?is)<(?:strong|b)\b[^>]*>(.*?)</(?:strong|b)>", r"**\1**", s)
    s = re.sub(r"(?is)<(?:em|i)\b[^>]*>(.*?)</(?:em|i)>", r"*\1*", s)
    s = re.sub(r"(?is)</p>|<br\s*/?>", "\n\n", s)
    s = re.sub(r"(?s)<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\n{3,}", "\n\n", s).strip()


# ─── 3. Create Vellum Database from Tabular Rows ─────────────────────────────

def resolve_vault_dir(vault_root: Path, rel_folder: str | None) -> tuple[Path, str]:
    """Validate and resolve a relative subfolder strictly inside vault_root (no traversal, hidden dirs, or symlink escapes)."""
    root = vault_root.resolve()
    raw = (rel_folder or "").strip()
    if not raw:
        return root, ""
    if Path(raw).is_absolute() or ":" in raw or "\x00" in raw or raw.startswith(("/", "\\")):
        raise ValueError(f"导入目标目录非法或越出知识库边界: {raw}")
    parts = [p for p in re.split(r"[/\\]+", raw) if p != ""]
    clean_parts: list[str] = []
    cur = root
    for part in parts:
        if part in (".", "..") or part.startswith(".") or part.endswith((".", " ")):
            raise ValueError(f"导入目标目录非法或越出知识库边界: {raw}")
        cur = cur / part
        if cur.is_symlink():
            raise ValueError(f"导入目标目录不允许通过符号链接越出知识库: {raw}")
        resolved = cur.resolve()
        try:
            resolved.relative_to(root)
        except ValueError as exc:
            raise ValueError(f"导入目标目录越出知识库边界: {raw}") from exc
        clean_parts.append(part)
    return cur, "/".join(clean_parts)


def create_db_from_rows(
    vault_root: Path,
    target_folder: str | None,
    db_name: str,
    headers: list[str],
    records: list[list[str]],
) -> list[str]:
    root = vault_root.resolve()
    safe_name = sanitize_filename(db_name)
    base_dir, base_rel = resolve_vault_dir(root, target_folder)
    rel_dir = f"{base_rel}/{safe_name}" if base_rel else safe_name
    db_dir, rel_dir = resolve_vault_dir(root, rel_dir)
    db_dir.mkdir(parents=True, exist_ok=True)

    cols = [
        {
            "id": "title",
            "name": headers[0] if headers else "名称",
            "col_type": "title",
            "width": 220,
            "options": [],
        }
    ]
    for idx, h in enumerate(headers[1:], start=1):
        col_id = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fa5]+", "_", h.strip()).strip("_").lower() or f"col_{idx}"
        non_empty = [r[idx] for r in records if idx < len(r) and r[idx].strip()]
        is_num = bool(non_empty) and all(re.match(r"^-?\d+(\.\d+)?$", v.strip()) for v in non_empty)
        is_bool = bool(non_empty) and all(v.strip().lower() in ("true", "false", "yes", "no", "1", "0") for v in non_empty)
        col_type = "checkbox" if is_bool else ("number" if is_num else "text")
        cols.append({"id": col_id, "name": h, "col_type": col_type, "width": 150, "options": []})

    cfg = {
        "id": str(uuid.uuid4()),
        "name": db_name,
        "icon": "📗",
        "description": f"由 Python 多格式引擎导入自 {db_name}",
        "mode": "folder",
        "source": {"folder": rel_dir.replace("\\", "/"), "tags": [], "all_vault": False},
        "columns": cols,
        "views": [
            {"id": "table", "name": "表格视图", "view_type": "table", "filters": [], "sorts": []},
            {"id": "gallery", "name": "卡片画廊", "view_type": "gallery", "filters": [], "sorts": []},
            {"id": "list", "name": "极简列表", "view_type": "list", "filters": [], "sorts": []},
        ],
    }

    manifest_path = db_dir / "_database.json"
    manifest_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    created = [f"{rel_dir}/_database.json".replace("\\", "/")]

    for r_idx, row in enumerate(records, start=1):
        row_title = (row[0].strip() if row and row[0].strip() else f"记录 {r_idx}")
        props: dict[str, Any] = {}
        for c_idx, col in enumerate(cols[1:], start=1):
            if c_idx < len(row) and row[c_idx].strip():
                raw_v = row[c_idx].strip()
                if col["col_type"] == "number":
                    try:
                        props[col["id"]] = float(raw_v) if "." in raw_v else int(raw_v)
                    except ValueError:
                        props[col["id"]] = raw_v
                elif col["col_type"] == "checkbox":
                    props[col["id"]] = raw_v.lower() in ("true", "yes", "1")
                else:
                    props[col["id"]] = raw_v

        note_path = ensure_unique_path(db_dir, row_title)
        write_note_with_frontmatter(note_path, row_title, f"# {row_title}\n\n", props)
        created.append(note_path.resolve().relative_to(root).as_posix())

    return created


# ─── 4. Notion Export ZIP One-Click Migrator ─────────────────────────────────

def import_notion_zip(
    vault_root: Path, zip_bytes: bytes, target_folder: str | None
) -> dict[str, Any]:
    """Migrate an official Notion Export ZIP into a clean Vellum Vault structure."""
    root = vault_root.resolve()
    dest_base, dest_base_rel = resolve_vault_dir(root, target_folder or "NotionImport")
    dest_base.mkdir(parents=True, exist_ok=True)
    assets_dir, _ = resolve_vault_dir(root, "assets")
    assets_dir.mkdir(parents=True, exist_ok=True)

    created_paths: list[str] = []
    extracted_assets: list[str] = []

    max_zip_depth = 3
    max_zip_files = 5000
    max_zip_total_bytes = 128 * 1024 * 1024
    max_single_entry_bytes = 32 * 1024 * 1024
    zip_state = {"total_bytes": 0, "file_count": 0}

    def safe_zip_read(zf: zipfile.ZipFile, info: zipfile.ZipInfo) -> bytes:
        zip_state["file_count"] += 1
        if zip_state["file_count"] > max_zip_files:
            raise ValueError(f"ZIP 压缩包内文件数量超过安全上限（{max_zip_files}），已拒绝导入")
        chunks: list[bytes] = []
        entry_bytes = 0
        with zf.open(info, "r") as stream:
            while True:
                chunk = stream.read(65536)
                if not chunk:
                    break
                entry_bytes += len(chunk)
                zip_state["total_bytes"] += len(chunk)
                if entry_bytes > max_single_entry_bytes:
                    raise ValueError("ZIP 内单个文件解压体积超过 32 MiB 安全上限，已拒绝导入")
                if zip_state["total_bytes"] > max_zip_total_bytes:
                    raise ValueError("ZIP 累计解压体积超过 128 MiB 安全上限，已拒绝导入")
                chunks.append(chunk)
        return b"".join(chunks)

    def process_zip(zf: zipfile.ZipFile, prefix: str = "", depth: int = 0) -> None:
        if depth > max_zip_depth:
            raise ValueError(f"ZIP 嵌套层数超过安全上限（{max_zip_depth}），已拒绝导入")
        for info in zf.infolist():
            if info.is_dir():
                continue
            raw_name = info.filename
            # Handle Notion's nested Export-*.zip inside outer ZIP (with strict depth & byte limits)
            if raw_name.lower().endswith(".zip"):
                if depth + 1 > max_zip_depth:
                    raise ValueError(f"ZIP 嵌套层数超过安全上限（{max_zip_depth}），已拒绝导入")
                inner_bytes = safe_zip_read(zf, info)
                with zipfile.ZipFile(io.BytesIO(inner_bytes)) as inner_zf:
                    process_zip(inner_zf, prefix, depth + 1)
                continue

            raw_parts = [p for p in re.split(r"[/\\]+", raw_name) if p not in ("", ".")]
            if not raw_parts or any(p == ".." or p.startswith(".") or ":" in p for p in raw_parts):
                continue
            parts = [strip_notion_uuid(p) for p in raw_parts]
            if not parts:
                continue
            file_ext = Path(raw_name).suffix.lower()

            if file_ext in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"):
                asset_name = sanitize_filename(Path(raw_name).name)
                raw_asset_dest = assets_dir / asset_name
                if raw_asset_dest.is_symlink():
                    continue
                asset_dest = raw_asset_dest.resolve()
                try:
                    asset_dest.relative_to(assets_dir.resolve())
                except ValueError:
                    continue
                asset_dest.write_bytes(safe_zip_read(zf, info))
                extracted_assets.append(f"assets/{asset_name}")
            elif file_ext == ".md":
                clean_stem = strip_notion_uuid(Path(raw_name).stem)
                safe_parent_parts = [sanitize_filename(p) for p in parts[:-1]]
                rel_sub = "/".join(p for p in [dest_base_rel, *safe_parent_parts] if p)
                out_dir, _ = resolve_vault_dir(root, rel_sub)
                out_dir.mkdir(parents=True, exist_ok=True)
                md_text = safe_zip_read(zf, info).decode("utf-8", errors="ignore")

                # Rewrite Notion relative links `[Name](Sub%20Page%20<32hex>.md)` -> `[[Sub Page]]`
                def repl_link(m: re.Match[str]) -> str:
                    label, href = m.group(1), unquote(m.group(2))
                    if href.lower().endswith(".md") and not href.startswith(("http://", "https://")):
                        tgt = strip_notion_uuid(Path(href).stem)
                        return f"[[{tgt}|{label}]]" if label and label != tgt else f"[[{tgt}]]"
                    if any(href.lower().endswith(e) for e in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")):
                        return f"![{label}](assets/{sanitize_filename(Path(href).name)})"
                    return m.group(0)

                md_clean = re.sub(r"!?\[([^\]]*)\]\(([^)]+)\)", repl_link, md_text)
                note_file = ensure_unique_path(out_dir, clean_stem)
                write_note_with_frontmatter(note_file, clean_stem, md_clean, {"source": "notion-import"})
                created_paths.append(note_file.resolve().relative_to(root).as_posix())
            elif file_ext == ".csv":
                clean_stem = strip_notion_uuid(Path(raw_name).stem)
                csv_text = safe_zip_read(zf, info).decode("utf-8-sig", errors="ignore")
                reader = list(csv.reader(io.StringIO(csv_text)))
                if reader:
                    db_paths = create_db_from_rows(
                        root, dest_base_rel, clean_stem, reader[0], reader[1:]
                    )
                    created_paths.extend(db_paths)

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as outer:
        process_zip(outer, "", 0)

    return {
        "source_name": "notion-export.zip",
        "detected_format": "notion-zip",
        "created_paths": created_paths,
        "extracted_assets": extracted_assets,
        "message": f"Notion ZIP 迁移完成：共导入 {len(created_paths)} 个页面/数据库条目，提取 {len(extracted_assets)} 个附件",
    }


# ─── 5. Vault Health Auditor & Analytics Doctor ──────────────────────────────

def audit_vault_health(vault_root: Path) -> dict[str, Any]:
    """Deep audit of Vault links, orphans, unused attachments, duplicates, and writing stats."""
    md_files: list[Path] = []
    assets: set[str] = set()
    databases: list[str] = []
    canvases: list[str] = []

    for root, dirs, files in os.walk(vault_root):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "node_modules" and d != "exports"]
        for fn in files:
            p = Path(root) / fn
            rel = p.relative_to(vault_root).as_posix()
            if rel.startswith("assets/"):
                assets.add(rel)
            elif fn.endswith(".md"):
                md_files.append(p)
            elif fn == "_database.json" or fn.endswith(".base.json"):
                databases.append(rel)
            elif fn.endswith(".canvas"):
                canvases.append(rel)

    # Index note lookup keys
    known_targets: set[str] = set()
    title_to_paths: dict[str, list[str]] = defaultdict(list)
    note_texts: dict[str, str] = {}
    note_words: dict[str, int] = {}
    tag_counter: Counter[str] = Counter()

    for p in md_files:
        rel = p.relative_to(vault_root).as_posix()
        raw = p.read_text(encoding="utf-8", errors="ignore")
        note_texts[rel] = raw
        stem = p.parent.name if p.name == "index.md" else p.stem
        known_targets.add(rel[:-3].lower())
        known_targets.add(stem.lower())
        title_to_paths[stem.lower()].append(rel)

        # Frontmatter title / aliases
        fm_m = re.match(r"^---\r?\n([\s\S]*?)\r?\n---", raw)
        if fm_m:
            fm = fm_m.group(1)
            t_m = re.search(r"^title:\s*(.+)$", fm, re.MULTILINE)
            if t_m:
                t_val = t_m.group(1).strip().strip('"').strip("'")
                known_targets.add(t_val.lower())
        for db in databases:
            known_targets.add(db.lower())
        for cv in canvases:
            known_targets.add(cv.lower())

        cjk = len(re.findall(r"[\u4e00-\u9fff]", raw))
        latin = len(re.findall(r"[A-Za-z0-9_]+", raw))
        note_words[rel] = cjk + latin
        for tag in re.findall(r"(?:^|[\s(])#([\w\u4e00-\u9fff/-]+)", raw):
            if not re.match(r"^[0-9a-fA-F]{6}$", tag):
                tag_counter[tag] += 1

    broken_links: list[dict[str, Any]] = []
    in_degree: Counter[str] = Counter()
    out_degree: Counter[str] = Counter()
    referenced_assets: set[str] = set()

    for rel, raw in note_texts.items():
        # Strip code fences
        cleaned = re.sub(r"```[\s\S]*?```", "", raw)
        for line_no, line in enumerate(cleaned.splitlines(), start=1):
            for m in re.finditer(r"(!?)\[\[([^\[\]]+)\]\]", line):
                inner = m.group(2).split("|")[0].split("#")[0].strip()
                if not inner:
                    continue
                out_degree[rel] += 1
                key = inner.removesuffix(".md").lower()
                if key not in known_targets and inner.lower() not in known_targets:
                    broken_links.append({"source": rel, "line": line_no, "target": inner})
                else:
                    in_degree[key] += 1
            for am in re.finditer(r"assets/[^\s)\"'>\]]+", line):
                referenced_assets.add(am.group(0))

    orphans = []
    for rel in note_texts:
        stem = Path(rel).parent.name if rel.endswith("/index.md") else Path(rel).stem
        if out_degree[rel] == 0 and in_degree[stem.lower()] == 0 and in_degree[rel[:-3].lower()] == 0:
            orphans.append(rel)

    unused_assets = sorted(assets - referenced_assets)
    duplicate_titles = [
        {"title": t, "paths": ps} for t, ps in title_to_paths.items() if len(ps) > 1
    ]
    top_hubs = [
        {"target": k, "inbound_links": v} for k, v in in_degree.most_common(8)
    ]

    total_words = sum(note_words.values())
    score = 100
    score -= min(30, len(broken_links) * 5)
    score -= min(20, len(orphans) * 3)
    score -= min(15, len(unused_assets) * 2)
    score = max(0, score)

    return {
        "engine": f"Python {sys.version.split()[0]} Polyglot Auditor",
        "health_score": score,
        "summary": {
            "total_notes": len(md_files),
            "total_databases": len(databases),
            "total_canvases": len(canvases),
            "total_words": total_words,
            "total_assets": len(assets),
            "broken_links_count": len(broken_links),
            "orphan_notes_count": len(orphans),
            "unused_assets_count": len(unused_assets),
        },
        "broken_links": broken_links[:50],
        "orphan_notes": sorted(orphans)[:50],
        "unused_assets": unused_assets[:50],
        "duplicate_titles": duplicate_titles,
        "top_hubs": top_hubs,
        "top_tags": [{"tag": k, "count": v} for k, v in tag_counter.most_common(12)],
    }


# ─── CLI Dispatch ────────────────────────────────────────────────────────────

BLOCKED_IMPORT_SEGMENTS = {
    ".vellum",
    ".git",
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".kube",
    ".cursor",
    ".claude",
    ".codex",
    ".docker",
    "ai_config.json",
    ".vellum_ai_config.json",
}


def cmd_import(payload: dict[str, Any]) -> dict[str, Any]:
    vault_root = Path(payload["vault_root"]).resolve()
    target_folder = payload.get("target_folder") or None
    as_db = payload.get("csv_as_database", True)

    out_dir, safe_rel_folder = resolve_vault_dir(vault_root, target_folder)

    if payload.get("source_path"):
        raw_src = Path(payload["source_path"])
        if raw_src.is_symlink():
            raise ValueError("导入源路径不允许使用符号链接")
        if any(p.lower() in BLOCKED_IMPORT_SEGMENTS for p in raw_src.parts):
            raise ValueError("出于安全隔离保护，禁止导入受保护配置文件")
        src = raw_src.resolve(strict=True)
        if any(p.lower() in BLOCKED_IMPORT_SEGMENTS for p in src.parts):
            raise ValueError("出于安全隔离保护，禁止导入受保护配置文件")
        filename = src.name
        ext = src.suffix.lower().lstrip(".")
        if ext not in ("zip", "xlsx", "pptx", "epub", "odt"):
            raise ValueError(f"Unsupported polyglot format: .{ext}")
        if not src.is_file():
            raise ValueError("导入源路径不是可读文件")
        data = src.read_bytes()
    else:
        filename = payload["filename"]
        ext = Path(filename).suffix.lower().lstrip(".")
        if ext not in ("zip", "xlsx", "pptx", "epub", "odt"):
            raise ValueError(f"Unsupported polyglot format: .{ext}")
        data = base64.b64decode(payload["data_base64"])

    stem = Path(filename).stem

    if ext == "zip":
        return import_notion_zip(vault_root, data, safe_rel_folder or None)

    if ext == "xlsx":
        sheets = parse_xlsx_sheets(data)
        if not sheets:
            raise ValueError("Excel 工作簿中未检测到有效数据行")
        created: list[str] = []
        for s_name, rows in sheets:
            title = stem if len(sheets) == 1 else f"{stem}_{s_name}"
            if as_db and len(rows) >= 2:
                created.extend(create_db_from_rows(vault_root, safe_rel_folder or None, title, rows[0], rows[1:]))
            else:
                md_lines = [f"# {title}\n"]
                if rows:
                    cols = max(len(r) for r in rows)
                    hdr = rows[0] + [""] * (cols - len(rows[0]))
                    md_lines.append("| " + " | ".join(hdr) + " |")
                    md_lines.append("| " + " | ".join(["---"] * cols) + " |")
                    for r in rows[1:]:
                        padded = r + [""] * (cols - len(r))
                        md_lines.append("| " + " | ".join(padded) + " |")
                out_dir.mkdir(parents=True, exist_ok=True)
                p = ensure_unique_path(out_dir, title)
                write_note_with_frontmatter(p, title, "\n".join(md_lines))
                created.append(p.resolve().relative_to(vault_root).as_posix())
        return {
            "source_name": filename,
            "detected_format": "xlsx",
            "created_paths": created,
            "extracted_assets": [],
            "message": f"Python 引擎已将 Excel (.xlsx) 导入为 {len(created)} 个数据库/笔记条目",
        }

    if ext == "pptx":
        md, media = pptx_bytes_to_markdown(stem, data)
        assets_dir, _ = resolve_vault_dir(vault_root, "assets")
        extracted = []
        if media:
            assets_dir.mkdir(parents=True, exist_ok=True)
            for m_name, m_bytes in media:
                safe = sanitize_filename(Path(m_name).name)
                raw_dest = assets_dir / safe
                if raw_dest.is_symlink():
                    continue
                dest = raw_dest.resolve()
                try:
                    dest.relative_to(assets_dir.resolve())
                except ValueError:
                    continue
                dest.write_bytes(m_bytes)
                extracted.append(f"assets/{safe}")
        out_dir.mkdir(parents=True, exist_ok=True)
        p = ensure_unique_path(out_dir, stem)
        write_note_with_frontmatter(p, stem, md, {"icon": "📽️", "tags": ["slides"]})
        return {
            "source_name": filename,
            "detected_format": "pptx",
            "created_paths": [p.resolve().relative_to(vault_root).as_posix()],
            "extracted_assets": extracted,
            "message": f"Python 引擎已将 PowerPoint (.pptx) 转为 Markdown（提取 {len(extracted)} 个媒体文件）",
        }

    if ext == "epub":
        md = epub_bytes_to_markdown(stem, data)
        out_dir.mkdir(parents=True, exist_ok=True)
        p = ensure_unique_path(out_dir, stem)
        write_note_with_frontmatter(p, stem, md, {"icon": "📖", "tags": ["book"]})
        return {
            "source_name": filename,
            "detected_format": "epub",
            "created_paths": [p.resolve().relative_to(vault_root).as_posix()],
            "extracted_assets": [],
            "message": f"Python 引擎已将 EPUB 电子书转为 Markdown 笔记",
        }

    if ext == "odt":
        md = odt_bytes_to_markdown(stem, data)
        out_dir.mkdir(parents=True, exist_ok=True)
        p = ensure_unique_path(out_dir, stem)
        write_note_with_frontmatter(p, stem, md)
        return {
            "source_name": filename,
            "detected_format": "odt",
            "created_paths": [p.resolve().relative_to(vault_root).as_posix()],
            "extracted_assets": [],
            "message": "Python 引擎已将 OpenDocument (.odt) 转为 Markdown",
        }

    raise ValueError(f"Unsupported polyglot format: .{ext}")


def cmd_export_db(payload: dict[str, Any]) -> dict[str, Any]:
    vault_root = Path(payload["vault_root"]).resolve()
    name = payload.get("name", "database")
    fmt = payload.get("format", "xlsx").lower()
    headers: list[str] = payload.get("headers", [])
    rows: list[list[Any]] = payload.get("rows", [])

    exports_dir, _ = resolve_vault_dir(vault_root, "exports")
    exports_dir.mkdir(parents=True, exist_ok=True)
    safe = sanitize_filename(name)

    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        for r in rows:
            writer.writerow([", ".join(map(str, x)) if isinstance(x, list) else ("" if x is None else x) for x in r])
        data = ("\ufeff" + buf.getvalue()).encode("utf-8")
        out_file = exports_dir / f"{safe}.csv"
        if out_file.is_symlink():
            raise ValueError("导出目标文件不能是符号链接")
        out_file.resolve().relative_to(exports_dir.resolve())
        out_file.write_bytes(data)
        return {
            "format": "csv",
            "output_path": str(out_file),
            "filename": f"{safe}.csv",
            "bytes_written": len(data),
            "content_base64": base64.b64encode(data).decode("ascii"),
            "mime_type": "text/csv; charset=utf-8",
            "message": f"已导出 UTF-8 CSV（{len(rows)} 条记录）",
        }

    data = build_xlsx_bytes(name, headers, rows)
    out_file = exports_dir / f"{safe}.xlsx"
    if out_file.is_symlink():
        raise ValueError("导出目标文件不能是符号链接")
    out_file.resolve().relative_to(exports_dir.resolve())
    out_file.write_bytes(data)
    return {
        "format": "xlsx",
        "output_path": str(out_file),
        "filename": f"{safe}.xlsx",
        "bytes_written": len(data),
        "content_base64": base64.b64encode(data).decode("ascii"),
        "mime_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "message": f"Python 引擎已生成标准 Excel (.xlsx) 工作簿（{len(rows)} 条记录）",
    }


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing command (health | import | export-db)"}))
        sys.exit(1)

    cmd = sys.argv[1]
    raw_in = sys.stdin.read().strip()
    payload = json.loads(raw_in) if raw_in else {}

    try:
        if cmd == "health":
            res = audit_vault_health(Path(payload["vault_root"]))
        elif cmd == "import":
            res = cmd_import(payload)
        elif cmd == "export-db":
            res = cmd_export_db(payload)
        else:
            raise ValueError(f"Unknown command: {cmd}")
        print(json.dumps(res, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
