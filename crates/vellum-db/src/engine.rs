use crate::formula::FormulaPlan;
use crate::relations::{add_reverse, reserved, Scope};
use crate::schema::{
    ColumnDef, DatabaseConfig, DatabaseGroup, DatabaseQueryResponse, DatabaseRow, FilterRule,
    QuerySource, SelectOption, SortRule, ViewConfig,
};
use serde_json::Value as JsonValue;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use thiserror::Error;
use uuid::Uuid;
use vellum_core::{normalize_rel_path, Vault, DATABASE_MANIFEST};
use vellum_index::VaultIndex;

#[derive(Debug, Error)]
pub enum DbError {
    #[error("Core error: {0}")]
    Core(#[from] vellum_core::CoreError),

    #[error("Index error: {0}")]
    Index(#[from] vellum_index::IndexError),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
}

pub type DbResult<T> = Result<T, DbError>;

/// Database engine executing Notion-style multi-view Folder DBs (`_database.json`)
/// and Obsidian Bases cross-folder queries (`.base.json`).
pub struct DatabaseEngine;

impl DatabaseEngine {
    pub fn load_config(vault: &Vault, db_rel_path: &str) -> DbResult<DatabaseConfig> {
        let clean = normalize_rel_path(db_rel_path);
        let abs = vault.resolve_rel(&clean)?;
        let raw = fs::read_to_string(&abs)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save_config(
        vault: &Vault,
        db_rel_path: &str,
        config: &DatabaseConfig,
    ) -> DbResult<DatabaseConfig> {
        Self::save_config_checked(vault, db_rel_path, config, None)
    }

    pub fn save_config_checked(
        vault: &Vault, db_rel_path: &str, config: &DatabaseConfig, expected: Option<&DatabaseConfig>,
    ) -> DbResult<DatabaseConfig> {
        let clean = normalize_rel_path(db_rel_path);
        if !clean.ends_with(DATABASE_MANIFEST) && !clean.ends_with(".base.json") {
            return Err(vellum_core::CoreError::InvalidPath(clean).into());
        }
        let abs = vault.resolve_rel(&clean)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent)?;
        }
        let _guard=vault.writer()?;
        let mut prior = None;
        let mut changes = Vec::new();
        if let Some(expected) = expected {
            let raw = fs::read_to_string(&abs)?;
            let disk: DatabaseConfig = serde_json::from_str(&raw)?;
            if serde_json::to_value(disk)? != serde_json::to_value(expected)? {
                return Err(vellum_core::CoreError::InvalidOperation("视图设置已变化，请关闭设置后重新打开核对".into()).into());
            }
            add_reverse(vault, &clean, config, expected, &mut changes)?;
            prior = Some(raw);
        }
        let next = serde_json::to_string_pretty(config)?;
        if let Some(raw) = prior {
            changes.push((abs, raw, next));
            vellum_core::persistence::commit(&changes)?;
        } else {
            vellum_core::persistence::replace(&abs, &next, None)?;
        }
        Ok(config.clone())
    }

    /// Create a new Folder Database (`<folder>/_database.json`) with default starter schema & 5 views.
    pub fn create_database(
        vault: &Vault,
        folder_name: &str,
        name: &str,
        icon: Option<String>,
    ) -> DbResult<String> {
        let safe_folder = normalize_rel_path(folder_name);
        let rel_path = format!("{safe_folder}/{DATABASE_MANIFEST}");
        let cfg = DatabaseConfig {
            id: Uuid::new_v4().to_string(),
            name: name.to_string(),
            icon: icon.or_else(|| Some("🗄️".to_string())),
            description: Some(String::new()),
            mode: "folder".to_string(),
            source: QuerySource {
                folder: Some(safe_folder.clone()),
                tags: Vec::new(),
                all_vault: false,
            },
            columns: vec![
                ColumnDef {
                    id: "title".into(),
                    name: "名称".into(),
                    col_type: "title".into(),
                    width: Some(220),
                    options: vec![],
                    relation_target: None,
                    relation_reverse_column: None,
                    rollup_relation: None,
                    rollup_property: None,
                    rollup_aggregation: None,
                    formula: None,
                },
                ColumnDef {
                    id: "status".into(),
                    name: "状态".into(),
                    col_type: "status".into(),
                    width: Some(120),
                    options: vec![
                        SelectOption { label: "待开始".into(), color: "gray".into() },
                        SelectOption { label: "进行中".into(), color: "blue".into() },
                        SelectOption { label: "已完成".into(), color: "green".into() },
                    ],
                    relation_target: None,
                    relation_reverse_column: None,
                    rollup_relation: None,
                    rollup_property: None,
                    rollup_aggregation: None,
                    formula: None,
                },
                ColumnDef {
                    id: "tags".into(),
                    name: "标签".into(),
                    col_type: "multi_select".into(),
                    width: Some(160),
                    options: vec![],
                    relation_target: None,
                    relation_reverse_column: None,
                    rollup_relation: None,
                    rollup_property: None,
                    rollup_aggregation: None,
                    formula: None,
                },
                ColumnDef {
                    id: "due_date".into(),
                    name: "日期".into(),
                    col_type: "date".into(),
                    width: Some(130),
                    options: vec![],
                    relation_target: None,
                    relation_reverse_column: None,
                    rollup_relation: None,
                    rollup_property: None,
                    rollup_aggregation: None,
                    formula: None,
                },
                ColumnDef {
                    id: "done".into(),
                    name: "完成".into(),
                    col_type: "checkbox".into(),
                    width: Some(80),
                    options: vec![],
                    relation_target: None,
                    relation_reverse_column: None,
                    rollup_relation: None,
                    rollup_property: None,
                    rollup_aggregation: None,
                    formula: None,
                },
            ],
            views: vec![
                ViewConfig {
                    id: "table".into(),
                    name: "表格视图".into(),
                    view_type: "table".into(),
                    filters: vec![],
                    sorts: vec![],
                    group_by: None,
                    date_property: None,
                    cover_property: None,
                    hidden_columns: vec![],
                },
                ViewConfig {
                    id: "board".into(),
                    name: "看板视图".into(),
                    view_type: "board".into(),
                    filters: vec![],
                    sorts: vec![],
                    group_by: Some("status".into()),
                    date_property: None,
                    cover_property: None,
                    hidden_columns: vec![],
                },
                ViewConfig {
                    id: "gallery".into(),
                    name: "画廊视图".into(),
                    view_type: "gallery".into(),
                    filters: vec![],
                    sorts: vec![],
                    group_by: None,
                    date_property: None,
                    cover_property: None,
                    hidden_columns: vec![],
                },
                ViewConfig {
                    id: "calendar".into(),
                    name: "日历视图".into(),
                    view_type: "calendar".into(),
                    filters: vec![],
                    sorts: vec![],
                    group_by: None,
                    date_property: Some("due_date".into()),
                    cover_property: None,
                    hidden_columns: vec![],
                },
                ViewConfig {
                    id: "list".into(),
                    name: "列表视图".into(),
                    view_type: "list".into(),
                    filters: vec![],
                    sorts: vec![],
                    group_by: None,
                    date_property: None,
                    cover_property: None,
                    hidden_columns: vec![],
                },
            ],
        };
        if vault.resolve_rel(&rel_path)?.exists() {
            return Err(vellum_core::CoreError::AlreadyExists(rel_path).into());
        }
        Self::save_config(vault, &rel_path, &cfg)?;
        Ok(rel_path)
    }

    /// Execute full query for a database or `.base.json` view:
    /// gathers matching `.md` notes, resolves Relations & Rollups, evaluates Formulas, applies Filters, Sorts, and Grouping.
    pub fn query(
        vault: &Vault,
        index: &VaultIndex,
        db_rel_path: &str,
        view_id: Option<&str>,
    ) -> DbResult<DatabaseQueryResponse> {
        let clean = normalize_rel_path(db_rel_path);
        let config = Self::load_config(vault, &clean)?;

        let all_notes = index.list_all_notes()?;
        let note_by_path: HashMap<_, _> = all_notes.iter().map(|n| (n.path.as_str(), n)).collect();
        let source = Scope::from_config(&clean, &config);
        let formulas = FormulaPlan::new(&config.columns);
        let mut scopes = HashMap::new();
        for col in config.columns.iter().filter(|c| c.col_type == "relation") {
            let target = col.relation_target.as_deref().unwrap_or("");
            scopes.entry(target).or_insert_with(|| Scope::load(vault, target).ok());
        }
        let mut relation_titles = BTreeMap::new();
        let mut rows: Vec<DatabaseRow> = Vec::new();
        for note in &all_notes {
            if !source.includes(&note.path, &note.tags) { continue; }
            let mut cells = note.properties.clone();
            cells.insert("title".into(), JsonValue::String(note.title.clone()));
            cells.insert(
                "updated_at".into(),
                JsonValue::String(note.updated_at.clone()),
            );
            if !cells.contains_key("tags") && !note.tags.is_empty() {
                cells.insert(
                    "tags".into(),
                    JsonValue::Array(note.tags.iter().cloned().map(JsonValue::String).collect()),
                );
            }

            let mut links = HashMap::new();
            for col in config.columns.iter().filter(|c| c.col_type == "relation") {
                let Some(scope) = &scopes[col.relation_target.as_deref().unwrap_or("")] else { continue };
                let value = cells.get(&col.id).unwrap_or(&JsonValue::Null);
                let paths = value.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(value));
                let mut seen = std::collections::HashSet::new();
                let mut targets = Vec::new();
                for path in paths.iter().filter_map(JsonValue::as_str).map(normalize_rel_path) {
                    let Some(&target) = note_by_path.get(path.as_str()) else { continue };
                    if path == note.path || !seen.insert(target.path.as_str()) || !scope.includes(&path, &target.tags) { continue; }
                    relation_titles.entry(path).or_insert_with(|| target.title.clone());
                    targets.push(target);
                }
                links.insert(col.id.as_str(), (scope, targets));
            }
            for col in config.columns.iter().filter(|c| c.col_type == "rollup") {
                let value = match links.get(col.rollup_relation.as_deref().unwrap_or("")) {
                    Some((scope, targets)) => compute_rollup(col, scope, targets),
                    None => JsonValue::from("#ERR: 请检查关联字段和目标库"),
                };
                cells.insert(col.id.clone(), value);
            }
            formulas.apply(&mut cells);

            let cover = note
                .properties
                .get("cover")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            rows.push(DatabaseRow {
                path: note.path.clone(),
                id: note.id.clone(),
                title: note.title.clone(),
                icon: note.icon.clone(),
                cover,
                cells,
                updated_at: note.updated_at.clone(),
                body_preview: note.body_preview.clone(),
            });
        }

        let active_view = view_id
            .and_then(|vid| config.views.iter().find(|v| v.id == vid))
            .or_else(|| config.views.first())
            .cloned()
            .unwrap_or(ViewConfig {
                id: "table".into(),
                name: "Table".into(),
                view_type: "table".into(),
                filters: vec![],
                sorts: vec![],
                group_by: None,
                date_property: None,
                cover_property: None,
                hidden_columns: vec![],
            });

        // Apply view filters
        rows.retain(|row| apply_filters(row, &active_view.filters));

        // Apply view sorts
        apply_sorts(&mut rows, &active_view.sorts);

        // Apply grouping (for Board view or grouped Table)
        let groups = build_groups(&rows, &config, &active_view);
        let total_count = rows.len();

        Ok(DatabaseQueryResponse {
            relation_titles,
            path: clean,
            config,
            active_view_id: active_view.id,
            rows,
            groups,
            total_count,
        })
    }

