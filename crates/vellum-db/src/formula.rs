use chrono::{NaiveDate, Utc};
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;

/// Pure-Rust Notion-style formula expression evaluator.
/// Supports: literals, `prop("name")`, arithmetic (`+ - * / %`), comparisons (`== != < <= > >=`),
/// logical (`&& || ! and or not`), and built-in functions (`if`, `concat`, `round`, `floor`, `ceil`,
/// `abs`, `min`, `max`, `length`, `contains`, `lower`, `upper`, `empty`, `format`, `toNumber`, `now`, `dateBetween`).
pub fn evaluate_formula(expr: &str, row_props: &BTreeMap<String, JsonValue>) -> JsonValue {
    let lookup = |key: &str| Ok(row_props.get(key).cloned().unwrap_or(JsonValue::Null));
    calculate(&tokenize(expr), &lookup)
        .unwrap_or_else(|msg| JsonValue::String(format!("#ERR: {msg}")))
}

type Lookup<'a> = dyn Fn(&str) -> Result<JsonValue, String> + 'a;

fn calculate(tokens: &Result<Vec<Tok>, String>, lookup: &Lookup) -> Result<JsonValue, String> {
    let tokens = tokens.as_ref().map_err(Clone::clone)?;
    let mut parser = Parser { tokens, pos: 0, lookup, inactive: false };
    let value = parser.parse_or()?;
    if parser.pos != tokens.len() {
        return Err("表达式末尾有多余内容".into());
    }
    if matches!(value, Val::Num(n) if !n.is_finite()) {
        return Err("数字超出范围".into());
    }
    if matches!(&value, Val::Str(s) if s.len() > 65536) {
        return Err("公式结果超过 64 KiB".into());
    }
    Ok(value.into_json())
}

use crate::schema::ColumnDef;

pub(crate) struct FormulaPlan<'a> {
    columns: &'a [ColumnDef],
    formulas: Vec<(&'a str, Result<Vec<Tok>, String>)>,
}

impl<'a> FormulaPlan<'a> {
    pub fn new(columns: &'a [ColumnDef]) -> Self {
        let formulas = columns.iter().filter(|c| c.col_type == "formula")
            .map(|c| (c.id.as_str(), tokenize(c.formula.as_deref().unwrap_or(""))))
            .collect();
        Self { columns, formulas }
    }

