use crate::{derive_note_title,normalize_rel_path,parse_frontmatter,persistence::{checked_parts,commit},rewrite_wikilinks,sanitize_filename,serialize_frontmatter,CoreError,CoreResult,RenameResult,Vault};
use std::{fs,path::PathBuf,collections::BTreeMap};
use sha2::{Sha256,Digest};
use serde_json::Value;

fn page(path:&str)->CoreResult<String>{
    let clean=normalize_rel_path(path);
    if !clean.ends_with(".md") || clean.starts_with('.') {return Err(CoreError::InvalidPath(clean));}
    Ok(clean)
}

fn rewrite_body(body:&str,links:&[(Vec<String>,String)])->String {
    let mut fence:Option<&str>=None;
    body.split_inclusive('\n').map(|line|{
        let trimmed=line.trim_start();
        if let Some(marker)=fence {
            if trimmed.starts_with(marker){fence=None;}
            return line.to_owned();
        }
        if let Some(m)=["~~~","```"].into_iter().find(|m|trimmed.starts_with(m)){
            fence=Some(m);
            return line.to_owned();
        }
        if !line.contains("[["){return line.to_owned()}
        line.split('`').enumerate().map(|(i,piece)|{
            let mut text=piece.to_string();
            if i%2==0 {
                for (targets,next) in links{text=rewrite_wikilinks(&text,targets,next).0;}
            }
            text
        }).collect::<Vec<_>>().join("`")
    }).collect()
}

impl Vault {
    pub fn create_child(&self,parent:&str,title:&str,body:Option<&str>,props:Option<BTreeMap<String,Value>>)->CoreResult<crate::NoteDocument>{
        let _guard=self.writer()?;
        let parent=page(parent)?;
        let dir=parent.strip_suffix("/index.md").unwrap_or_else(||parent.trim_end_matches(".md"));
        self.read_note(&parent)?;
        let next=format!("{dir}/index.md");
        let folder=self.resolve_rel(dir)?;
        let created=!folder.exists();
        if next!=parent && self.resolve_rel(&next)?.exists(){return Err(CoreError::AlreadyExists(next));}
        if sanitize_filename(title).eq_ignore_ascii_case("index"){return Err(CoreError::InvalidOperation("index 是父页面保留名称".into()));}
        let child=self.create_note(Some(dir),title,body,props)?;
        if next!=parent{
            if let Err(e)=self.relocate(parent.clone(),next.clone(),vec![(parent.clone(),next)],None,None){
                let path=self.resolve_rel(&child.path)?;
                if fs::read_to_string(&path).as_ref().ok()==Some(&child.raw){fs::remove_file(path)?;}
                if created{let _=fs::remove_dir(folder);}
                return Err(e);
            }
        }
        self.read_note(&child.path)
    }

    pub fn nest_page_under(&self,source:&str,target:&str)->CoreResult<RenameResult>{
        let _guard=self.writer()?;
        let src=page(source)?;
        let tgt=normalize_rel_path(target);
        let abs=self.resolve_rel(&tgt)?;
        if !abs.exists() || src==tgt {return Err(CoreError::InvalidPath(tgt))}
        let mut moves=Vec::new();
        let dir=if abs.is_dir(){tgt.clone()}else if let Some(d)=tgt.strip_suffix("/index.md"){d.into()}else{
            page(&tgt)?;
            let dir=tgt.trim_end_matches(".md");
            moves.push((tgt.clone(),format!("{dir}/index.md")));
            dir.to_string()
        };
        let stem=src.strip_suffix("/index.md").unwrap_or(&src);
        let leaf=stem.rsplit('/').next().unwrap();
        let dest=format!("{dir}/{leaf}");
        if dir==stem || dir.starts_with(&format!("{stem}/")) || leaf=="index.md"{return Err(CoreError::InvalidPath(dest))}
        let new=if stem==src{dest.clone()}else{format!("{dest}/index.md")};
        moves.push((stem.into(),dest));
        self.relocate(src,new,moves,None,None)
    }