    /// Create a new row page inside a Folder Database (or vault root for Query Base).
    pub fn create_row(
        vault: &Vault,
        index: &VaultIndex,
        db_rel_path: &str,
        title: &str,
        initial_cells: BTreeMap<String, JsonValue>,
    ) -> DbResult<DatabaseRow> {
        let clean = normalize_rel_path(db_rel_path);
        let config = Self::load_config(vault, &clean)?;
        let folder = config.source.folder.clone().or_else(|| {
            if config.mode == "folder" {
                clean.rsplit_once('/').map(|(d, _)| d.to_string())
            } else {
                None
            }
        });

        if config.columns.iter().any(|c| initial_cells.contains_key(&c.id)
            && matches!(c.col_type.as_str(), "formula" | "rollup" | "relation")) {
            return Err(vellum_core::CoreError::InvalidOperation("请在创建记录后编辑关联，公式与汇总由系统计算".into()).into());
        }
        let doc = vault.create_note(folder.as_deref(), title, None, Some(initial_cells))?;
        index.upsert_note(vault, &doc.path)?;

        let mut cells = doc.properties.clone();
        cells.insert("title".into(), JsonValue::String(doc.title.clone()));
        Ok(DatabaseRow {
            path: doc.path,
            id: doc.id,
            title: doc.title,
            icon: doc.appearance.icon,
            cover: doc.appearance.cover,
            cells,
            updated_at: doc.updated_at,
            body_preview: String::new(),
        })
    }

