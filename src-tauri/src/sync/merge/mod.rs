//! 3-way 페이지 병합 (SYNC-06, docs/product/sync.md §7.1–§7.2).
//! 순수 계산이다: 파일·시각·난수를 쓰지 않고, 같은 입력이면 같은 결과를 낸다. 맵은 BTreeMap/BTreeSet으로만 순회한다.

mod bids;
mod fields;
#[cfg(test)]
mod tests;
mod text;
mod tree;
pub(in crate::sync) use tree::merge_order;

use crate::storage;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

/// 병합 한쪽: 페이지와 그 rev의 deviceId
pub struct Side<'a> {
    pub page: &'a Value,
    pub device: &'a str,
}

/// 자동 병합 뒤에도 남은 충돌의 종류
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictKind {
    /// 페이지 필드 값 충돌 (ours 값을 남김)
    Field,
    /// 블록 글·속성·종류 충돌 (ours 값을 남김)
    Block,
    /// 한쪽은 지우고 다른 쪽은 고쳤다 (고친 쪽 내용을 남김)
    DeleteEdit,
    /// 병합 결과가 페이지 검사에 걸렸다 (이 기기 페이지를 남기고 원격은 사본). path는 "page"
    Page,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    /// 예: "title", "props.status", "block:<bid>"
    pub path: String,
    pub kind: ConflictKind,
}

#[derive(Debug, PartialEq)]
pub struct MergeOutput {
    pub page: Value,
    pub conflicts: Vec<Conflict>,
}

/// 병합 중 상태. 동점은 deviceId 순서로 정하고, 충돌은 ours 값을 쓴다.
struct Ctx {
    /// ours의 deviceId가 theirs보다 작거나 같은가 (목록 순서 동점 규칙)
    ours_first: bool,
    conflicts: Vec<Conflict>,
    /// 결과 검사에 걸렸다 (병합 결과는 None이 된다)
    failed: bool,
}

impl Ctx {
    fn conflict(&mut self, path: String, kind: ConflictKind) {
        self.conflicts.push(Conflict { path, kind });
    }

    /// 일반 값 3-way (§7.1 v3). o==t→o, o==b→t, t==b→o, 그 밖은 충돌(ours). None은 키 없음.
    fn v3(
        &mut self,
        path: &str,
        kind: ConflictKind,
        b: Option<&Value>,
        o: Option<&Value>,
        t: Option<&Value>,
    ) -> Option<Value> {
        if o == t {
            return o.cloned();
        }
        if o == b {
            return t.cloned();
        }
        if t == b {
            return o.cloned();
        }
        self.conflict(path.to_owned(), kind);
        o.cloned()
    }
}

/// 값이 없거나 null이다
fn absent(v: Option<&Value>) -> bool {
    match v {
        None => true,
        Some(x) => x.is_null(),
    }
}

fn obj(v: Option<&Value>) -> Option<&Map<String, Value>> {
    v.and_then(Value::as_object)
}

fn sub<'a>(v: Option<&'a Value>, k: &str) -> Option<&'a Value> {
    v.and_then(|x| x.get(k))
}

fn get_in<'a>(m: Option<&'a Map<String, Value>>, k: &str) -> Option<&'a Value> {
    m.and_then(|x| x.get(k))
}

/// 객체 키 단위 v3. `skip`에 든 키는 건너뛴다. 결과가 None인 키는 빠진다.
fn merge_keys(
    cx: &mut Ctx,
    path_for: &dyn Fn(&str) -> String,
    kind: ConflictKind,
    ms: [Option<&Map<String, Value>>; 3],
    skip: &[&str],
) -> Map<String, Value> {
    let keys: BTreeSet<&str> = ms
        .into_iter()
        .flatten()
        .flat_map(|m| m.keys().map(String::as_str))
        .filter(|k| !skip.contains(k))
        .collect();
    let mut out = Map::new();
    for k in keys {
        let vs = ms.map(|m| get_in(m, k));
        if let Some(v) = cx.v3(&path_for(k), kind, vs[0], vs[1], vs[2]) {
            out.insert(k.to_owned(), v);
        }
    }
    out
}

/// 빈 페이지 (base가 없을 때 호출자가 넘긴다). 같은 id·생성 시각·스키마 버전, 나머지는 null/빈 값.
pub fn empty_like(page: &Value) -> Value {
    let mut m = Map::new();
    for k in ["id", "createdAt", "schemaVersion"] {
        if let Some(v) = page.get(k) {
            m.insert(k.to_owned(), v.clone());
        }
    }
    for k in [
        "kind",
        "title",
        "icon",
        "cover",
        "parentId",
        "template",
        "updatedAt",
        "trashedAt",
        "layout",
        "collection",
    ] {
        m.insert(k.to_owned(), Value::Null);
    }
    m.insert("props".to_owned(), json!({}));
    m.insert("content".to_owned(), json!({"type": "doc", "content": []}));
    Value::Object(m)
}

/// 본문 블록에 bid가 없으면 채운다 (프론트 ensureBlockIds와 같은 결정적 규칙). 이미 있는 bid는 그대로 둔다.
fn with_block_ids(page: &Value) -> Value {
    let mut out = page.clone();
    let id = page.get("id").and_then(Value::as_str).unwrap_or("");
    if let Some(content) = page.get("content") {
        out["content"] = bids::ensure_block_ids(content, id);
    }
    out
}

/// 페이지 3-way 병합. 결과가 검사(validate_page, bid 중복, 컨테이너·표 구조)를 통과하지 못하면 None.
/// 세 입력 모두 bid를 먼저 채운 뒤 병합한다 (bid 없는 MCP·옛 페이지도 자동 병합된다).
pub fn merge_page(base: &Value, ours: Side, theirs: Side) -> Option<MergeOutput> {
    let (base, ours_page, theirs_page) = (
        with_block_ids(base),
        with_block_ids(ours.page),
        with_block_ids(theirs.page),
    );
    let (bm, om, tm) = (
        base.as_object()?,
        ours_page.as_object()?,
        theirs_page.as_object()?,
    );
    let mut cx = Ctx {
        ours_first: ours.device <= theirs.device,
        conflicts: Vec::new(),
        failed: false,
    };
    let keys: BTreeSet<&str> = [bm, om, tm]
        .into_iter()
        .flat_map(|m| m.keys().map(String::as_str))
        .collect();
    let mut out = Map::new();
    for k in keys {
        let (b, o, t) = (bm.get(k), om.get(k), tm.get(k));
        let v = match k {
            "id" | "createdAt" => o.or(t).or(b).cloned(),
            "schemaVersion" => o
                .and_then(Value::as_u64)
                .max(t.and_then(Value::as_u64))
                .map(|n| json!(n)),
            "updatedAt" => o
                .and_then(Value::as_str)
                .max(t.and_then(Value::as_str))
                .map(|s| json!(s)),
            "trashedAt" => fields::trashed(&mut cx, Some(bm), Some(om), Some(tm)),
            "props" => fields::props(&mut cx, b, o, t),
            "collection" => fields::collection(&mut cx, b, o, t),
            "layout" => fields::keyed(&mut cx, "layout", b, o, t),
            "content" => Some(tree::merge_doc(&mut cx, b, o, t)),
            _ => cx.v3(k, ConflictKind::Field, b, o, t),
        };
        if let Some(v) = v {
            out.insert(k.to_owned(), v);
        }
    }
    let page = Value::Object(out);
    if cx.failed || storage::validate_page(&page).is_err() {
        return None;
    }
    Some(MergeOutput {
        page,
        conflicts: cx.conflicts,
    })
}
