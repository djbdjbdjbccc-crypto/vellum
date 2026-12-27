//! Read-only, location-preserving extraction for the study workspace.
use quick_xml::{events::{BytesStart,Event}, Reader};
use serde::{Deserialize,Serialize};
use std::{collections::HashMap,io::{Cursor,Read},sync::LazyLock};
use zip::ZipArchive;
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
type Result<T> = std::result::Result<T,String>;

#[derive(Default,Serialize,Deserialize,Debug)]
pub struct Extract {
    pub parts: Vec<Part>,
    pub warnings: Vec<String>,
    #[serde(skip)]
    size: usize,
}
#[derive(Serialize,Deserialize,Debug)]
pub struct Part {
    pub text:String,
    pub at:String,
    pub heading:bool,
    pub emphasis:String,
}

static CHAPTER: LazyLock<regex::Regex> = LazyLock::new(||regex::Regex::new(r"^(第[一二三四五六七八九十百零〇\d]+[章节单元篇]|(?i:chapter|unit)\s+\d+)").unwrap());
impl Extract {
    fn push(&mut self,text:&str,at:String,heading:bool,emphasis:String)->Result<()> {
        let text=text.trim();
        if text.is_empty(){return Ok(())}
        self.size+=text.len();
        if self.size>4*1024*1024 || self.parts.len()>=30000 {
            return Err("提取内容过长，请按章节拆分后重试".into())
        }
        self.parts.push(Part{text:text.to_owned(),at,heading:heading || (text.chars().count()<=50 && CHAPTER.is_match(text) && !text.contains(['。','？','：'])),emphasis});
        Ok(())
    }
}

fn attr(tag:&BytesStart<'_>,key:&[u8])->String{
    tag.attributes().flatten().find(|a|a.key.as_ref()==key)
        .and_then(|a|a.unescape_value().ok().map(|v|v.into_owned())).unwrap_or_default()
}

fn xml(zip:&mut Archive<'_>,name:&str,budget:&mut u64)->Result<String>{
    let entry=zip.by_name(name).map_err(|_|format!("文档缺少 {name}"))?;
    let n=entry.size();
    if n>*budget || n>24*1024*1024{return Err("解压内容过大，请分拆文档".into())}
    let mut s=String::new();
    let read=entry.take(n+1).read_to_string(&mut s).map_err(|_|"无法读取文档结构")? as u64;
    if read!=n{return Err("文档长度异常".into())}
    *budget-=read;
    Ok(s)
}

// Read visible text runs only. Field instructions, embedded objects and deleted runs are not followed.
fn office_text(s:&str,out:&mut Extract,prefix:&str)->Result<()>{
    let word=prefix.is_empty();
    let mut reader=Reader::from_str(s);
    reader.config_mut().expand_empty_elements=true;
    let (mut paragraph,mut table,mut row,mut col)=(0,0,0,0);
    let (mut in_table,mut in_text,mut heading,mut deleted)=(false,false,false,false);
    let mut text=String::new();
    let mut marks=Vec::new();
    loop {
        match reader.read_event().map_err(|e|format!("文档 XML 无效：{e}"))? {
            Event::Start(e)=>match e.name().as_ref(){
                b"w:tbl"=>{table+=1;row=0;in_table=true}
                b"w:tr"=>{row+=1;col=0}
                b"w:tc"=>col+=1,
                b"w:del"=>deleted=true,
                b"w:p"|b"a:p"=>{paragraph+=1; heading=false; text.clear(); marks.clear()}
                b"w:t"|b"a:t"=>in_text=!deleted,
                b"w:tab"=>text.push('\t'),
                b"w:br"|b"w:cr"|b"a:br"=>text.push('\n'),
                b"w:pStyle"=>{
                    let style=attr(&e,b"w:val").to_lowercase();
                    heading=style.starts_with("heading") || style.starts_with("标题") || style=="title" || matches!(style.as_str(),"1"|"2"|"3")
                }
                b"w:b" if !matches!(attr(&e,b"w:val").as_str(),"0"|"false"|"off")=>marks.push("加粗"),
                b"w:highlight" if attr(&e,b"w:val")!="none"=>marks.push("高亮"),
                b"w:color"=> {
                    let c=attr(&e,b"w:val").to_ascii_uppercase();
                    if !matches!(c.as_str(),""|"AUTO"|"000000"){
                        marks.push(if matches!(c.as_str(),"FF0000"|"C00000"|"E60000"){"标红"}else{"彩色"})
                    }
                }
                _=>()
            },
            Event::Text(e) if in_text=>text.push_str(&e.unescape().map_err(|_|"文字编码异常")?),
            Event::End(e)=>match e.name().as_ref(){
                b"w:t"|b"a:t"=>in_text=false,
                b"w:tbl"=>in_table=false,
                b"w:del"=>deleted=false,
                b"w:p"|b"a:p"=>{
                    let at=if in_table{format!("表 {table} · {row} 行 {col} 列 · 第 {paragraph} 段")}
                    else if word{format!("第 {paragraph} 段")}else{format!("{prefix} · 第 {paragraph} 段")};
                    marks.sort_unstable();marks.dedup();
                    out.push(&text,at,heading,marks.join("、"))?;
                }
                _=>()
            },
            Event::Eof=>break,
            _=>()
        }
    }
    Ok(())
}