    /// Update a single property cell on a row `.md` file and keep two-way Relations synchronized.
    pub fn update_cell(
        vault: &Vault,
        index: &VaultIndex,
        db_rel_path: &str,
        row_path: &str,
        column_id: &str,
        value: JsonValue,
    ) -> DbResult<()> {
        Self::update_checked(vault,index,db_rel_path,row_path,column_id,value,None)
    }

    pub fn update_checked(vault:&Vault,index:&VaultIndex,db_rel_path:&str,row_path:&str,column_id:&str,value:JsonValue,expected:Option<&JsonValue>)->DbResult<()> {
        Self::update_guarded(vault, index, db_rel_path, row_path, column_id, value, expected, None)
    }

    pub fn update_guarded(
        vault: &Vault, index: &VaultIndex, db_rel_path: &str, row_path: &str,
        column_id: &str, value: JsonValue, expected: Option<&JsonValue>, schema: Option<&JsonValue>,
    ) -> DbResult<()> {
        Self::update_with_backup(vault,index,db_rel_path,row_path,column_id,value,expected,schema,|_,_| Ok(()))
    }

    pub fn update_with_backup(
        vault: &Vault, index:&VaultIndex, db_rel_path:&str, row_path:&str, column_id:&str,
        mut value:JsonValue, expected:Option<&JsonValue>, schema:Option<&JsonValue>,
        backup:impl Fn(&str,&str)->vellum_core::CoreResult<()>
    )->DbResult<()> {
        use vellum_core::{persistence::{checked_parts,commit},serialize_frontmatter,CoreError};
        let _guard=vault.writer()?;
        let invalid=|msg:&str| CoreError::InvalidOperation(msg.into());
        let config=Self::load_config(vault,db_rel_path)?;
        let col=config.columns.iter().find(|c|c.id==column_id).ok_or_else(||invalid("未知字段"))?;
        if let Some(expected_column) = schema {
            if serde_json::to_value(col)? != *expected_column {
                return Err(invalid("字段设置已被修改，请重新打开后核对").into());
            }
        }
        if matches!(col.col_type.as_str(),"rollup"|"formula"|"updated_time"|"created_time") || matches!(column_id,"id"|"updated_at"|"created_at"){return Err(invalid("只读字段").into())}
        let row=vault.read_note(row_path)?;
        checked_parts(&row.raw)?;
        let mut props=row.properties.clone();
        let previous=props.get(column_id).cloned().unwrap_or_else(||if column_id=="title"{JsonValue::from(row.title.clone())}else{JsonValue::Null});
        if expected.is_some_and(|v| v!=&previous && previous!=value){return Err(invalid("该属性已被其他窗口修改，请刷新后核对").into())}
        let mut changes=vec![];
        let mut affected=vec![row.path.clone()];
        if col.col_type=="relation"{
            let paths=|v:&JsonValue|->DbResult<std::collections::BTreeSet<String>>{
                let mut set=std::collections::BTreeSet::new();
                if v.is_null() || v=="" {return Ok(set)}
                for item in v.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(v)){
                    let path=item.as_str().ok_or_else(||invalid("关联值必须是路径"))?;
                    if !path.ends_with(".md"){return Err(invalid("请选择 Markdown 文件").into())}
                    set.insert(normalize_rel_path(path));
                }
                Ok(set)
            };
            let old=paths(&previous)?;
            let next=paths(&value)?;
            let target_path = col.relation_target.as_deref().unwrap_or("");
            let scope = Scope::load(vault, target_path)?;
            if !Scope::from_config(db_rel_path, &config).includes(&row.path, &row.tags) {
                return Err(invalid("当前记录不在数据库中").into());
            }
            for path in old.symmetric_difference(&next) {
                if path.eq_ignore_ascii_case(&row.path) {
                    if next.contains(path) { return Err(invalid("不能关联自身").into()); }
                    continue;
                }
                let target=match vault.read_note(path){
                    Err(_) if !next.contains(path) && !vault.resolve_rel(path)?.exists()=>continue,
                    other=>other?,
                };
                if next.contains(path) && !scope.includes(&target.path, &target.tags) {
                    return Err(invalid("记录不属于目标数据库").into());
                }
                if let Some(rev)=col.relation_reverse_column.as_deref().filter(|s|!s.is_empty()){
                    if reserved(rev) { return Err(invalid("反向关联字段无效").into()); }
                    if crate::relations::is_manifest(target_path) && !scope.columns.iter().any(|c| {
                        c.id == rev && c.col_type == "relation"
                            && c.relation_reverse_column.as_deref() == Some(column_id)
                            && c.relation_target.as_deref() == Some(db_rel_path)
                    }) {
                        return Err(invalid("目标库的反向关联已变化，请先核对字段").into());
                    }
                    let (mut target_props,body)=checked_parts(&target.raw)?;
                    let mut refs=paths(target_props.get(rev).unwrap_or(&JsonValue::Null))?;
                    if next.contains(path){refs.insert(row.path.clone());}else{refs.remove(&row.path);}
                    target_props.insert(rev.into(),serde_json::json!(refs));
                    changes.push((vault.resolve_rel(path)?,target.raw,serialize_frontmatter(&target_props,&body)?));
                    affected.push(path.clone());
                }
            }
            value=serde_json::json!(next);
        }
        if !value.is_null(){
            let valid=match col.col_type.as_str(){
                "multi_select"=>value.as_array().is_some_and(|a|a.iter().all(JsonValue::is_string)),
                "checkbox"=>value.is_boolean(),"number"=>value.is_number(),
                "select"|"status"|"title"|"date"=>value.is_string(),_=>true
            };
            if !valid{return Err(invalid("属性值类型不匹配").into())}
            props.insert(column_id.into(),value);
        }else{props.remove(column_id);}
        changes.push((vault.resolve_rel(row_path)?,row.raw,serialize_frontmatter(&props,&row.body)?));
        for (file,raw,_) in &changes {backup(&vault.to_rel(file)?,raw)?;}
        commit(&changes)?;
        for path in affected {index.upsert_note(vault,&path).or_else(|_|index.upsert_note(vault,&path))?;}
        Ok(())
    }


}