    pub fn apply(&self, cells: &mut BTreeMap<String, JsonValue>) {
        // Never use stale materialized formulas from an imported note.
        let mut pending: Vec<_> = self.formulas.iter().collect();
        for (key, _) in &self.formulas {
            cells.remove(*key);
        }
        while !pending.is_empty() {
            let before = pending.len();
            pending.retain(|(key, tokens)| {
                let result = calculate(tokens, &|name| {
                    let col = self.columns.iter().find(|c| c.id == name)
                        .or_else(|| self.columns.iter().find(|c| c.name == name));
                    let id = col.map_or(name, |c| c.id.as_str());
                    match cells.get(id) {
                        Some(JsonValue::String(s)) if s.starts_with("#ERR: ") => Err(s[6..].to_owned()),
                        Some(v) => Ok(v.clone()),
                        None if col.is_some_and(|c| c.col_type == "formula") => Err(String::new()),
                        None if col.is_some() => Ok(JsonValue::Null),
                        None => Err(format!("找不到属性「{name}」")),
                    }
                });
                let value = match result {
                    Err(msg) if msg.is_empty() => return true, // dependency still pending
                    Err(msg) => JsonValue::String(format!("#ERR: {msg}")),
                    Ok(value) => value,
                };
                cells.insert(key.to_string(), value);
                false
            });
            if pending.len() == before {
                for (key, _) in pending {
                    cells.insert(key.to_string(), JsonValue::from("#ERR: 公式循环引用"));
                }
                break;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Val {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    List(Vec<Val>),
}

impl Val {
    fn from_json(v: &JsonValue) -> Self {
        match v {
            JsonValue::Null => Val::Null,
            JsonValue::Bool(b) => Val::Bool(*b),
            JsonValue::Number(n) => Val::Num(n.as_f64().unwrap_or(0.0)),
            JsonValue::String(s) => Val::Str(s.clone()),
            JsonValue::Array(arr) => Val::List(arr.iter().map(Val::from_json).collect()),
            JsonValue::Object(_) => Val::Str(v.to_string()),
        }
    }

    fn into_json(self) -> JsonValue {
        match self {
            Val::Null => JsonValue::Null,
            Val::Bool(b) => JsonValue::Bool(b),
            Val::Num(n) => {
                if n.is_finite() {
                    if (n.fract()).abs() < 1e-10 {
                        JsonValue::from(n.round() as i64)
                    } else {
                        serde_json::Number::from_f64(n)
                            .map(JsonValue::Number)
                            .unwrap_or(JsonValue::Null)
                    }
                } else {
                    JsonValue::Null
                }
            }
            Val::Str(s) => JsonValue::String(s),
            Val::List(l) => JsonValue::Array(l.into_iter().map(Val::into_json).collect()),
        }
    }

    fn as_bool(&self) -> bool {
        match self {
            Val::Null => false,
            Val::Bool(b) => *b,
            Val::Num(n) => *n != 0.0 && !n.is_nan(),
            Val::Str(s) => !s.is_empty() && s != "false" && s != "0",
            Val::List(l) => !l.is_empty(),
        }
    }

    fn as_num(&self) -> f64 {
        match self {
            Val::Num(n) => *n,
            Val::Bool(b) => if *b { 1.0 } else { 0.0 },
            Val::Str(s) => s.trim().parse::<f64>().unwrap_or(0.0),
            Val::List(l) => l.len() as f64,
            Val::Null => 0.0,
        }
    }

    fn as_str(&self) -> String {
        match self {
            Val::Null => String::new(),
            Val::Bool(b) => b.to_string(),
            Val::Num(n) => {
                if (n.fract()).abs() < 1e-10 {
                    format!("{}", n.round() as i64)
                } else {
                    format!("{n}")
                }
            }
            Val::Str(s) => s.clone(),
            Val::List(l) => l
                .iter()
                .map(Val::as_str)
                .collect::<Vec<_>>()
                .join(", "),
        }
    }

    fn is_empty(&self) -> bool {
        match self {
            Val::Null => true,
            Val::Str(s) => s.trim().is_empty(),
            Val::List(l) => l.is_empty(),
            _ => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Str(String),
    Ident(String),
    LParen,
    RParen,
    Comma,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    EqEq,
    NotEq,
    Lt,
    Lte,
    Gt,
    Gte,
    And,
    Or,
    Bang,
}

fn tokenize(src: &str) -> Result<Vec<Tok>, String> {
    if src.len() > 8192 { return Err("公式过长".into()); }
    let mut depth = 0usize;
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '(' => {
                depth += 1;
                if depth > 16 { return Err("公式嵌套超过 16 层".into()); }
                out.push(Tok::LParen);
                i += 1;
            }
            ')' => {
                depth = depth.checked_sub(1).ok_or("多余的右括号")?;
                out.push(Tok::RParen);
                i += 1;
            }
            ',' => {
                out.push(Tok::Comma);
                i += 1;
            }
            '+' => {
                out.push(Tok::Plus);
                i += 1;
            }
            '-' => {
                out.push(Tok::Minus);
                i += 1;
            }
            '*' => {
                out.push(Tok::Star);
                i += 1;
            }
            '/' => {
                out.push(Tok::Slash);
                i += 1;
            }
            '%' => {
                out.push(Tok::Percent);
                i += 1;
            }
            '=' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                out.push(Tok::EqEq);
                i += 2;
            }
            '=' => {
                out.push(Tok::EqEq);
                i += 1;
            }
            '!' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                out.push(Tok::NotEq);
                i += 2;
            }
            '!' => {
                out.push(Tok::Bang);
                i += 1;
            }
            '<' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                out.push(Tok::Lte);
                i += 2;
            }
            '<' => {
                out.push(Tok::Lt);
                i += 1;
            }
            '>' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                out.push(Tok::Gte);
                i += 2;
            }
            '>' => {
                out.push(Tok::Gt);
                i += 1;
            }
            '&' if i + 1 < chars.len() && chars[i + 1] == '&' => {
                out.push(Tok::And);
                i += 2;
            }
            '|' if i + 1 < chars.len() && chars[i + 1] == '|' => {
                out.push(Tok::Or);
                i += 2;
            }
            '"' | '\'' => {
                let quote = ch;
                i += 1;
                let mut s = String::new();
                while i < chars.len() && chars[i] != quote {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        i += 1;
                        match chars[i] {
                            'n' => s.push('\n'),
                            't' => s.push('\t'),
                            c => s.push(c),
                        }
                    } else {
                        s.push(chars[i]);
                    }
                    i += 1;
                }
                if i == chars.len() { return Err("字符串缺少结束引号".into()); }
                i += 1;
                out.push(Tok::Str(s));
            }
            c if c.is_ascii_digit() => {
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    i += 1;
                }
                let num_str: String = chars[start..i].iter().collect();
                out.push(Tok::Num(num_str.parse::<f64>().map_err(|_| "无效数字")?));
            }
            c if c.is_alphabetic() || c == '_' => {
                let start = i;
                while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                let ident: String = chars[start..i].iter().collect();
                match ident.as_str() {
                    "and" | "AND" => out.push(Tok::And),
                    "or" | "OR" => out.push(Tok::Or),
                    "not" | "NOT" => out.push(Tok::Bang),
                    _ => out.push(Tok::Ident(ident)),
                }
            }
            _ => return Err(format!("无法识别字符「{ch}」")),
        }
    }
    if depth != 0 { return Err("缺少右括号".into()); }
    Ok(out)
}