fn tags(s:&str,name:&[u8],k:&[u8],v:&[u8])->Result<Vec<(String,String)>>{
    let mut r=Reader::from_str(s);
    let mut result=Vec::new();
    loop {
        match r.read_event().map_err(|_|"课件结构异常")? {
            Event::Start(e)|Event::Empty(e) if e.local_name().as_ref()==name=>result.push((attr(&e,k),attr(&e,v))),
            Event::Eof=>break,
            _=>()
        }
    }
    Ok(result)
}

fn slides(zip:&mut Archive<'_>,out:&mut Extract,budget:&mut u64)->Result<()>{
    // Presentation order may differ from the numeric suffix of the part name.
    let order=tags(&xml(zip,"ppt/presentation.xml",budget)?,b"sldId",b"r:id",b"id")?;
    let rels:HashMap<_,_>=tags(&xml(zip,"ppt/_rels/presentation.xml.rels",budget)?,b"Relationship",b"Id",b"Target")?.into_iter().collect();
    if order.len()>1000{return Err("课件超过 1000 张，请拆分".into())}
    for (i,(id,_)) in order.iter().enumerate(){
        let page=i+1;
        let part=rels.get(id).ok_or("找不到幻灯片关系")?.rsplit('/').next().unwrap();
        let before=out.parts.len();
        office_text(&xml(zip,&format!("ppt/slides/{part}"),budget)?,out,&format!("第 {page} 张"))?;
        if before==out.parts.len(){out.warnings.push(format!("第 {page} 张未读到文字"))}
        let name=format!("ppt/slides/_rels/{part}.rels");
        if zip.index_for_name(&name).is_some(){
            for (kind,path) in tags(&xml(zip,&name,budget)?,b"Relationship",b"Type",b"Target")?{
                if kind.ends_with("/notesSlide"){
                    let note=path.rsplit('/').next().unwrap();
                    office_text(&xml(zip,&format!("ppt/notesSlides/{note}"),budget)?,out,&format!("第 {page} 张备注"))?;
                }
            }
        }
    }
    Ok(())
}

