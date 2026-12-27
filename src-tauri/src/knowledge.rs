use serde_json::{json, Value};
use std::{fs, path::PathBuf};
use vellum_core::{persistence::replace, Vault};

type Result<T> = std::result::Result<T, String>;
const MAX_BYTES: u64 = 1_600_000;

fn directory(v: &Vault) -> Result<PathBuf> {
    let dir = v.meta_dir().join("knowledge");
    if v.meta_dir().is_symlink() || dir.is_symlink() {
        return Err("知识库目录不能是符号链接".into());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn location(v: &Vault, id: &str) -> Result<PathBuf> {
    if id.is_empty() || id.len() > 80 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("无效的知识库标识".into());
    }
    let path = directory(v)?.join(format!("kb-{id}.json"));
    if path.is_symlink() {
        return Err("不能通过链接访问知识库".into());
    }
    Ok(path)
}

fn validate(id: &str, data: &Value) -> Result<()> {
    let paths = data["paths"].as_array().ok_or("笔记来源缺失")?;
    if data["schema"] != 1 || data["id"] != id || !data["name"].is_string()
        || !data["edits"].is_object() || !data["revision"].is_u64()
        || (paths.is_empty() != data["course"].is_string())
    {
        return Err("知识库信息无效或版本不兼容".into());
    }
    for item in paths {
        let p = item.as_str().ok_or("笔记路径无效")?;
        if !p.to_lowercase().ends_with(".md") || p.contains(':')
            || p.split(['/', '\\']).any(|s| s.is_empty() || s.starts_with('.')) {
            return Err("请选择库内的 Markdown 笔记".into());
        }
    }
    Ok(())
}

pub fn read(v: &Vault, id: &str) -> Result<Value> {
    let path = location(v, id)?;
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(Value::Null);
    }
    if fs::metadata(&path).map_err(|e|e.to_string())?.len() > MAX_BYTES {
        return Err("知识库配置过大".into());
    }
    let data = serde_json::from_slice(&fs::read(path).map_err(|e|e.to_string())?)
        .map_err(|_| "知识库配置已损坏，已保留原文件")?;
    validate(id, &data)?;
    Ok(data)
}

pub fn list(v: &Vault) -> Result<Value> {
    let mut entries = Vec::new();
    let mut warnings = Vec::new();
    for file in fs::read_dir(directory(v)?).map_err(|e|e.to_string())? {
        let path = file.map_err(|e|e.to_string())?.path();
        let Some(id) = path.file_name().and_then(|s|s.to_str())
            .and_then(|s|s.strip_prefix("kb-")).and_then(|s|s.strip_suffix(".json")) else { continue };
        match read(v, id) {
            Ok(data) if !data.is_null() => entries.push(json!({
                "id":id, "name":data["name"], "course":data["course"],
                "paths":data["paths"], "updated":data["updated"]
            })),
            Ok(_) => (),
            Err(e) => warnings.push(format!("{id} · {e}")),
        }
    }
    Ok(json!({"entries":entries, "warnings":warnings}))
}

/// Only the source references and display choices are stored here. Original notes stay untouched.
pub fn save(v: &Vault, id: &str, revision: u64, mut data: Value) -> Result<Value> {
    let _lock = v.writer().map_err(|e|e.to_string())?;
    let path = location(v, id)?;
    let previous = if path.try_exists().map_err(|e|e.to_string())? {
        Some(fs::read_to_string(&path).map_err(|e|e.to_string())?)
    } else { None };
    let current = match &previous {
        Some(text) => {
            let old: Value = serde_json::from_str(text).map_err(|_| "配置损坏，已停止写入")?;
            validate(id, &old)?;
            old["revision"].as_u64().ok_or("无效版本")?
        }
        None => 0,
    };
    if current != revision {
        return Err("知识库已在其他窗口中更新。请重新载入后再编辑。".into());
    }
    let next = revision.checked_add(1).ok_or("版本号超出范围")?;
    if !data.is_object() { return Err("配置无效".into()); }
    data["revision"] = json!(next);
    validate(id, &data)?;
    let text = serde_json::to_string(&data).map_err(|e|e.to_string())?;
    if text.len() as u64 > MAX_BYTES { return Err("布局配置过大，请按科目拆分".into()); }
    replace(&path, &text, previous.as_deref()).map_err(|e|e.to_string())?;
    Ok(json!(next))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guarded_vault_local_views() {
        let tmp = tempfile::tempdir().unwrap();
        let v = Vault::open(tmp.path()).unwrap();
        let data = json!({"schema":1,"id":"abc","paths":["课堂.md"],"name":"课堂","edits":{}});
        assert!(read(&v,"../abc").is_err());
        assert_eq!(save(&v,"abc",0,data.clone()).unwrap(),1);
        assert!(save(&v,"abc",0,data.clone()).is_err());
        let mut bad = data.clone();
        bad["paths"] = json!(["../other.md"]);
        assert!(save(&v,"abc",1,bad).is_err());
        assert_eq!(read(&v,"abc").unwrap()["revision"],1);
        assert_eq!(list(&v).unwrap()["entries"][0]["name"],"课堂");
        assert!(v.list_markdown_paths().is_empty());
    }
}
