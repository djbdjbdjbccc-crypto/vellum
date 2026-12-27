use super::*;

pub(super) fn backup(v:&Vault,path:&str,raw:&str)->vellum_core::CoreResult<()> {
    HistoryManager::record_snapshot(v,path,raw,Some("MCP")).map(|_|()).map_err(|e|vellum_core::CoreError::InvalidOperation(e.to_string()))
}

pub(super) fn list(v:&Vault)->Result<JsonValue,String>{
    let mut items=vec![];
    for entry in v.walk_vault_files(){
        let path=v.to_rel(entry.path()).map_err(|e|e.to_string())?;
        if !(path.ends_with(".base.json")||entry.file_name()=="_database.json"){continue;}
        v.checked_target(&path,true).map_err(|e|e.to_string())?;
        items.push(match DatabaseEngine::load_config(v,&path){
            Ok(c)=>json!({"path":path,"name":c.name,"columns":c.columns,"views":c.views}),
            Err(e)=>json!({"path":path,"error":e.to_string()})
        });
    }
    items.sort_by(|a,b|a["path"].as_str().cmp(&b["path"].as_str()));
    Ok(json!(items))
}

fn section_end(raw:&str,title:&str)->Result<usize,String>{
    let mut fence=None;
    let mut section=None;
    let mut end=None;
    let mut pos=0;
    for (line_no,line) in raw.split_inclusive('\n').enumerate() {
        let start=pos; pos+=line.len();
        let l=line.trim_end();
        if line_no==0 && l=="---" {fence=Some("---");continue;}
        if let Some(mark)=fence {if l.trim_start().starts_with(mark){fence=None;}continue;}
        if line.starts_with("    ")||line.starts_with('\t'){continue;}
        let l=l.trim_start();
        if l.starts_with("```")||l.starts_with("~~~"){fence=Some(&l[..3]);continue;}
        let rest=l.trim_start_matches('#');
        let level=l.len()-rest.len();
        if !(1..=6).contains(&level)||!rest.starts_with(char::is_whitespace){continue;}
        if section.is_some_and(|n|level<=n){end.get_or_insert(start);}
        if rest.trim()==title.trim(){
            if section.is_some(){return Err("标题不唯一".into())}
            section=Some(level);
        }
    }
    section.map(|_|end.unwrap_or(pos)).ok_or_else(||"没有匹配的标题".into())
}

pub(super) fn patch(v:&Vault,index:&VaultIndex,args:&JsonValue)->Result<JsonValue,String>{
    let path=args["path"].as_str().ok_or("需要 path")?;
    let doc=v.read_note(path).map_err(|e|e.to_string())?;
    let raw=&doc.raw;
    let next=match (args["old_text"].as_str(),args["heading"].as_str()){
        (Some(old),None) if !old.is_empty()=>{
            let replacement=args["new_text"].as_str().ok_or("需要 new_text")?;
            let at=raw.find(old).ok_or("没有匹配的文本")?;
            if raw[at+old.chars().next().unwrap().len_utf8()..].contains(old){return Err("匹配不唯一，请提供更多上下文".into());}
            raw.replacen(old,replacement,1)
        }
        (None,Some(title)) if !title.trim().is_empty()=>{
            let at=section_end(raw,title)?;
            let content=args["content"].as_str().or(args["new_text"].as_str()).filter(|s| !s.trim().is_empty()).ok_or("需要插入内容")?;
            let nl=if raw.contains("\r\n"){"\r\n"}else{"\n"};
            let (head,tail)=raw.split_at(at);
            format!("{head}{}{content}{nl}{tail}",if head.ends_with('\n'){""}else{nl})
        }
        _=>return Err("请选择唯一文本替换或按标题插入".into())
    };
    backup(v,path,raw).map_err(|e|e.to_string())?;
    v.save_checked(path,raw,"",None,Some(&next)).map_err(|e|e.to_string())?;
    let _=index.upsert_note(v,path);
    Ok(json!({"patched":true,"path":path}))
}

pub(super) fn rename(v:&Vault,index:&VaultIndex,args:&JsonValue)->Result<JsonValue,String>{
    let path=args["path"].as_str().ok_or("需要 path")?;
    let dest=match (args["new_path"].as_str(),args["new_name"].as_str()){
        (Some(dest),None)=>dest.to_owned(),
        (None,Some(title)) if !title.trim().is_empty() && !title.contains(['/', '\\'])=>{
            let base=path.strip_suffix("/index.md").unwrap_or(path);
            let dir=base.rsplit_once('/').map(|(p,_)|format!("{p}/")).unwrap_or_default();
            format!("{dir}{}{}",title.trim_end_matches(".md"),if path!=base{"/index.md"}else{".md"})
        }
        _=>return Err("需要 new_name 或库内 new_path".into())
    };
    let result=v.move_note_checked(path,&dest,&|p,s|backup(v,p,s)).map_err(|e|e.to_string())?;
    let indexed=index.rebuild_all(v).is_ok();
    Ok(json!({"old_path":result.old_path,"new_path":result.new_path,"updated_files":result.updated_files,"indexed":indexed}))
}

pub(super) fn validate(v:&Vault,name:&str,args:&JsonValue)->Result<(),String>{
    let check=|k:&str,db:bool,exists:bool|->Result<(),String>{
        let path=args[k].as_str().ok_or_else(||format!("Missing {k}"))?;
        if (if db {!(path.ends_with(".base.json")||path.rsplit('/').next()==Some("_database.json"))}else{!path.ends_with(".md")}) || path.contains('\\') {return Err(format!("Invalid {k}"));}
        v.checked_target(path,exists).map_err(|e|e.to_string())?;
        Ok(())
    };
    match name{
        "read_note"|"rename_note"|"patch_note"=>check("path",false,true)?,
        "append_to_note"|"write_note"=>{
            check("path",false,false)?;
            if !args[if name=="write_note"{"body"}else{"content"}].is_string(){return Err("缺少正文".into())}
        }
        "query_database"=>check("path",true,true)?,
        "update_database_cell"|"create_database_row"=>{
            check("db_path",true,true)?;
            if name=="update_database_cell"{check("row_path",false,true)?;}
            let cfg=DatabaseEngine::load_config(v,args["db_path"].as_str().unwrap()).map_err(|e|e.to_string())?;
            if let Some(dir)=cfg.source.folder{v.checked_target(&dir,false).map_err(|e|e.to_string())?;}
        }
        "open_daily_note"=>{
            let date=args["date"].as_str().unwrap_or("2000-01-01");
            if !date.chars().all(|c| c.is_ascii_digit()||c=='-'){return Err("Invalid date".into())}
            v.checked_target(&format!("Daily/{date}.md"),false).map_err(|e|e.to_string())?;
        }
        "export_note_format"=>check("note_path",false,true)?,
        _=>()
    }
    Ok(())
}