pub fn extract(ext:&str,bytes:&[u8])->Result<Extract>{
    let mut out=Extract::default();
    match ext {
        "md"|"txt"=>{
            let s=std::str::from_utf8(bytes).map_err(|_|"请另存为 UTF-8 文本")?.trim_start_matches('\u{feff}');
            let mut start=0;
            if ext=="md" && s.lines().next()==Some("---"){
                if let Some(i)=s.lines().skip(1).position(|l|l=="---"){start=i+2}
            }
            for (i,l) in s.lines().enumerate().skip(start){
                let heading=ext=="md" && l.starts_with('#') && l.trim_start_matches('#').starts_with(' ');
                let emphasis=if l.contains("**"){"加粗"}else if l.contains("=="){"高亮"}else{""};
                out.push(l,format!("第 {} 行",i+1),heading,emphasis.into())?;
            }
        }
        "docx"|"pptx"=>{
            let mut zip=ZipArchive::new(Cursor::new(bytes)).map_err(|_|"文档损坏或已加密，请另存为未加密的副本")?;
            let mut budget=48*1024*1024;
            if ext=="docx"{office_text(&xml(&mut zip,"word/document.xml",&mut budget)?,&mut out,"")?}
            else{slides(&mut zip,&mut out,&mut budget)?}
        }
        "pdf"=>{
            let pdf=lopdf::Document::load_mem(bytes).map_err(|_|"PDF 无法打开，请检查文件或解除加密")?;
            if pdf.is_encrypted(){return Err("请先解除 PDF 加密".into())}
            let pages=pdf.get_pages();
            if pages.len()>600{return Err("PDF 超过 600 页，请按章节拆分".into())}
            for n in pages.keys(){
                let txt=pdf.extract_text(&[*n]).unwrap_or_default();
                if !txt.chars().any(|c|c.is_alphanumeric()) || txt.contains('\u{fffd}') {
                    out.warnings.push(format!("第 {n} 页无法可靠读取，请查看原件或先做 OCR"));
                    continue
                }
                for (i,l) in txt.lines().enumerate(){
                    out.push(l,format!("第 {n} 页 · 文本行 {}",i+1),false,String::new())?;
                }
            }
        }
        _=>return Err("请另存为 DOCX、PPTX、文字 PDF、MD 或 TXT".into())
    }
    if out.parts.is_empty(){out.warnings.push("没有可用文字，图片或扫描件请先做 OCR".into())}
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn archive(files:&[(&str,&str)])->Vec<u8>{
        let mut w=zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (path,s) in files{
            w.start_file(*path,zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(s.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }
    #[test]
    fn word_locations_and_styles(){
        let data=archive(&[("word/document.xml",r#"<w:body><w:p><w:pStyle w:val="Heading1"/><w:t>概念</w:t></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:b/><w:highlight w:val="yellow"/><w:color w:val="FF0000"/><w:t>甲&amp;乙</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>"#)]);
        let parts=extract("docx",&data).unwrap().parts;
        assert!(parts[0].heading);
        assert_eq!(parts[1].text,"甲&乙");
        assert!(parts[1].at.contains("表 1 · 1 行 1 列"));
        for mark in ["标红","加粗","高亮"]{assert!(parts[1].emphasis.contains(mark))}
    }
    #[test]
    fn powerpoint_uses_relationships(){
        let data=archive(&[
            ("ppt/presentation.xml",r#"<p:sldId r:id="rId2"/>"#),
            ("ppt/_rels/presentation.xml.rels",r#"<Relationship Id="rId2" Target="slides/slide9.xml"/>"#),
            ("ppt/slides/slide9.xml","<a:p><a:t>正文</a:t></a:p>"),
            ("ppt/slides/_rels/slide9.xml.rels",r#"<Relationship Type="x/notesSlide" Target="../notesSlides/notesSlide7.xml"/>"#),
            ("ppt/notesSlides/notesSlide7.xml","<a:p><a:t>讲稿</a:t></a:p>")
        ]);
        let p=extract("pptx",&data).unwrap().parts;
        assert_eq!(p[0].text,"正文");assert!(p[1].at.starts_with("第 1 张备注"));
    }
    #[test]
    fn line_numbers_and_invalid_files(){
        let p=extract("md",b"---\na: b\n---\n\n# Test\n**important**").unwrap().parts;
        assert_eq!(p[0].at,"第 5 行");assert!(p[0].heading);assert_eq!(p[1].emphasis,"加粗");
        for ext in ["pdf","doc","docx","pptx"]{assert!(extract(ext,b"bad").is_err())}
    }
}
