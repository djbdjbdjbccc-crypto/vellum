use crate::models::{BlockRef, HeadingInfo, TaskItem, WikiLink};
use regex::Regex;
use std::collections::BTreeSet;
use std::sync::OnceLock;

fn wikilink_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(!?)\[\[([^\[\]\r\n]+)\]\]").unwrap())
}

fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // Matches #tag or #nested/tag including Unicode (CJK) characters, not preceded by word char or &
    RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s(\[（【,;])#([\p{L}\p{N}_\-\/]*[\p{L}\p{N}_][\p{L}\p{N}_\-\/]*)")
            .unwrap()
    })
}

fn task_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*[-*+]\s+\[([ xX])\]\s+(.+)$").unwrap())
}

fn due_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:📅|@due:|due::)\s*(\d{4}-\d{2}-\d{2})").unwrap())
}

fn block_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s\^([a-zA-Z0-9_-]{2,48})\s*$").unwrap())
}

pub struct ParsedMarkdown {
    pub headings: Vec<HeadingInfo>,
    pub links: Vec<WikiLink>,
    pub tags: Vec<String>,
    pub tasks: Vec<TaskItem>,
    pub block_ids: Vec<BlockRef>,
    pub word_count: usize,
}

/// Extract structural metadata (headings, wikilinks, embeds, tags, tasks, block IDs) from Markdown body.
pub fn parse_markdown_body(body: &str, frontmatter_tags: &[String]) -> ParsedMarkdown {
    let mut headings = Vec::new();
    let mut links = Vec::new();
    let mut tag_set: BTreeSet<String> = frontmatter_tags.iter().cloned().collect();
    let mut tasks = Vec::new();
    let mut block_ids = Vec::new();

    let mut fence: Option<&str> = None;
    let mut word_count = 0usize;

    for (idx, line) in body.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed = line.trim_start();

        if let Some(marker) = fence {
            // Closing fences need the same character, at least the opening width, and no info.
            let end = trimmed.trim_end_matches([' ', '\t']);
            if end.starts_with(marker) && end.bytes().all(|b| b == marker.as_bytes()[0]) {
                fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let marker = trimmed.as_bytes()[0];
            let width = trimmed.bytes().take_while(|&b| b == marker).count();
            if marker == b'~' || !trimmed[width..].contains('`') {
                fence = Some(&trimmed[..width]);
                continue;
            }
        }

        word_count += count_words_mixed(line);

        // Headings
        if trimmed.starts_with('#') {
            let hashes = trimmed.chars().take_while(|&c| c == '#').count();
            if (1..=6).contains(&hashes) {
                let rest = &trimmed[hashes..];
                if rest.starts_with(' ') || rest.starts_with('\t') {
                    let text = rest.trim().trim_end_matches('#').trim().to_string();
                    if !text.is_empty() {
                        headings.push(HeadingInfo {
                            level: hashes as u8,
                            slug: slugify(&text),
                            text,
                            line: line_no,
                        });
                    }
                }
            }
        }

        // Strip inline code spans before scanning wikilinks & tags
        let cleaned_line = strip_inline_code(line);

        // Wikilinks & embeds
        for caps in wikilink_re().captures_iter(&cleaned_line) {
            let is_embed = &caps[1] == "!";
            let inner = caps[2].trim();
            if inner.is_empty() {
                continue;
            }
            let (target_part, alias) = match inner.split_once('|') {
                Some((t, a)) => (t.trim().trim_end_matches('\\'), Some(a.trim().to_string())),
                None => (inner, None),
            };
            let (target, heading, block_id) = match target_part.split_once('#') {
                Some((t, anchor)) => {
                    if let Some(bid) = anchor.strip_prefix('^') {
                        (t.trim().to_string(), None, Some(bid.trim().to_string()))
                    } else {
                        (t.trim().to_string(), Some(anchor.trim().to_string()), None)
                    }
                }
                None => (target_part.to_string(), None, None),
            };

            links.push(WikiLink {
                target,
                heading,
                block_id,
                alias,
                is_embed,
                line: line_no,
                context: line.trim().chars().take(180).collect(),
            });
        }

        // Inline tags (ignore heading hashes)
        if !trimmed.starts_with('#') || trimmed.starts_with("# ") == false {
            let scan_str = if trimmed.starts_with('#')
                && trimmed
                    .chars()
                    .skip_while(|&c| c == '#')
                    .next()
                    .map(|c| c == ' ')
                    .unwrap_or(false)
            {
                // skip leading heading markers
                trimmed.trim_start_matches('#')
            } else {
                &cleaned_line
            };
            for caps in tag_re().captures_iter(scan_str) {
                let tag = caps[1].to_string();
                // Skip pure hex colors like #ff00aa
                if !(tag.len() == 6 && tag.chars().all(|c| c.is_ascii_hexdigit())) {
                    tag_set.insert(tag);
                }
            }
        }

        // Checklist tasks
        if let Some(caps) = task_re().captures(line) {
            let completed = &caps[1] != " ";
            let text = caps[2].trim().to_string();
            let due_date = due_re().captures(&text).map(|c| c[1].to_string());
            tasks.push(TaskItem {
                line: line_no,
                text,
                completed,
                due_date,
            });
        }

        // Trailing block id `^block-id`
        if let Some(caps) = block_id_re().captures(line) {
            let id = caps[1].to_string();
            let text = block_id_re().replace(line, "").trim().to_string();
            block_ids.push(BlockRef {
                id,
                line: line_no,
                text,
            });
        }
    }

    ParsedMarkdown {
        headings,
        links,
        tags: tag_set.into_iter().collect(),
        tasks,
        block_ids,
        word_count,
    }
}

