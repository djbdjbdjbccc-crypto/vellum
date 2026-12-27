use crate::error::CoreResult;
use crate::models::PageAppearance;
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;

/// Split a raw Markdown document into optional YAML frontmatter properties and body.
pub fn parse_frontmatter(raw: &str) -> (BTreeMap<String, JsonValue>, String) {
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some(end_idx) = find_closing_fence(rest) {
            let yaml_str = &rest[..end_idx];
            let body_start = end_idx + 4; // skip "\n---" or "---"
            let body_slice = rest.get(body_start..).unwrap_or("");
            let body = body_slice
                .strip_prefix('\n')
                .unwrap_or(body_slice)
                .to_string();

            if yaml_str.trim().is_empty() {return (BTreeMap::new(),body);}
            if let Ok(yaml_val) = serde_yaml::from_str::<serde_yaml::Value>(yaml_str) {
                if let Ok(JsonValue::Object(map)) = serde_json::to_value(yaml_val) {
                    let btree = map.into_iter().collect::<BTreeMap<_, _>>();
                    return (btree, body);
                }
            }
        }
    } else if normalized == "---" || normalized.starts_with("---\n---") {
        let body = normalized
            .strip_prefix("---\n---")
            .unwrap_or("")
            .trim_start_matches('\n')
            .to_string();
        return (BTreeMap::new(), body);
    }

    (BTreeMap::new(), normalized)
}

fn find_closing_fence(after_opening: &str) -> Option<usize> {
    let mut offset = 0;
    for line in after_opening.split_inclusive('\n') {
        let trimmed = line.trim_end_matches('\n').trim_end_matches('\r');
        if trimmed == "---" || trimmed == "..." {
            return Some(offset);
        }
        offset += line.len();
    }
    None
}

/// Serialize frontmatter properties and body back into a clean Markdown document.
pub fn serialize_frontmatter(
    properties: &BTreeMap<String, JsonValue>,
    body: &str,
) -> CoreResult<String> {
    if properties.is_empty() {
        return Ok(body.to_string());
    }

    let yaml = serde_yaml::to_string(properties)?;
    let yaml_clean = yaml.strip_prefix("---\n").unwrap_or(&yaml);
    let mut out = String::with_capacity(yaml_clean.len() + body.len() + 12);
    out.push_str("---\n");
    out.push_str(yaml_clean);
    if !yaml_clean.ends_with('\n') {
        out.push('\n');
    }
    out.push_str("---\n");
    if !body.is_empty() && !body.starts_with('\n') {
        out.push('\n');
    }
    out.push_str(body);
    Ok(out)
}

pub fn extract_appearance(props: &BTreeMap<String, JsonValue>) -> PageAppearance {
    PageAppearance {
        icon: props
            .get("icon")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        cover: props
            .get("cover")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        font: props
            .get("font")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        full_width: props.get("full_width").and_then(|v| v.as_bool()),
        small_text: props.get("small_text").and_then(|v| v.as_bool()),
    }
}

pub fn extract_frontmatter_tags(props: &BTreeMap<String, JsonValue>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(val) = props.get("tags").or_else(|| props.get("tag")) {
        match val {
            JsonValue::Array(arr) => {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        let clean = s.trim().trim_start_matches('#').to_string();
                        if !clean.is_empty() {
                            out.push(clean);
                        }
                    }
                }
            }
            JsonValue::String(s) => {
                for part in s.split(|c: char| c == ',' || c.is_whitespace()) {
                    let clean = part.trim().trim_start_matches('#').to_string();
                    if !clean.is_empty() {
                        out.push(clean);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

pub fn extract_aliases(props: &BTreeMap<String, JsonValue>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(val) = props.get("aliases").or_else(|| props.get("alias")) {
        match val {
            JsonValue::Array(arr) => {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        if !s.trim().is_empty() {
                            out.push(s.trim().to_string());
                        }
                    }
                }
            }
            JsonValue::String(s) => {
                for part in s.split(',') {
                    if !part.trim().is_empty() {
                        out.push(part.trim().to_string());
                    }
                }
            }
            _ => {}
        }
    }
    out
}
