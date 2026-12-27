use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// Parse a `.docx` binary buffer into clean Markdown + extracted embedded media `(filename, bytes)`.
pub fn docx_bytes_to_markdown(bytes: &[u8]) -> Result<(String, Vec<(String, Vec<u8>)>), String> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| format!("Invalid .docx archive: {e}"))?;

    // 1. Parse relationships (`word/_rels/document.xml.rels`) for hyperlinks & images
    let mut rels: HashMap<String, String> = HashMap::new();
    if let Ok(mut rel_file) = archive.by_name("word/_rels/document.xml.rels") {
        let mut xml = String::new();
        let _ = rel_file.read_to_string(&mut xml);
        let mut reader = Reader::from_str(&xml);
        let mut buf = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                    if e.name().as_ref().ends_with(b"Relationship") {
                        let mut id = None;
                        let mut target = None;
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                b"Id" => id = String::from_utf8(attr.value.to_vec()).ok(),
                                b"Target" => target = String::from_utf8(attr.value.to_vec()).ok(),
                                _ => {}
                            }
                        }
                        if let (Some(i), Some(t)) = (id, target) {
                            rels.insert(i, t);
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }

    // 2. Extract embedded images (`word/media/*`)
    let mut media_files = Vec::new();
    for idx in 0..archive.len() {
        if let Ok(mut f) = archive.by_index(idx) {
            let name = f.name().to_string();
            if name.starts_with("word/media/") && !f.is_dir() {
                let mut data = Vec::new();
                if f.read_to_end(&mut data).is_ok() {
                    let short = name.trim_start_matches("word/media/").to_string();
                    media_files.push((short, data));
                }
            }
        }
    }

    // 3. Parse `word/document.xml`
    let doc_xml = {
        let mut f = archive
            .by_name("word/document.xml")
            .map_err(|e| format!("Missing word/document.xml: {e}"))?;
        let mut s = String::new();
        f.read_to_string(&mut s)
            .map_err(|e| format!("Failed reading document.xml: {e}"))?;
        s
    };

    let mut reader = Reader::from_str(&doc_xml);
    let mut buf = Vec::new();

    let mut out_lines: Vec<String> = Vec::new();
    let mut in_table = false;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut current_cell = String::new();
    let mut in_cell = false;

    let mut in_p = false;
    let mut p_text = String::new();
    let mut p_style = String::new();
    let mut p_is_list = false;

    let mut in_r = false;
    let mut r_bold = false;
    let mut r_italic = false;
    let mut r_strike = false;
    let mut r_text = String::new();
    let mut in_t = false;
    let mut current_hyperlink: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let qname = e.name();
                let tag = local_name(qname.as_ref());
                match tag {
                    "tbl" => {
                        in_table = true;
                        table_rows.clear();
                    }
                    "tr" if in_table => {
                        current_row.clear();
                    }
                    "tc" if in_table => {
                        in_cell = true;
                        current_cell.clear();
                    }
                    "p" => {
                        in_p = true;
                        p_text.clear();
                        p_style.clear();
                        p_is_list = false;
                    }
                    "hyperlink" => {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref().ends_with(b"id") {
                                if let Ok(rid) = String::from_utf8(attr.value.to_vec()) {
                                    current_hyperlink = rels.get(&rid).cloned();
                                }
                            }
                        }
                    }
                    "r" => {
                        in_r = true;
                        r_bold = false;
                        r_italic = false;
                        r_strike = false;
                        r_text.clear();
                    }
                    "t" if in_r => {
                        in_t = true;
                    }
                    "numPr" if in_p => {
                        p_is_list = true;
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let qname = e.name();
                let tag = local_name(qname.as_ref());
                match tag {
                    "pStyle" if in_p => {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref().ends_with(b"val") {
                                p_style = String::from_utf8_lossy(&attr.value).to_string();
                            }
                        }
                    }
                    "b" if in_r => r_bold = !is_attr_false(e),
                    "i" if in_r => r_italic = !is_attr_false(e),
                    "strike" if in_r => r_strike = !is_attr_false(e),
                    "br" if in_r => r_text.push('\n'),
                    "tab" if in_r => r_text.push('\t'),
                    "blip" => {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref().ends_with(b"embed") {
                                if let Ok(rid) = String::from_utf8(attr.value.to_vec()) {
                                    if let Some(target) = rels.get(&rid) {
                                        let short = target.trim_start_matches("media/");
                                        p_text.push_str(&format!("![{short}](assets/{short})"));
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(e)) => {
                if in_t {
                    if let Ok(txt) = e.unescape() {
                        r_text.push_str(&txt);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let qname = e.name();
                let tag = local_name(qname.as_ref());
                match tag {
                    "t" => in_t = false,
                    "r" => {
                        in_r = false;
                        if !r_text.is_empty() {
                            let mut formatted = r_text.clone();
                            if r_bold && r_italic {
                                formatted = format!("***{}***", formatted.trim());
                            } else if r_bold {
                                formatted = format!("**{}**", formatted.trim());
                            } else if r_italic {
                                formatted = format!("*{}*", formatted.trim());
                            }
                            if r_strike {
                                formatted = format!("~~{}~~", formatted.trim());
                            }
                            if let Some(ref href) = current_hyperlink {
                                formatted = format!("[{formatted}]({href})");
                            }
                            p_text.push_str(&formatted);
                        }
                    }
                    "hyperlink" => current_hyperlink = None,
                    "p" => {
                        in_p = false;
                        let trimmed = p_text.trim().to_string();
                        if in_cell {
                            if !trimmed.is_empty() {
                                if !current_cell.is_empty() {
                                    current_cell.push(' ');
                                }
                                current_cell.push_str(&trimmed.replace('|', "\\|"));
                            }
                        } else if !trimmed.is_empty() {
                            let line = format_paragraph_by_style(&trimmed, &p_style, p_is_list);
                            out_lines.push(line);
                        }
                    }
                    "tc" if in_table => {
                        in_cell = false;
                        current_row.push(current_cell.trim().to_string());
                    }
                    "tr" if in_table => {
                        if !current_row.is_empty() {
                            table_rows.push(current_row.clone());
                        }
                    }
                    "tbl" => {
                        in_table = false;
                        if !table_rows.is_empty() {
                            let cols = table_rows.iter().map(|r| r.len()).max().unwrap_or(1);
                            for (r_idx, row) in table_rows.iter().enumerate() {
                                let mut padded = row.clone();
                                while padded.len() < cols {
                                    padded.push(String::new());
                                }
                                out_lines.push(format!("| {} |", padded.join(" | ")));
                                if r_idx == 0 {
                                    let sep = vec!["---"; cols].join(" | ");
                                    out_lines.push(format!("| {sep} |"));
                                }
                            }
                            out_lines.push(String::new());
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML parse error in docx: {e}")),
            _ => {}
        }
        buf.clear();
    }

    Ok((out_lines.join("\n\n"), media_files))
}

/// Generate a valid, styled Microsoft Word `.docx` binary from Markdown content.
pub fn markdown_to_docx_bytes(title: &str, markdown_body: &str) -> Result<Vec<u8>, String> {
    let body_xml = build_docx_body_xml(title, markdown_body);

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;

    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>
        <w:sz w:val="22"/>
        <w:color w:val="1F2937"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:spacing w:before="280" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:color w:val="0F172A"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1E293B"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:spacing w:before="200" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="334155"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:pPr><w:ind w:left="420"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="12" w:color="6366F1"/></w:pBdr><w:shd w:val="clear" w:fill="F8FAFC"/></w:pPr><w:rPr><w:color w:val="475569"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="CodeBlock"/><w:pPr><w:shd w:val="clear" w:fill="F1F5F9"/><w:spacing w:before="60" w:after="60"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Consolas"/><w:sz w:val="19"/><w:color w:val="0F172A"/></w:rPr></w:style>
</w:styles>"#;

    let document_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    {body_xml}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>"#
    );

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        for (name, content) in [
            ("[Content_Types].xml", content_types),
            ("_rels/.rels", root_rels),
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", document_xml.as_str()),
        ] {
            zip.start_file(name, opts)
                .map_err(|e| format!("Zip write error: {e}"))?;
            zip.write_all(content.as_bytes())
                .map_err(|e| format!("Zip IO error: {e}"))?;
        }
        zip.finish().map_err(|e| format!("Zip finish error: {e}"))?;
    }
    Ok(cursor.into_inner())
}

fn build_docx_body_xml(title: &str, markdown: &str) -> String {
    let mut xml = String::new();
    let lines: Vec<&str> = markdown.lines().collect();
    let has_h1 = lines
        .iter()
        .any(|l| l.trim_start().starts_with("# "));
    if !has_h1 && !title.trim().is_empty() {
        xml.push_str(&docx_paragraph(title, Some("Heading1"), false));
    }

    let mut i = 0;
    let mut in_code = false;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        if trimmed.starts_with("```") {
            in_code = !in_code;
            i += 1;
            continue;
        }
        if in_code {
            xml.push_str(&docx_paragraph(line, Some("CodeBlock"), true));
            i += 1;
            continue;
        }

        // Markdown table block
        if trimmed.starts_with('|') && trimmed.ends_with('|') {
            let mut tbl_lines = Vec::new();
            while i < lines.len() {
                let tl = lines[i].trim();
                if tl.starts_with('|') && tl.ends_with('|') {
                    tbl_lines.push(tl);
                    i += 1;
                } else {
                    break;
                }
            }
            xml.push_str(&docx_table(&tbl_lines));
            continue;
        }

        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        if let Some(h) = trimmed.strip_prefix("### ") {
            xml.push_str(&docx_paragraph(h, Some("Heading3"), false));
        } else if let Some(h) = trimmed.strip_prefix("## ") {
            xml.push_str(&docx_paragraph(h, Some("Heading2"), false));
        } else if let Some(h) = trimmed.strip_prefix("# ") {
            xml.push_str(&docx_paragraph(h, Some("Heading1"), false));
        } else if let Some(q) = trimmed.strip_prefix("> ") {
            xml.push_str(&docx_paragraph(q, Some("Quote"), false));
        } else if let Some(task) = trimmed.strip_prefix("- [x] ").or_else(|| trimmed.strip_prefix("- [X] ")) {
            xml.push_str(&docx_paragraph(&format!("☑  {task}"), None, false));
        } else if let Some(task) = trimmed.strip_prefix("- [ ] ") {
            xml.push_str(&docx_paragraph(&format!("☐  {task}"), None, false));
        } else if let Some(item) = trimmed.strip_prefix("- ").or_else(|| trimmed.strip_prefix("* ")) {
            xml.push_str(&docx_paragraph(&format!("•  {item}"), None, false));
        } else if trimmed == "---" || trimmed == "***" {
            xml.push_str(
                r#"<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>"#,
            );
        } else {
            xml.push_str(&docx_paragraph(trimmed, None, false));
        }

        i += 1;
    }
    xml
}

fn docx_paragraph(text: &str, style: Option<&str>, literal: bool) -> String {
    let ppr = match style {
        Some(s) => format!(r#"<w:pPr><w:pStyle w:val="{s}"/><w:spacing w:after="100"/></w:pPr>"#),
        None => r#"<w:pPr><w:spacing w:after="110" w:line="320" w:lineRule="auto"/></w:pPr>"#.to_string(),
    };

    if literal {
        let esc = xml_escape(text);
        return format!(r#"<w:p>{ppr}<w:r><w:t xml:space="preserve">{esc}</w:t></w:r></w:p>"#);
    }

    let runs = markdown_inline_to_docx_runs(text);
    format!("<w:p>{ppr}{runs}</w:p>")
}

fn markdown_inline_to_docx_runs(text: &str) -> String {
    // Strip wikilinks `[[target|alias]]` -> alias/target
    let cleaned = strip_wikilink_brackets(text);
    let mut out = String::new();
    let chars: Vec<char> = cleaned.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        // Bold `**...**`
        if i + 1 < chars.len() && chars[i] == '*' && chars[i + 1] == '*' {
            if let Some(end) = find_pair(&chars, i + 2, '*', '*') {
                let seg: String = chars[i + 2..end].iter().collect();
                out.push_str(&format!(
                    r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r>"#,
                    xml_escape(&seg)
                ));
                i = end + 2;
                continue;
            }
        }
        // Strike `~~...~~`
        if i + 1 < chars.len() && chars[i] == '~' && chars[i + 1] == '~' {
            if let Some(end) = find_pair(&chars, i + 2, '~', '~') {
                let seg: String = chars[i + 2..end].iter().collect();
                out.push_str(&format!(
                    r#"<w:r><w:rPr><w:strike/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r>"#,
                    xml_escape(&seg)
                ));
                i = end + 2;
                continue;
            }
        }
        // Inline code `` `...` ``
        if chars[i] == '`' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '`').map(|p| i + 1 + p) {
                let seg: String = chars[i + 1..end].iter().collect();
                out.push_str(&format!(
                    r#"<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:fill="F1F5F9"/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r>"#,
                    xml_escape(&seg)
                ));
                i = end + 1;
                continue;
            }
        }
        // Italic `*...*`
        if chars[i] == '*' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '*').map(|p| i + 1 + p) {
                let seg: String = chars[i + 1..end].iter().collect();
                out.push_str(&format!(
                    r#"<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r>"#,
                    xml_escape(&seg)
                ));
                i = end + 1;
                continue;
            }
        }

        // Plain segment until next formatting char
        let start = i;
        i += 1;
        while i < chars.len() && !matches!(chars[i], '*' | '`' | '~') {
            i += 1;
        }
        let seg: String = chars[start..i].iter().collect();
        out.push_str(&format!(
            r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
            xml_escape(&seg)
        ));
    }
    out
}

fn docx_table(tbl_lines: &[&str]) -> String {
    let mut rows = Vec::new();
    for (idx, line) in tbl_lines.iter().enumerate() {
        let cells: Vec<&str> = line
            .trim_matches('|')
            .split('|')
            .map(|c| c.trim())
            .collect();
        // Skip markdown alignment separator row `| --- | --- |`
        if idx == 1 && cells.iter().all(|c| c.chars().all(|ch| ch == '-' || ch == ':' || ch == ' ')) {
            continue;
        }
        rows.push(cells);
    }

    let mut xml = String::from(
        r#"<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/></w:tblBorders></w:tblPr>"#,
    );

    for (r_idx, row) in rows.iter().enumerate() {
        xml.push_str("<w:tr>");
        for cell in row {
            let shd = if r_idx == 0 {
                r#"<w:tcPr><w:shd w:val="clear" w:fill="F1F5F9"/></w:tcPr>"#
            } else {
                ""
            };
            let run = if r_idx == 0 {
                format!(
                    r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r>"#,
                    xml_escape(cell)
                )
            } else {
                markdown_inline_to_docx_runs(cell)
            };
            xml.push_str(&format!("<w:tc>{shd}<w:p>{run}</w:p></w:tc>"));
        }
        xml.push_str("</w:tr>");
    }
    xml.push_str("</w:tbl>");
    xml
}

fn format_paragraph_by_style(text: &str, style: &str, is_list: bool) -> String {
    let lower = style.to_lowercase();
    if lower.contains("heading1") || lower == "1" || lower.contains("title") {
        format!("# {text}")
    } else if lower.contains("heading2") || lower == "2" {
        format!("## {text}")
    } else if lower.contains("heading3") || lower == "3" {
        format!("### {text}")
    } else if lower.contains("heading4") || lower == "4" {
        format!("#### {text}")
    } else if lower.contains("quote") {
        format!("> {text}")
    } else if is_list || lower.contains("list") {
        format!("- {text}")
    } else {
        text.to_string()
    }
}

fn local_name(bytes: &[u8]) -> &str {
    let s = std::str::from_utf8(bytes).unwrap_or("");
    s.rsplit(':').next().unwrap_or(s)
}

fn is_attr_false(e: &quick_xml::events::BytesStart<'_>) -> bool {
    for attr in e.attributes().flatten() {
        if attr.key.as_ref().ends_with(b"val") {
            let v = String::from_utf8_lossy(&attr.value);
            if v == "0" || v.eq_ignore_ascii_case("false") {
                return true;
            }
        }
    }
    false
}

fn find_pair(chars: &[char], start: usize, a: char, b: char) -> Option<usize> {
    let mut j = start;
    while j + 1 < chars.len() {
        if chars[j] == a && chars[j + 1] == b {
            return Some(j);
        }
        j += 1;
    }
    None
}

fn strip_wikilink_brackets(s: &str) -> String {
    let re = regex::Regex::new(r"!?\[\[([^\[\]]+)\]\]").unwrap();
    re.replace_all(s, |caps: &regex::Captures| {
        let inner = &caps[1];
        if let Some((_, alias)) = inner.split_once('|') {
            alias.trim().to_string()
        } else {
            inner.split('#').next().unwrap_or(inner).trim().to_string()
        }
    })
    .into_owned()
}

pub fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
