use crate::{parse_frontmatter, serialize_frontmatter, CoreError, CoreResult, NoteDocument, Vault};
use serde_json::Value;
use std::{collections::BTreeMap, fs, io::Write, path::Path};

type Props = BTreeMap<String, Value>;

fn conflict(reason: &str) -> CoreError {
    CoreError::InvalidOperation(format!("CONFLICT: {reason}"))
}

// A Windows reader can allow edits while denying replacement. Check for
// DELETE access *before* comparing contents so we never validate stale bytes
// while waiting for that reader. No delete-on-close flag is set.
#[cfg(windows)]
fn open_for_validation(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    const GENERIC_READ: u32 = 0x8000_0000;
    const DELETE: u32 = 0x0001_0000;
    const SHARE_READ_DELETE: u32 = 0x01 | 0x04;
    fs::OpenOptions::new()
        .access_mode(GENERIC_READ | DELETE)
        .share_mode(SHARE_READ_DELETE)
        .open(path)
}

#[cfg(not(windows))]
fn open_for_validation(path: &Path) -> std::io::Result<fs::File> {
    fs::File::open(path)
}

/// Serialize cooperating processes on the vault, then check the original bytes
/// immediately before replacing the destination. Never truncate a live note.
pub fn replace(path: &Path, text: &str, expected: Option<&str>) -> CoreResult<()> {
    let parent = path.parent().ok_or_else(|| CoreError::InvalidPath(path.display().to_string()))?;
    let mut tmp = tempfile::Builder::new().prefix(".vellum-").tempfile_in(parent)?;
    tmp.write_all(text.as_bytes())?;
    // Windows readers can briefly deny MoveFileEx even while allowing reads.
    // Only retry a conditional write, using the same temporary file and
    // rechecking both the destination and its bytes on every attempt.
    let mut delays = [10, 20, 40, 80, 160].into_iter();
    let mut retry = |error: std::io::Error| -> CoreResult<()> {
        if cfg!(windows) && expected.is_some() && matches!(error.raw_os_error(), Some(5 | 32 | 33)) {
            if let Some(ms) = delays.next() {
                std::thread::sleep(std::time::Duration::from_millis(ms));
                return Ok(());
            }
        }
        Err(error.into())
    };
    loop {
        match fs::symlink_metadata(path) {
            Ok(meta) => {
                if meta.permissions().readonly() || meta.file_type().is_symlink() || !meta.is_file() {
                    return Err(CoreError::InvalidOperation("目标只读或不是普通文件".into()));
                }
                tmp.as_file().set_permissions(meta.permissions())?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        tmp.as_file().sync_all()?;
        if let Some(before) = expected {
            use std::io::Read;
            let mut target = match open_for_validation(path) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound =>
                    return Err(conflict("文件已移动或删除")),
                Err(e) => {
                    retry(e)?;
                    continue;
                }
            };
            let mut contents = String::with_capacity(before.len());
            if target.read_to_string(&mut contents).is_err() || contents != before {
                return Err(conflict("文件已变更，请重新核对"));
            }
            // MoveFileEx requires the destination handle to be closed.
        }
        match tmp.persist(path) {
            Ok(_) => return Ok(()),
            Err(e) => {
                tmp = e.file;
                retry(e.error)?;
            }
        }
    }
}

pub fn checked_parts(raw:&str)->CoreResult<(Props,String)> {
    let parts=parse_frontmatter(raw);
    let normalized=raw.replace("\r\n","\n");
    if normalized.starts_with("---\n") && parts.1==normalized {
        return Err(CoreError::InvalidOperation("请在源码中修复 YAML 属性".into()));
    }
    Ok(parts)
}

impl Vault {
    pub fn writer(&self)->CoreResult<fs::File>{
        let guard=fs::OpenOptions::new().create(true).truncate(false).write(true).open(self.meta_dir().join("write.lock"))?;
        guard.lock()?;
        Ok(guard)
    }

    pub fn save_checked(&self,path:&str,base:&str,body:&str,properties:Option<Props>,raw:Option<&str>)->CoreResult<NoteDocument>{
        let _guard=self.writer()?;
        let abs=self.resolve_rel(path)?;
        let disk=fs::read_to_string(&abs).map_err(|e| if e.kind()==std::io::ErrorKind::NotFound {conflict("文件已移动或删除")}else{e.into()})?;
        let output=if let Some(source)=raw {
            checked_parts(source)?;
            if base!=disk && source!=disk { return Err(conflict("源码已被其他编辑器修改")); }
            source.to_string()
        } else {
            let (original,old_body)=checked_parts(base)?;
            let (mut merged,disk_body)=checked_parts(&disk)?;
            if original.get("id")!=merged.get("id") { return Err(conflict("页面标识已变更")); }
            if let Some(local)=properties {
                for key in original.keys().chain(local.keys()){
                    if key=="updated_at" || original.get(key)==local.get(key) {continue}
                    if original.get(key)!=merged.get(key) && local.get(key)!=merged.get(key) {
                        return Err(conflict(&format!("属性 {key} 存在不同修改")));
                    }
                    match local.get(key){
                        Some(value)=>{merged.insert(key.clone(),value.clone());},
                        None=>{merged.remove(key);}
                    }
                }
            }
            let next_body=if body==old_body {&disk_body} else if disk_body==old_body || disk_body==body {body} else {return Err(conflict("正文存在不同修改"))};
            merged.entry("id".into()).or_insert_with(|| Value::String(uuid::Uuid::new_v4().to_string()));
            merged.insert("updated_at".into(),Value::String(chrono::Utc::now().to_rfc3339()));
            serialize_frontmatter(&merged,next_body)?
        };
        replace(&abs,&output,Some(&disk))?;
        self.read_note(path)
    }
}

/// Caller holds the vault writer lock. Roll back only our own exact writes.
pub fn commit(changes:&[(std::path::PathBuf,String,String)])->CoreResult<()> {
    for (i,(path,old,next)) in changes.iter().enumerate() {
        if let Err(error)=replace(path,next,Some(old)) {
            let mut failed=vec![];
            for (p,before,after) in changes[..i].iter().rev() {
                if replace(p,before,Some(after)).is_err(){failed.push(p.display().to_string());}
            }
            if !failed.is_empty(){return Err(CoreError::InvalidOperation(format!("{error}，这些文件需要手动核对：{}",failed.join(", "))))}
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn validation_refuses_delete_locks_and_concurrent_writers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, "before").unwrap();
        use std::os::windows::fs::OpenOptionsExt;
        let reader = fs::OpenOptions::new().read(true).share_mode(3).open(&path).unwrap();
        assert_eq!(open_for_validation(&path).unwrap_err().raw_os_error(), Some(32));
        drop(reader);
        let guard = open_for_validation(&path).unwrap();
        assert_eq!(fs::write(&path, "racing edit").unwrap_err().raw_os_error(), Some(32));
        assert_eq!(fs::read_to_string(&path).unwrap(), "before");
        drop(guard);
        fs::write(&path, "external").unwrap();
        assert!(replace(&path, "stale", Some("before")).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    }

    #[cfg(windows)]
    #[test]
    fn windows_short_file_lock_and_concurrent_edit() {
        use std::{os::windows::fs::OpenOptionsExt, thread, time::Duration};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("course.json");
        fs::write(&path, "before").unwrap();
        // A reader permits edits but temporarily denies deletion/atomic replacement.
        let open_reader = || fs::OpenOptions::new().read(true).share_mode(3).open(&path).unwrap();
        let reader = open_reader();
        let release = thread::spawn(move || {
            thread::sleep(Duration::from_millis(45));
            drop(reader);
        });
        let result = replace(&path, "saved", Some("before"));
        release.join().unwrap();
        result.unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "saved");

        let reader = open_reader();
        let file = path.clone();
        let edit = thread::spawn(move || {
            thread::sleep(Duration::from_millis(45));
            fs::write(file, "external").unwrap();
            drop(reader);
        });
        let err = replace(&path, "stale", Some("saved")).unwrap_err();
        edit.join().unwrap();
        assert!(err.to_string().contains("CONFLICT"), "{err}");
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");

        let _reader = open_reader();
        assert!(replace(&path, "blocked", Some("external")).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn merge_and_reject_stale_writes(){
        let tmp=tempfile::tempdir().unwrap();
        let v=Vault::open(tmp.path()).unwrap();
        let note=v.create_note(None,"A",Some("old"),None).unwrap();
        v.patch_note_properties(&note.path,BTreeMap::from([("status".into(),Value::from("done"))])).unwrap();
        let next=v.save_checked(&note.path,&note.raw,"new",Some(note.properties.clone()),None).unwrap();
        assert_eq!(next.properties["status"],"done");
        assert_eq!(next.body,"new");
        assert!(v.save_checked(&note.path,&note.raw,"stale",None,None).is_err());
        assert!(v.save_checked(&note.path,&note.raw,"",None,Some("stale")).is_err());
        assert_eq!(v.read_note(&note.path).unwrap().raw,next.raw);
        fs::remove_file(v.resolve_rel(&note.path).unwrap()).unwrap();
        assert!(v.save_checked(&note.path,&next.raw,"other",None,None).is_err());
    }

    #[test]
    fn rollback_when_second_file_changed_or_read_only(){
        let tmp=tempfile::tempdir().unwrap();
        let a=tmp.path().join("a.md");
        let b=tmp.path().join("b.md");
        fs::write(&a,"before").unwrap();
        fs::write(&b,"external").unwrap();
        assert!(commit(&[(a.clone(),"before".into(),"after".into()),(b.clone(),"old".into(),"new".into())]).is_err());
        assert_eq!(fs::read_to_string(&a).unwrap(),"before");
        assert_eq!(fs::read_to_string(&b).unwrap(),"external");
        let original=fs::metadata(&b).unwrap().permissions();
        let mut permissions=original.clone();
        permissions.set_readonly(true);
        fs::set_permissions(&b,permissions).unwrap();
        assert!(replace(&b,"new",None).is_err());
        fs::set_permissions(&b,original).unwrap();
        assert_eq!(fs::read_to_string(b).unwrap(),"external");
    }
}