fn compute_rollup(
    col: &ColumnDef,
    scope: &Scope,
    targets: &[&vellum_index::IndexedNoteSummary],
) -> JsonValue {
    let target_prop = col.rollup_property.as_deref().unwrap_or("title");
    let agg = col.rollup_aggregation.as_deref().unwrap_or("count");
    if agg == "count" {
        return JsonValue::from(targets.len());
    }
    if !scope.columns.is_empty() && target_prop != "title" && !scope.columns.iter().any(|c| {
        c.id == target_prop && !matches!(c.col_type.as_str(), "rollup" | "formula")
    }) {
        return JsonValue::from("#ERR: 目标属性不存在或为计算列");
    }
    let values: Vec<_> = targets.iter().filter_map(|note| match target_prop {
        "title" => Some(JsonValue::from(note.title.clone())),
        "updated_at" => Some(JsonValue::from(note.updated_at.clone())),
        _ => note.properties.get(target_prop).cloned().filter(|v| !v.is_null()),
    }).collect();
    match agg {
        "sum" => {
            let s: f64 = values.iter().filter_map(json_as_f64).sum();
            JsonValue::from(s)
        }
        "avg" => {
            let nums: Vec<f64> = values.iter().filter_map(json_as_f64).collect();
            if nums.is_empty() {
                JsonValue::Null
            } else {
                JsonValue::from(nums.iter().sum::<f64>() / nums.len() as f64)
            }
        }
        "min" => values
            .iter()
            .filter_map(json_as_f64)
            .fold(None, |acc: Option<f64>, x| Some(acc.map_or(x, |a| a.min(x))))
            .map(JsonValue::from)
            .unwrap_or(JsonValue::Null),
        "max" => values
            .iter()
            .filter_map(json_as_f64)
            .fold(None, |acc: Option<f64>, x| Some(acc.map_or(x, |a| a.max(x))))
            .map(JsonValue::from)
            .unwrap_or(JsonValue::Null),
        "percent_checked" => {
            if targets.is_empty() {
                JsonValue::from(0)
            } else {
                let checked = values.iter().filter(|v| v.as_bool() == Some(true)).count();
                JsonValue::from((checked as f64 / targets.len() as f64 * 100.0).round())
            }
        }
        _ => JsonValue::Array(values),
    }
}