    pub fn rename_note(&self,old:&str,name:&str)->CoreResult<RenameResult>{
        let _guard=self.writer()?;
        let old=page(old)?;
        let title=sanitize_filename(name.trim_end_matches(".md"));
        let folder=old.ends_with("/index.md");
        let from=old.strip_suffix("/index.md").unwrap_or(&old);
        let parent=from.rsplit_once('/').map(|(d,_)|format!("{d}/")).unwrap_or_default();
        let to=if folder {format!("{parent}{title}")}else{format!("{parent}{title}.md")};
        let next=if folder{format!("{to}/index.md")}else{to.clone()};
        let moves=if from==to{vec![]}else{vec![(from.to_string(),to)]};
        self.relocate(old,next,moves,Some(title),None)
    }

    /// Same transaction as a UI rename, with an optional directory change and pre-write backup.
    pub fn move_note_checked(&self, old:&str, destination:&str, backup:&dyn Fn(&str,&str)->CoreResult<()>) -> CoreResult<RenameResult> {
        let _guard = self.writer()?;
        self.checked_target(old,true)?;
        self.checked_target(destination,false)?;
        let old=page(old)?;
        let new=page(destination)?;
        let from=old.strip_suffix("/index.md").unwrap_or(&old);
        let to=new.strip_suffix("/index.md").unwrap_or(&new);
        let title=derive_note_title(&new);
        if (old!=from)!=(new!=to) || title!=sanitize_filename(&title) || to.starts_with(&format!("{from}/")) || new==old {
            return Err(CoreError::InvalidPath(new));
        }
        let moves=vec![(from.to_owned(),to.to_owned())];
        self.relocate(old,new,moves,Some(title),Some(backup))
    }

