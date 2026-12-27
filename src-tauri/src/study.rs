//! Vault-scoped study storage shared by desktop IPC and the local HTTP bridge.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest,Sha256};
use std::{fs,io::{Read,Seek,SeekFrom,Write},path::{Path,PathBuf}};
use vellum_core::{persistence::replace,Vault};
use vellum_index::VaultIndex;

type Result<T> = std::result::Result<T,String>;
const MAX: u64 = 32 * 1024 * 1024;
const CHUNK: usize = 512 * 1024;

#[derive(Deserialize)]
pub struct Request {
    pub root: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag="op",rename_all="camelCase")]
enum Action {
    KnowledgeList,
    KnowledgeRead { id:String },
    KnowledgeSave { id:String, revision:u64, data:Value },
    List,
    Save { id:String, revision:u64, data:Value },
    Upload { token:String, offset:u64, size:u64, chunk:String, ext:String },
    Archive { path:String },
    Parse { key:String },
    Read { key:String },
    Download { key:String, offset:u64 },
    Publish { folder:String, title:String, body:String, previous:Option<Page> },
}

#[derive(Deserialize)]
struct Page {
    path:String,
    hash:String,
}

fn msg(e:impl ToString)->String{e.to_string()}
fn hash(b:&[u8])->String{format!("{:x}",Sha256::digest(b))}
fn safe_id(id:&str)->Result<()>{
    if id.len()!=32 || !id.bytes().all(|c|c.is_ascii_hexdigit()){return Err("课程或任务标识无效".into())}
    Ok(())
}
fn source(dir:&Path,key:&str)->Result<PathBuf>{
    let (id,ext)=key.split_once('.').ok_or("来源标识无效")?;
    if id.len()!=64 || !id.bytes().all(|c|c.is_ascii_hexdigit()) ||
        !matches!(ext,"docx"|"pptx"|"pdf"|"md"|"txt"|"bin"){
        return Err("无效的资料路径".into())
    }
    let p=dir.join(key);
    if p.is_symlink(){return Err("资料不能是符号链接".into())}
    Ok(p)
}

fn capped(path:&Path)->Result<Vec<u8>>{
    let f=fs::File::open(path).map_err(msg)?;
    let mut bytes=Vec::new();
    f.take(MAX+1).read_to_end(&mut bytes).map_err(msg)?;
    if bytes.len() as u64>MAX{return Err("单份资料限 32 MiB，请分拆后导入".into())}
    Ok(bytes)
}

fn finalize(dir:&Path,tmp:&Path,ext:&str)->Result<Value>{
    let bytes=capped(tmp)?;
    let key=format!("{}.{}",hash(&bytes),ext);
    let dest=source(dir,&key)?;
    if dest.exists(){
        if hash(&capped(&dest)?)!=key[..64]{return Err("资料副本已被外部修改，请先核对".into())}
        fs::remove_file(tmp).map_err(msg)?;
    }else{
        fs::rename(tmp,dest).map_err(msg)?;
    }
    Ok(json!(key))
}

fn read_course(p:&Path)->Result<Value>{
    let raw=fs::read_to_string(p).map_err(msg)?;
    let data:Value=serde_json::from_str(&raw).map_err(msg)?;
    if data["schema"]!=1 || !data["revision"].is_u64() || !data["sources"].is_array() ||
        data["id"].as_str()!=p.file_stem().and_then(|s|s.to_str()){
        return Err("课程清单格式异常，已保留原件".into())
    }
    Ok(data)
}