fn apply_filters(row: &DatabaseRow, filters: &[FilterRule]) -> bool {
    for f in filters {
        let cell = row.cells.get(&f.column).unwrap_or(&JsonValue::Null);
        let pass = match f.op.as_str() {
            "eq" => json_to_str(cell).eq_ignore_ascii_case(&json_to_str(&f.value)),
            "neq" => !json_to_str(cell).eq_ignore_ascii_case(&json_to_str(&f.value)),
            "contains" => json_to_str(cell)
                .to_lowercase()
                .contains(&json_to_str(&f.value).to_lowercase()),
            "not_contains" => !json_to_str(cell)
                .to_lowercase()
                .contains(&json_to_str(&f.value).to_lowercase()),
            "gt" => json_as_f64(cell).unwrap_or(0.0) > json_as_f64(&f.value).unwrap_or(0.0),
            "gte" => json_as_f64(cell).unwrap_or(0.0) >= json_as_f64(&f.value).unwrap_or(0.0),
            "lt" => json_as_f64(cell).unwrap_or(0.0) < json_as_f64(&f.value).unwrap_or(0.0),
            "lte" => json_as_f64(cell).unwrap_or(0.0) <= json_as_f64(&f.value).unwrap_or(0.0),
            "is_empty" => is_json_empty(cell),
            "is_not_empty" => !is_json_empty(cell),
            _ => true,
        };
        if !pass {
            return false;
        }
    }
    true
}