struct Parser<'a> {
    tokens: &'a [Tok],
    pos: usize,
    lookup: &'a Lookup<'a>,
    inactive: bool,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<&Tok> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Tok> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    fn parse_or(&mut self) -> Result<Val, String> {
        let mut left = self.parse_and()?;
        while matches!(self.peek(), Some(Tok::Or)) {
            self.next();
            let right = self.parse_and()?;
            left = Val::Bool(left.as_bool() || right.as_bool());
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<Val, String> {
        let mut left = self.parse_cmp()?;
        while matches!(self.peek(), Some(Tok::And)) {
            self.next();
            let right = self.parse_cmp()?;
            left = Val::Bool(left.as_bool() && right.as_bool());
        }
        Ok(left)
    }

    fn parse_cmp(&mut self) -> Result<Val, String> {
        let mut left = self.parse_add()?;
        while let Some(tok) = self.peek().cloned() {
            let op = match tok {
                Tok::EqEq | Tok::NotEq | Tok::Lt | Tok::Lte | Tok::Gt | Tok::Gte => tok,
                _ => break,
            };
            self.next();
            let right = self.parse_add()?;
            left = Val::Bool(match op {
                Tok::EqEq => vals_equal(&left, &right),
                Tok::NotEq => !vals_equal(&left, &right),
                Tok::Lt => left.as_num() < right.as_num(),
                Tok::Lte => left.as_num() <= right.as_num(),
                Tok::Gt => left.as_num() > right.as_num(),
                Tok::Gte => left.as_num() >= right.as_num(),
                _ => false,
            });
        }
        Ok(left)
    }

    fn parse_add(&mut self) -> Result<Val, String> {
        let mut left = self.parse_mul()?;
        while let Some(tok) = self.peek().cloned() {
            match tok {
                Tok::Plus => {
                    self.next();
                    let right = self.parse_mul()?;
                    left = match (&left, &right) {
                        (Val::Str(_), _) | (_, Val::Str(_)) => {
                            Val::Str(format!("{}{}", left.as_str(), right.as_str()))
                        }
                        _ => Val::Num(left.as_num() + right.as_num()),
                    };
                }
                Tok::Minus => {
                    self.next();
                    let right = self.parse_mul()?;
                    left = Val::Num(left.as_num() - right.as_num());
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_mul(&mut self) -> Result<Val, String> {
        let mut left = self.parse_unary()?;
        while let Some(tok) = self.peek().cloned() {
            match tok {
                Tok::Star => {
                    self.next();
                    let right = self.parse_unary()?;
                    left = Val::Num(left.as_num() * right.as_num());
                }
                Tok::Slash => {
                    self.next();
                    let right = self.parse_unary()?;
                    let d = right.as_num();
                    left = if d == 0.0 {
                        if !self.inactive { return Err("除数不能为零".into()); }
                        Val::Null
                    } else {
                        Val::Num(left.as_num() / d)
                    };
                }
                Tok::Percent => {
                    self.next();
                    let right = self.parse_unary()?;
                    let d = right.as_num();
                    left = if d == 0.0 {
                        if !self.inactive { return Err("除数不能为零".into()); }
                        Val::Null
                    } else {
                        Val::Num(left.as_num() % d)
                    };
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<Val, String> {
        let start = self.pos;
        while matches!(self.peek(), Some(Tok::Minus | Tok::Bang)) { self.pos += 1; }
        let end = self.pos;
        let mut value = self.parse_primary()?;
        for token in self.tokens[start..end].iter().rev() {
            value = if *token == Tok::Bang { Val::Bool(!value.as_bool()) }
                    else { Val::Num(-value.as_num()) };
        }
        Ok(value)
    }

    fn property(&self, key: &str) -> Result<Val, String> {
        if self.inactive { return Ok(Val::Null); }
        (self.lookup)(key).map(|v| Val::from_json(&v))
    }

    fn parse_primary(&mut self) -> Result<Val, String> {
        match self.next() {
            Some(Tok::Num(n)) => Ok(Val::Num(n)),
            Some(Tok::Str(s)) => Ok(Val::Str(s)),
            Some(Tok::LParen) => {
                let v = self.parse_or()?;
                if self.next() != Some(Tok::RParen) { return Err("缺少右括号".into()); }
                Ok(v)
            }
            Some(Tok::Ident(name)) => {
                if matches!(self.peek(), Some(Tok::LParen)) {
                    self.next(); // consume '('
                    let mut args: Vec<Val> = Vec::new();
                    if !matches!(self.peek(), Some(Tok::RParen)) {
                        loop {
                            let inactive = self.inactive;
                            if name.eq_ignore_ascii_case("if") && !args.is_empty() {
                                self.inactive |= args[0].as_bool() != (args.len() == 1);
                            }
                            args.push(self.parse_or()?);
                            self.inactive = inactive;
                            if matches!(self.peek(), Some(Tok::Comma)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    if self.next() != Some(Tok::RParen) { return Err("函数缺少右括号或逗号".into()); }
                    self.call_fn(&name, args)
                } else {
                    match name.as_str() {
                        "true" => Ok(Val::Bool(true)),
                        "false" => Ok(Val::Bool(false)),
                        "null" | "nil" => Ok(Val::Null),
                        _ => self.property(&name),
                    }
                }
            }
            _ => Err("缺少表达式或操作数".into()),
        }
    }

    fn call_fn(&self, name: &str, args: Vec<Val>) -> Result<Val, String> {
        let func = name.to_lowercase();
        let valid = match func.as_str() {
            "if" => args.len() == 3,
            "now" => args.is_empty(),
            "round" => matches!(args.len(), 1 | 2),
            "datebetween" => matches!(args.len(), 2 | 3),
            "contains" => args.len() == 2,
            "min" | "max" | "join" => !args.is_empty(),
            "concat" => true,
            _ => args.len() == 1,
        };
        if !valid { return Err(format!("{name} 参数数量不正确")); }
        match func.as_str() {
            "prop" => self.property(&args[0].as_str()),
            "if" => {
                let cond = args.first().map(Val::as_bool).unwrap_or(false);
                if cond {
                    Ok(args.get(1).cloned().unwrap_or(Val::Null))
                } else {
                    Ok(args.get(2).cloned().unwrap_or(Val::Null))
                }
            }
            "concat" => Ok(Val::Str(
                args.iter().map(Val::as_str).collect::<Vec<_>>().join(""),
            )),
            "join" => {
                let sep = args.first().map(Val::as_str).unwrap_or_default();
                let parts: Vec<String> = args.iter().skip(1).map(Val::as_str).collect();
                Ok(Val::Str(parts.join(&sep)))
            }
            "round" => {
                let n = args.first().map(Val::as_num).unwrap_or(0.0);
                let digits = args.get(1).map(Val::as_num).unwrap_or(0.0) as i32;
                let factor = 10_f64.powi(digits.clamp(0, 8));
                Ok(Val::Num((n * factor).round() / factor))
            }
            "floor" => Ok(Val::Num(args.first().map(Val::as_num).unwrap_or(0.0).floor())),
            "ceil" => Ok(Val::Num(args.first().map(Val::as_num).unwrap_or(0.0).ceil())),
            "abs" => Ok(Val::Num(args.first().map(Val::as_num).unwrap_or(0.0).abs())),
            "min" => Ok(Val::Num(
                args.iter()
                    .map(Val::as_num)
                    .fold(f64::INFINITY, f64::min),
            )),
            "max" => Ok(Val::Num(
                args.iter()
                    .map(Val::as_num)
                    .fold(f64::NEG_INFINITY, f64::max),
            )),
            "length" | "len" => match args.first() {
                Some(Val::List(l)) => Ok(Val::Num(l.len() as f64)),
                Some(v) => Ok(Val::Num(v.as_str().chars().count() as f64)),
                None => Ok(Val::Num(0.0)),
            },
            "contains" => {
                let hay = args.first().map(Val::as_str).unwrap_or_default().to_lowercase();
                let needle = args.get(1).map(Val::as_str).unwrap_or_default().to_lowercase();
                Ok(Val::Bool(hay.contains(&needle)))
            }
            "lower" => Ok(Val::Str(args.first().map(Val::as_str).unwrap_or_default().to_lowercase())),
            "upper" => Ok(Val::Str(args.first().map(Val::as_str).unwrap_or_default().to_uppercase())),
            "empty" => Ok(Val::Bool(args.first().map(Val::is_empty).unwrap_or(true))),
            "format" => Ok(Val::Str(args.first().map(Val::as_str).unwrap_or_default())),
            "tonumber" => Ok(Val::Num(args.first().map(Val::as_num).unwrap_or(0.0))),
            "now" => Ok(Val::Str(Utc::now().format("%Y-%m-%d").to_string())),
            "datebetween" => {
                let d1 = args
                    .first()
                    .map(Val::as_str)
                    .and_then(|s| NaiveDate::parse_from_str(s.get(..10).unwrap_or(&s), "%Y-%m-%d").ok());
                let d2 = args
                    .get(1)
                    .map(Val::as_str)
                    .and_then(|s| NaiveDate::parse_from_str(s.get(..10).unwrap_or(&s), "%Y-%m-%d").ok());
                match (d1, d2) {
                    (Some(a), Some(b)) => Ok(Val::Num((a - b).num_days() as f64)),
                    _ => Ok(Val::Null),
                }
            }
            other => Err(format!("未知函数「{other}」")),
        }
    }
}

fn vals_equal(a: &Val, b: &Val) -> bool {
    match (a, b) {
        (Val::Num(x), Val::Num(y)) => (x - y).abs() < 1e-9,
        (Val::Bool(x), Val::Bool(y)) => x == y,
        (Val::Null, Val::Null) => true,
        _ => a.as_str() == b.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_formula_engine() {
        let mut props = BTreeMap::new();
        props.insert("hours".into(), JsonValue::from(16));
        props.insert("rate".into(), JsonValue::from(150));
        props.insert("done".into(), JsonValue::Bool(false));
        props.insert("priority".into(), JsonValue::from("P0"));

        assert_eq!(
            evaluate_formula(r#"prop("hours") * prop("rate")"#, &props),
            JsonValue::from(2400)
        );
        assert_eq!(
            evaluate_formula(
                r#"if(prop("done"), "Done", concat(prop("hours"), "h · ", prop("priority")))"#,
                &props
            ),
            JsonValue::from("16h · P0")
        );
        assert_eq!(
            evaluate_formula(r#"dateBetween("2026-12-30", "2026-12-20")"#, &props),
            JsonValue::from(10)
        );
    }
}