/// Rewrite all wikilinks targeting `old_names` (stem or relative path) to `new_target`.
pub fn rewrite_wikilinks(content: &str, old_targets: &[String], new_target: &str) -> (String, bool) {
    let mut changed = false;
    let old_lower: Vec<String> = old_targets
        .iter()
        .map(|s| s.trim_end_matches(".md").to_lowercase())
        .collect();
    let new_clean = new_target.trim_end_matches(".md");

    let replaced = wikilink_re().replace_all(content, |caps: &regex::Captures| {
        let bang = &caps[1];
        let inner = &caps[2];
        let (target_part, alias_suffix) = match inner.split_once('|') {
            Some((t, a)) if t.ends_with('\\') => (t.trim_end_matches('\\'), format!("\\|{a}")),
            Some((t, a)) => (t, format!("|{a}")),
            None => (inner, String::new()),
        };
        let (base_target, anchor_suffix) = match target_part.split_once('#') {
            Some((t, h)) => (t, format!("#{h}")),
            None => (target_part, String::new()),
        };

        let normalized = base_target.trim().trim_end_matches(".md").to_lowercase();
        if old_lower.iter().any(|o| o == &normalized) {
            changed = true;
            format!("{bang}[[{new_clean}{anchor_suffix}{alias_suffix}]]")
        } else {
            caps[0].to_string()
        }
    });

    (replaced.into_owned(), changed)
}

fn strip_inline_code(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_tick = false;
    for ch in line.chars() {
        if ch == '`' {
            in_tick = !in_tick;
            out.push(' ');
        } else if !in_tick {
            out.push(ch);
        }
    }
    out
}

/// Counts both whitespace-separated Latin words and individual CJK characters.
pub fn count_words_mixed(text: &str) -> usize {
    let mut count = 0usize;
    let mut in_latin = false;
    for ch in text.chars() {
        if is_cjk(ch) {
            if in_latin {
                in_latin = false;
            }
            count += 1;
        } else if ch.is_alphanumeric() {
            if !in_latin {
                count += 1;
                in_latin = true;
            }
        } else {
            in_latin = false;
        }
    }
    count
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

pub fn slugify(text: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in text.trim().chars() {
        if ch.is_alphanumeric() || is_cjk(ch) {
            for lc in ch.to_lowercase() {
                slug.push(lc);
            }
            prev_dash = false;
        } else if (ch.is_whitespace() || ch == '-' || ch == '_') && !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    slug.trim_end_matches('-').to_string()
}

#[cfg(test)]
mod tests {
    use super::parse_markdown_body;

    #[test]
    fn only_matching_fences_end_code_before_tasks() {
        for mark in ["````", "~~~~"] {
            let body = format!(
                "{mark}md\n{}\n- [ ] example\n{mark}js\n- [ ] sample\n{mark}{mark} \t\n- [ ] actual",
                &mark[..3]
            );
            let parsed = parse_markdown_body(&body, &[]);
            assert_eq!(parsed.tasks.len(), 1);
            assert_eq!(parsed.tasks[0].line, 7);
            assert_eq!(parsed.tasks[0].text, "actual");
        }
    }
}