fn apply_sorts(rows: &mut [DatabaseRow], sorts: &[SortRule]) {
    if sorts.is_empty() {
        return;
    }
    rows.sort_by(|a, b| {
        for s in sorts {
            let va = a.cells.get(&s.column).unwrap_or(&JsonValue::Null);
            let vb = b.cells.get(&s.column).unwrap_or(&JsonValue::Null);
            let ord = match (json_as_f64(va), json_as_f64(vb)) {
                (Some(na), Some(nb)) => na.partial_cmp(&nb).unwrap_or(std::cmp::Ordering::Equal),
                _ => json_to_str(va).to_lowercase().cmp(&json_to_str(vb).to_lowercase()),
            };
            if ord != std::cmp::Ordering::Equal {
                return if s.direction.eq_ignore_ascii_case("desc") {
                    ord.reverse()
                } else {
                    ord
                };
            }
        }
        std::cmp::Ordering::Equal
    });
}

fn build_groups(
    rows: &[DatabaseRow],
    config: &DatabaseConfig,
    view: &ViewConfig,
) -> Vec<DatabaseGroup> {
    let group_col_id = match &view.group_by {
        Some(c) => c.clone(),
        None if view.view_type == "board" => config
            .columns
            .iter()
            .find(|c| c.col_type == "status" || c.col_type == "select")
            .map(|c| c.id.clone())
            .unwrap_or_else(|| "status".to_string()),
        None => return Vec::new(),
    };

    let col_def = config.columns.iter().find(|c| c.id == group_col_id);
    let mut group_order: Vec<(String, Option<String>)> = col_def
        .map(|c| {
            c.options
                .iter()
                .map(|o| (o.label.clone(), Some(o.color.clone())))
                .collect()
        })
        .unwrap_or_default();

    if !group_order.iter().any(|(k,_)|k.is_empty()){group_order.push((String::new(),None));}
    let mut buckets: HashMap<String, Vec<DatabaseRow>> = HashMap::new();
    for row in rows {
        let key = row
            .cells
            .get(&group_col_id)
            .map(json_to_str)
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        if !group_order.iter().any(|(k, _)| k == &key) {
            group_order.push((key.clone(), None));
        }
        buckets.entry(key).or_default().push(row.clone());
    }

    group_order
        .into_iter()
        .map(|(key, color)| DatabaseGroup {
            rows: buckets.remove(&key).unwrap_or_default(),
            key,
            color,
        })
        .collect()
}