    fn relocate(&self,old:String,new:String,moves:Vec<(String,String)>,title:Option<String>,backup:Option<&dyn Fn(&str,&str)->CoreResult<()>>)->CoreResult<RenameResult>{
        let paths=self.list_markdown_paths();
        if !paths.contains(&old){return Err(CoreError::NotFound(old))}
        let translate=|path:&str|->String{
            for (from,to) in &moves{
                if from==path{return to.clone()}
                if let Some(rest)=path.strip_prefix(&format!("{from}/")){return format!("{to}/{rest}")}
            }
            path.into()
        };
        let map:BTreeMap<_,_>=paths.iter().filter_map(|p|{
            let q=translate(p);(q!=*p).then(||(p.clone(),q))
        }).collect();
        let mut operations=vec![];
        for (a,b) in &moves{operations.push((self.resolve_rel(a)?,self.resolve_rel(b)?));}
        let mut links=vec![];
        for (a,b) in &map {
            let mut full=vec![a.clone()];
            if let Some(parent)=a.strip_suffix("/index.md"){full.push(parent.to_string())}
            full.retain(|s|s.contains('/'));
            let before=derive_note_title(a);
            let after=derive_note_title(b);
            if !full.is_empty(){links.push((full,b.clone()));}
            if paths.iter().filter(|p|derive_note_title(p).eq_ignore_ascii_case(&before)).count()==1{
                let target=if paths.iter().any(|p|p!=a && derive_note_title(&translate(p)).eq_ignore_ascii_case(&after)){b.clone()}else{after};
                links.push((vec![before],target));
            }
        }
        for (a,b) in &operations {
            if !a.exists(){return Err(CoreError::NotFound(a.display().to_string()))}
            if b.exists(){return Err(CoreError::AlreadyExists(b.display().to_string()))}
        }
        let mut changes=vec![];
        let mut updated=vec![];
        for path in &paths{
            let raw=fs::read_to_string(self.resolve_rel(path)?)?;
            let (mut props,body)=parse_frontmatter(&raw);
            let mut dirty=false;
            if path==&old {
                if let Some(t)=&title{
                    props.insert("title".into(),Value::String(t.clone()));
                    dirty=true;
                }
            }
            for (key,val) in props.iter_mut(){
                if matches!(key.as_str(),"tags"|"aliases"){continue}
                if let Some(list)=val.as_array_mut(){
                    for item in list.iter_mut(){
                        if let Some(next)=item.as_str().and_then(|s|map.get(s)){*item=Value::String(next.clone());dirty=true;}
                    }
                }
            }
            let rewritten=rewrite_body(&body,&links);
            if dirty || rewritten!=body{
                checked_parts(&raw)?;
                let next=if !dirty && raw.ends_with(&body) {format!("{}{}",&raw[..raw.len()-body.len()],rewritten)}else{serialize_frontmatter(&props,&rewritten)?};
                if let Some(save)=backup {save(path,&raw)?;}
                let dest=translate(path);
                if rewritten!=body || path!=&old {updated.push(dest.clone());}
                changes.push((self.resolve_rel(&dest)?,raw,next));
            }
        }
        for entry in self.walk_vault_files(){
            let path=self.to_rel(entry.path())?;
            if !path.ends_with("_database.json") && !path.ends_with(".base.json"){continue}
            let raw=fs::read_to_string(entry.path())?;
            let mut cfg:Value=serde_json::from_str(&raw)?;
            let mut dirty=false;
            let mut fix=|value:&mut Value|{
                if let Some(v)=value.as_str(){
                    let next=translate(v);
                    if v!=next {*value=Value::String(next);dirty=true;}
                }
            };
            if let Some(v)=cfg.pointer_mut("/source/folder"){fix(v);}
            if let Some(cols)=cfg.get_mut("columns").and_then(Value::as_array_mut){
                for col in cols{if let Some(v)=col.get_mut("relation_target"){fix(v);}}
            }
            if dirty{if let Some(save)=backup {save(&path,&raw)?;} changes.push((self.resolve_rel(&translate(&path))?,raw,serde_json::to_string_pretty(&cfg)?));}
        }
        // Plan history moves after the backup callback has created the first snapshot.
        let history = |s:&String| self.meta_dir().join("history").join(&format!("{:x}",Sha256::digest(s.as_bytes()))[..16]);
        for (a,b) in &map {
            if history(a).exists(){
                if history(b).exists(){return Err(CoreError::AlreadyExists(b.clone()));}
                operations.push((history(a),history(b)));
            }
        }
        let mut done:Vec<(PathBuf,PathBuf)>=vec![];
        let mut dirs=vec![];
        let result=(||->CoreResult<()>{
            for (from,to) in operations{
                if let Some(dir)=to.parent().filter(|p|!p.exists()){fs::create_dir(dir)?;dirs.push(dir.to_owned());}
                fs::rename(&from,&to)?;
                done.push((from,to));
            }
            commit(&changes)
        })();
        if let Err(e)=result{
            for (a,b) in done.iter().rev(){fs::rename(b,a)?;}
            for dir in dirs{let _=fs::remove_dir(dir);}
            return Err(e);
        }
        Ok(RenameResult{old_path:old,new_path:new,updated_files:updated,moved:map})
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn paths_anchors_and_collision(){
        let t=tempfile::tempdir().unwrap();
        let v=Vault::open(t.path()).unwrap();
        for folder in ["A","B"] {v.create_note(Some(folder),"Item",None,None).unwrap();}
        v.create_note(None,"Refs",Some("[[A/Item#h|alias]] [[Item]] `[[A/Item]]`\n```\n[[A/Item]]\n```"),None).unwrap();
        v.rename_note("A/Item.md","New").unwrap();
        let note=v.read_note("Refs.md").unwrap();
        assert!(note.body.contains("[[A/New#h|alias]] [[Item]] `[[A/Item]]`"));
        assert!(note.body.contains("\n[[A/Item]]\n"));
        v.create_note(None,"A",None,None).unwrap();
        v.create_note(Some("A"),"Item",None,None).unwrap();
        assert!(v.nest_page_under("B/Item.md","A.md").is_err());
        assert!(v.read_note("A.md").is_ok());
        assert!(!t.path().join("A/index.md").exists());
    }

    #[test]
    fn child_moves_with_parent_and_keeps_references(){
        let t=tempfile::tempdir().unwrap();
        let v=Vault::open(t.path()).unwrap();
        v.create_note(None,"Parent",Some("hello"),None).unwrap();
        v.create_child("Parent.md","Child",Some("minutes"),None).unwrap();
        v.create_note(None,"Ref",Some("[[Parent/Child#section|alias]]"),Some(BTreeMap::from([("links".into(),serde_json::json!(["Parent/Child.md"]))]))).unwrap();
        let result=v.rename_note("Parent/index.md","Renamed").unwrap();
        assert_eq!(result.moved["Parent/Child.md"],"Renamed/Child.md");
        let note=v.read_note("Ref.md").unwrap();
        assert!(note.body.contains("[[Renamed/Child#section|alias]]"));
        assert_eq!(note.properties["links"][0],"Renamed/Child.md");
        v.create_note(None,"Other",None,None).unwrap();
        v.nest_page_under("Renamed/index.md","Other.md").unwrap();
        assert_eq!(v.read_note("Other/Renamed/Child.md").unwrap().body,"minutes");
    }
}