pub fn run(v:&Vault,index:&VaultIndex,req:Request)->Result<Value>{
    if v.root().to_string_lossy()!=req.root{return Err("知识库已切换，请重新进入学习中心".into())}
    let dir=v.meta_dir().join("study");
    if dir.is_symlink() || v.meta_dir().is_symlink(){return Err("无法使用链接目录".into())}
    fs::create_dir_all(&dir).map_err(msg)?;
    match req.action {
        Action::KnowledgeList=>crate::knowledge::list(v),
        Action::KnowledgeRead{id}=>crate::knowledge::read(v,&id),
        Action::KnowledgeSave{id,revision,data}=>crate::knowledge::save(v,&id,revision,data),
        Action::List=>{
            let mut courses=vec![];
            let mut warnings=vec![];
            for e in fs::read_dir(&dir).map_err(msg)?{
                let p=e.map_err(msg)?.path();
                if p.extension().and_then(|s|s.to_str())==Some("json") && !p.is_symlink(){
                    match read_course(&p){
                        Ok(data)=>courses.push(data),
                        Err(e)=>warnings.push(format!("{}：{e}",p.display()))
                    }
                }
            }
            Ok(json!({"courses":courses,"warnings":warnings}))
        }
        Action::Save{id,revision,mut data}=>{
            safe_id(&id)?;
            let _lock=v.writer().map_err(msg)?;
            let path=dir.join(format!("{id}.json"));
            if path.is_symlink() || data["id"]!=id || !data["sources"].is_array() || data["schema"]!=1 {
                return Err("课程清单无效".into())
            }
            let before=if path.exists(){Some(fs::read_to_string(&path).map_err(msg)?)}else{None};
            let current=if let Some(raw)=before.as_ref(){
                serde_json::from_str::<Value>(raw).map_err(msg)?["revision"].as_u64().ok_or("清单版本错误")?
            }else{0};
            if current!=revision{return Err("课程在别处已更新，请重新加载后再试".into())}
            data["revision"]=json!(revision+1);
            let raw=serde_json::to_string(&data).map_err(msg)?;
            if raw.len()>1_800_000{return Err("课程清单过大，请拆分课程".into())}
            replace(&path,&raw,before.as_deref()).map_err(msg)?;
            Ok(json!(revision+1))
        }
        Action::Upload{token,offset,size,chunk,ext}=>{
            safe_id(&token)?;
            if size>MAX || chunk.len()>CHUNK*2{return Err("资料超过 32 MiB 或分块过大".into())}
            let data=STANDARD.decode(chunk).map_err(msg)?;
            if data.len()>CHUNK || offset>size || offset+data.len() as u64>size{return Err("分块长度异常".into())}
            let _lock=v.writer().map_err(msg)?;
            let tmp=dir.join(format!("{token}.part"));
            if tmp.is_symlink(){return Err("临时路径无效".into())}
            let mut f=fs::OpenOptions::new().write(true).create(true).truncate(offset==0).open(&tmp).map_err(msg)?;
            if f.metadata().map_err(msg)?.len()!=offset{return Err("传输中断，请重选文件".into())}
            f.seek(SeekFrom::Start(offset)).map_err(msg)?;
            f.write_all(&data).map_err(msg)?;
            if offset+data.len() as u64==size{
                f.sync_all().map_err(msg)?;
                drop(f);
                finalize(&dir,&tmp,&ext)
            }else{Ok(Value::Null)}
        }
        Action::Archive{path}=>{
            if !path.ends_with(".md") || path.contains(':') || path.split(['\\','/']).any(|s|s.starts_with('.')){
                return Err("请选择库内 Markdown 笔记".into())
            }
            let src=v.resolve_rel(&path).map_err(msg)?.canonicalize().map_err(msg)?;
            if !src.starts_with(v.root().canonicalize().map_err(msg)?){return Err("笔记不在当前知识库".into())}
            let data=capped(&src)?;
            let _lock=v.writer().map_err(msg)?;
            let tmp=dir.join(format!("{}.part",uuid::Uuid::new_v4().simple()));
            fs::write(&tmp,data).map_err(msg)?;
            finalize(&dir,&tmp,"md")
        }
        Action::Parse{key}=>{
            let path=source(&dir,&key)?;
            let bytes=capped(&path)?;
            if hash(&bytes)!=key[..64]{return Err("原件指纹不一致，请重新导入".into())}
            let ext=&key[65..];
            let parsed=std::panic::catch_unwind(||vellum_converter::study::extract(ext,&bytes))
                .map_err(|_|"资料无法解析，请另存后重试")??;
            let cache=dir.join(format!("{key}.parts"));
            replace(&cache,&serde_json::to_string(&parsed).map_err(msg)?,None).map_err(msg)?;
            Ok(json!({"count":parsed.parts.len(),"warnings":parsed.warnings}))
        }
        Action::Read{key}=>{
            let path=source(&dir,&key)?;
            let cache=dir.join(format!("{key}.parts"));
            if cache.is_symlink(){return Err("缓存路径无效".into())}
            let mut parsed:Value=serde_json::from_slice(&capped(&cache)?).map_err(msg)?;
            parsed["missing"]=json!(!path.is_file());
            Ok(parsed)
        }
        Action::Download{key,offset}=>{
            let mut f=fs::File::open(source(&dir,&key)?).map_err(msg)?;
            let size=f.metadata().map_err(msg)?.len();
            if size>MAX || offset>size{return Err("原件长度异常".into())}
            f.seek(SeekFrom::Start(offset)).map_err(msg)?;
            let mut data=vec![0;CHUNK.min((size-offset) as usize)];
            f.read_exact(&mut data).map_err(msg)?;
            Ok(json!({"chunk":STANDARD.encode(data),"size":size}))
        }
        Action::Publish{folder,title,body,previous}=>{
            let folder=format!("课程复习/{}",vellum_core::sanitize_filename(&folder));
            let parent=v.resolve_rel(&folder).map_err(msg)?;
            if parent.is_symlink() || v.root().join("课程复习").is_symlink(){return Err("复习目录无效".into())}
            let doc=if let Some(page)=previous{
                if !page.path.starts_with(&format!("{folder}/")) || !page.path.ends_with(".md")
                    || page.path[folder.len()+1..].contains(['/', '\\',':']){return Err("课程页面位置已变化".into())}
                let prev=v.read_note(&page.path).map_err(|_|"已移动或删除，未自动重建复习页")?;
                if hash(prev.body.as_bytes())!=page.hash{return Err(format!("{} 已有手写修改，保留当前稿。可另存一份对照。",page.path))}
                if prev.body.trim()==body.trim(){return Ok(json!({"path":prev.path,"hash":page.hash}))}
                vellum_sync::HistoryManager::record_snapshot(v,&page.path,&prev.raw,None).map_err(msg)?;
                v.save_checked(&page.path,&prev.raw,&body,None,None).map_err(msg)?
            }else{
                v.create_note(Some(&folder),&title,Some(&body),None).map_err(msg)?
            };
            index.upsert_note(v,&doc.path).map_err(msg)?;
            Ok(json!({"path":doc.path,"hash":hash(doc.body.as_bytes())}))
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn archive_chunks_guards_and_manual_edits(){
        let tmp=tempfile::tempdir().unwrap();
        let v=Vault::open(tmp.path()).unwrap();
        let index=VaultIndex::open(&v).unwrap();
        let call=|mut r:Value|{
            r["root"]=json!(v.root().to_string_lossy());
            run(&v,&index,serde_json::from_value(r).unwrap())
        };
        let id="a".repeat(32);
        let save=json!({"op":"save","id":id,"revision":0,"data":{"id":id,"sources":[],"schema":1}});
        assert_eq!(call(save.clone()).unwrap(),1);
        assert!(call(save).is_err());
        assert!(call(json!({"op":"read","key":"../danger"})).is_err());
        let chunk=|offset:u64,data:&str|call(json!({"op":"upload","token":id,"ext":"txt","size":6,"offset":offset,"chunk":STANDARD.encode(data)}));
        assert!(chunk(0,"abc").unwrap().is_null());
        assert!(chunk(2,"def").is_err());
        let key=chunk(3,"def").unwrap();
        assert_eq!(key,chunk(0,"abcdef").unwrap());
        assert_eq!(call(json!({"op":"parse","key":key})).unwrap()["count"],1);
        assert_eq!(call(json!({"op":"read","key":key})).unwrap()["parts"][0]["text"],"abcdef");
        let publish=|previous:Value,body:&str|call(json!({"op":"publish","title":"总览","folder":"测试","body":body,"previous":previous}));
        let page=publish(Value::Null,"old").unwrap();
        let next=publish(page,"updated").unwrap();
        let path=next["path"].as_str().unwrap();
        v.write_note_raw(path,"my own").unwrap();
        assert!(publish(next.clone(),"new").is_err());
        assert_eq!(v.read_note(path).unwrap().raw,"my own");
    }
}