fn json_as_f64(v: &JsonValue) -> Option<f64> {
    match v {
        JsonValue::Number(n) => n.as_f64(),
        JsonValue::String(s) => s.trim().parse::<f64>().ok(),
        JsonValue::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

fn json_to_str(v: &JsonValue) -> String {
    match v {
        JsonValue::Null => String::new(),
        JsonValue::String(s) => s.clone(),
        JsonValue::Bool(b) => b.to_string(),
        JsonValue::Number(n) => n.to_string(),
        JsonValue::Array(arr) => arr.iter().map(json_to_str).collect::<Vec<_>>().join(", "),
        JsonValue::Object(_) => v.to_string(),
    }
}

fn is_json_empty(v: &JsonValue) -> bool {
    match v {
        JsonValue::Null => true,
        JsonValue::String(s) => s.trim().is_empty(),
        JsonValue::Array(a) => a.is_empty(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn column(value: JsonValue) -> ColumnDef {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn formulas_resolve_dependencies_and_report_errors() {
        use serde_json::json;
        let mut cols = Vec::new();
        for (key, expr) in [
            ("cost", "prop('工时') * 2"),
            ("hours", "if(false, 1 / 0, 8)"),
            ("a", "b"), ("b", "a"), ("bad", "1 +"), ("missing", "unknown + 1"),
            ("zero", "1 / 0"), ("extra", "1 2"), ("quote", "'oops"),
            ("bracket", "round(1"), ("invalid", "1 @ 2"), ("decimal", "1.2.3"),
        ] {
            cols.push(column(json!({"id":key,"name":if key=="hours"{"工时"}else{key},
                "col_type":"formula","formula":expr})));
        }
        let mut cells = BTreeMap::from([("hours".to_string(), json!(99))]);
        FormulaPlan::new(&cols).apply(&mut cells);
        assert_eq!(cells["cost"], json!(16));
        for col in &cols[2..] {
            assert!(cells[&col.id].as_str().unwrap().starts_with("#ERR:"), "{}", col.id);
        }
    }

    #[test]
    fn scoped_relations_and_rollups_are_checked_in_both_directions() {
        use serde_json::json;
        let tmp = TempDir::new().unwrap();
        let v = Vault::open(tmp.path()).unwrap();
        let idx = VaultIndex::open(&v).unwrap();
        let make = |name| DatabaseEngine::create_database(&v, name, name, None).unwrap();
        let p = make("项目");
        let t = make("任务");
        let mut tasks = DatabaseEngine::load_config(&v, &t).unwrap();
        tasks.columns.push(column(json!({"id":"work","name":"工作量","col_type":"number"})));
        DatabaseEngine::save_config(&v, &t, &tasks).unwrap();
        let original = DatabaseEngine::load_config(&v, &p).unwrap();
        let mut cfg = original.clone();
        cfg.columns.push(column(json!({"id":"tasks","name":"任务","col_type":"relation",
            "relation_target":t,"relation_reverse_column":"status"})));
        let save = |cfg: &DatabaseConfig| DatabaseEngine::save_config_checked(&v, &p, cfg, Some(&original));
        assert!(save(&cfg).is_err());
        cfg.columns.last_mut().unwrap().relation_reverse_column = Some("项目".into());
        for agg in ["count", "sum", "avg", "min", "max", "percent_checked", "show_original"] {
            cfg.columns.push(column(json!({"id":agg,"name":agg,"col_type":"rollup",
                "rollup_relation":"tasks","rollup_aggregation":agg,
                "rollup_property":if agg=="percent_checked"{"done"}else{"work"}})));
        }
        save(&cfg).unwrap();
        let row = |db: &str, name, props| DatabaseEngine::create_row(&v,&idx,db,name,props).unwrap().path;
        let project = row(&p, "迭代", BTreeMap::new());
        let a = row(&t, "A", BTreeMap::from([("work".into(),json!(4)),("done".into(),json!(true))]));
        let b = row(&t, "B", BTreeMap::from([("work".into(),json!(8))]));
        let outside = row(&p, "其他", BTreeMap::new());
        let set = |val| DatabaseEngine::update_cell(&v,&idx,&p,&project,"tasks",val);
        assert!(set(json!([a,outside])).is_err());
        assert!(!v.read_note(&a).unwrap().properties.contains_key("项目"));
        set(json!([a,b,a])).unwrap();
        assert!(DatabaseEngine::update_checked(&v,&idx,&p,&project,"tasks",json!([]),Some(&json!([a]))).is_err());
        let read = || DatabaseEngine::query(&v,&idx,&p,None).unwrap().rows.into_iter()
            .find(|r| r.path == project).unwrap().cells;
        let cells = read();
        assert_eq!(cells["count"],json!(2));
        assert_eq!(cells["sum"],json!(12.0));
        assert_eq!(cells["avg"],json!(6.0));
        assert_eq!(cells["min"],json!(4.0));
        assert_eq!(cells["max"],json!(8.0));
        assert_eq!(cells["percent_checked"],json!(50.0));
        assert_eq!(cells["show_original"],json!([4,8]));
        assert!(!v.read_note(&project).unwrap().properties.contains_key("sum"));
        DatabaseEngine::update_cell(&v,&idx,&t,&b,"项目",json!([])).unwrap();
        assert_eq!(read()["count"],json!(1));
        set(json!([])).unwrap();
        assert!(read()["avg"].is_null());
    }

    #[test]
    fn test_database_create_query_formula_and_board_groups() {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::open(tmp.path()).unwrap();
        let index = VaultIndex::open(&vault).unwrap();

        let db_path = DatabaseEngine::create_database(&vault, "Tasks", "任务库", None).unwrap();
        let original=DatabaseEngine::load_config(&vault,&db_path).unwrap();
        let mut next=original.clone();
        next.name="Changed".into();
        DatabaseEngine::save_config_checked(&vault,&db_path,&next,Some(&original)).unwrap();
        assert!(DatabaseEngine::save_config_checked(&vault,&db_path,&original,Some(&original)).is_err());
        let mut cells = BTreeMap::new();
        cells.insert("status".into(), JsonValue::from("进行中"));
        cells.insert("done".into(), JsonValue::Bool(false));
        DatabaseEngine::create_row(&vault, &index, &db_path, "写 Rust 引擎", cells).unwrap();

        let res = DatabaseEngine::query(&vault, &index, &db_path, Some("board")).unwrap();
        assert_eq!(res.total_count, 1);
        assert!(res.groups.iter().any(|g| g.key == "进行中" && g.rows.len() == 1));
    }

    #[test]
    fn replace_and_clear_reverse_relation() {
        let tmp=TempDir::new().unwrap();
        let v=Vault::open(tmp.path()).unwrap();
        let idx=VaultIndex::open(&v).unwrap();
        let path=DatabaseEngine::create_database(&v,"T","T",None).unwrap();
        let mut cfg=DatabaseEngine::load_config(&v,&path).unwrap();
        let mut col=cfg.columns[0].clone();
        col.id="links".into();col.col_type="relation".into();col.relation_reverse_column=Some("back".into());
        cfg.columns.push(col);
        DatabaseEngine::save_config(&v,&path,&cfg).unwrap();
        let row=v.create_note(Some("T"),"item",None,None).unwrap();
        for name in ["A","B"] {v.create_note(None,name,None,None).unwrap();}
        let set=|value| DatabaseEngine::update_cell(&v,&idx,&path,&row.path,"links",value);
        set(serde_json::json!(["A.md"])).unwrap();
        set(serde_json::json!(["B.md"])).unwrap();
        assert_eq!(v.read_note("A.md").unwrap().properties["back"],serde_json::json!([]));
        assert!(set(serde_json::json!(["no.md"])).is_err());
        assert_eq!(v.read_note("B.md").unwrap().properties["back"],serde_json::json!([row.path]));
        set(serde_json::json!([])).unwrap();
        assert_eq!(v.read_note("B.md").unwrap().properties["back"],serde_json::json!([]));
        assert!(DatabaseEngine::update_cell(&v,&idx,&path,&row.path,"unknown",JsonValue::Null).is_err());
    }
}
