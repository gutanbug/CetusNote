//! 페이지 필드 병합 (SYNC-06, §7.1): props · collection · layout · trashedAt · 목록형 필드.

use super::tree::merge_order;
use super::{ConflictKind, Ctx, absent, get_in, merge_keys, obj, sub};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// 키 단위 병합 (layout, props.values). 세 쪽 모두 없으면 None.
/// 결과가 비었고 두 쪽 모두 없으면 None (지워진 빈 객체를 되살리지 않는다).
pub(super) fn keyed(
    cx: &mut Ctx,
    path: &str,
    b: Option<&Value>,
    o: Option<&Value>,
    t: Option<&Value>,
) -> Option<Value> {
    if absent(b) && absent(o) && absent(t) {
        return None;
    }
    let m = merge_keys(
        cx,
        &|k: &str| format!("{path}.{k}"),
        ConflictKind::Field,
        [obj(b), obj(o), obj(t)],
        &[],
    );
    if m.is_empty() && absent(o) && absent(t) {
        return None;
    }
    Some(Value::Object(m))
}

/// props: tags는 집합 병합, values는 키 단위, 나머지 키는 키 단위 v3
pub(super) fn props(
    cx: &mut Ctx,
    b: Option<&Value>,
    o: Option<&Value>,
    t: Option<&Value>,
) -> Option<Value> {
    if absent(b) && absent(o) && absent(t) {
        return None;
    }
    let mut m = Map::new();
    if let Some(v) = tags(
        cx.ours_first,
        sub(b, "tags"),
        sub(o, "tags"),
        sub(t, "tags"),
    ) {
        m.insert("tags".to_owned(), v);
    }
    if let Some(v) = keyed(
        cx,
        "props.values",
        sub(b, "values"),
        sub(o, "values"),
        sub(t, "values"),
    ) {
        m.insert("values".to_owned(), v);
    }
    let rest = merge_keys(
        cx,
        &|k: &str| format!("props.{k}"),
        ConflictKind::Field,
        [obj(b), obj(o), obj(t)],
        &["tags", "values"],
    );
    m.extend(rest);
    Some(Value::Object(m))
}

/// 태그 집합 3-way: 결과 = (b∩o∩t) ∪ (o−b) ∪ (t−b). 한쪽이라도 지운 태그는 지운다.
/// 순서는 deviceId가 작은 쪽 목록, 그다음 다른 쪽에만 있는 태그를 그쪽 순서로 붙인다.
fn tags(
    ours_first: bool,
    b: Option<&Value>,
    o: Option<&Value>,
    t: Option<&Value>,
) -> Option<Value> {
    if absent(b) && absent(o) && absent(t) {
        return None;
    }
    let names = |v: Option<&Value>| -> Vec<String> {
        v.and_then(Value::as_array).map_or_else(Vec::new, |a| {
            a.iter()
                .filter_map(|x| x.as_str().map(str::to_owned))
                .collect()
        })
    };
    let (bl, ol, tl) = (names(b), names(o), names(t));
    let (bs, os, ts): (BTreeSet<&String>, BTreeSet<&String>, BTreeSet<&String>) = (
        bl.iter().collect(),
        ol.iter().collect(),
        tl.iter().collect(),
    );
    let keep = |x: &String| {
        (bs.contains(x) && os.contains(x) && ts.contains(x))
            || (!bs.contains(x) && (os.contains(x) || ts.contains(x)))
    };
    let (first, second) = if ours_first { (&ol, &tl) } else { (&tl, &ol) };
    let mut out: Vec<Value> = Vec::new();
    let mut seen: BTreeSet<&String> = BTreeSet::new();
    for x in first.iter().chain(second.iter()) {
        if keep(x) && seen.insert(x) {
            out.push(Value::String(x.clone()));
        }
    }
    Some(Value::Array(out))
}

/// collection: null↔객체 변화는 v3. 둘 다 객체면 하위 키 단위. fields(id)·statuses(name)는 항목 목록 병합.
pub(super) fn collection(
    cx: &mut Ctx,
    b: Option<&Value>,
    o: Option<&Value>,
    t: Option<&Value>,
) -> Option<Value> {
    if obj(o).is_none() || obj(t).is_none() {
        return cx.v3("collection", ConflictKind::Field, b, o, t);
    }
    let ms = [obj(b), obj(o), obj(t)];
    let keys: BTreeSet<&str> = ms
        .into_iter()
        .flatten()
        .flat_map(|m| m.keys().map(String::as_str))
        .collect();
    let mut m = Map::new();
    for k in keys {
        let vs = [sub(b, k), sub(o, k), sub(t, k)];
        match k {
            "fields" => {
                let items_v = items(cx, "collection.fields", "id", vs);
                m.insert(k.to_owned(), Value::Array(items_v));
            }
            "statuses" => {
                let items_v = items(cx, "collection.statuses", "name", vs);
                m.insert(k.to_owned(), Value::Array(items_v));
            }
            _ => {
                if let Some(v) = cx.v3(
                    &format!("collection.{k}"),
                    ConflictKind::Field,
                    vs[0],
                    vs[1],
                    vs[2],
                ) {
                    m.insert(k.to_owned(), v);
                }
            }
        }
    }
    Some(Value::Object(m))
}

/// id(또는 name) 키 목록 병합: 항목 단위 v3 + 삭제·수정 규칙 + 목록 순서 규칙
pub(super) fn items(cx: &mut Ctx, path: &str, key: &str, vs: [Option<&Value>; 3]) -> Vec<Value> {
    let lists: [&[Value]; 3] = vs.map(arr_of);
    let index: [BTreeMap<String, &Value>; 3] =
        std::array::from_fn(|i| lists[i].iter().map(|v| (id_of(v, key), v)).collect());
    let ids: BTreeSet<String> = index.iter().flat_map(|m| m.keys().cloned()).collect();
    let mut members: BTreeSet<String> = BTreeSet::new();
    let mut merged: BTreeMap<String, Value> = BTreeMap::new();
    for id in ids {
        let [b, o, t] = [0, 1, 2].map(|i| index[i].get(&id).copied());
        let p = format!("{path}.{id}");
        let item = match (b, o, t) {
            (Some(bv), None, Some(tv)) if tv != bv => {
                cx.conflict(p, ConflictKind::DeleteEdit);
                Some(tv.clone())
            }
            (Some(bv), Some(ov), None) if ov != bv => {
                cx.conflict(p, ConflictKind::DeleteEdit);
                Some(ov.clone())
            }
            (Some(_), None, _) | (Some(_), _, None) => None,
            _ => cx.v3(&p, ConflictKind::Field, b, o, t),
        };
        if let Some(v) = item {
            members.insert(id.clone());
            merged.insert(id, v);
        }
    }
    let id_lists: [Vec<String>; 3] =
        std::array::from_fn(|i| lists[i].iter().map(|v| id_of(v, key)).collect());
    let order = merge_order(
        &members,
        [
            id_lists[0].as_slice(),
            id_lists[1].as_slice(),
            id_lists[2].as_slice(),
        ],
        cx.ours_first,
    );
    order
        .into_iter()
        .filter_map(|id| merged.remove(&id))
        .collect()
}

fn arr_of(v: Option<&Value>) -> &[Value] {
    match v.and_then(Value::as_array) {
        Some(a) => a.as_slice(),
        None => &[],
    }
}

fn id_of(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .map_or_else(|| v.to_string(), str::to_owned)
}

/// trashedAt: 한쪽만 살아 있는 페이지를 휴지통에 넣었고 다른 쪽이 그 밖을 고쳤으면 null(수정이 이김).
/// 그 밖에는 v3.
pub(super) fn trashed(
    cx: &mut Ctx,
    b: Option<&Map<String, Value>>,
    o: Option<&Map<String, Value>>,
    t: Option<&Map<String, Value>>,
) -> Option<Value> {
    let (bt, ot, tt) = (
        get_in(b, "trashedAt"),
        get_in(o, "trashedAt"),
        get_in(t, "trashedAt"),
    );
    let ours_trash = absent(bt) && !absent(ot);
    let theirs_trash = absent(bt) && !absent(tt);
    if ours_trash != theirs_trash
        && ((ours_trash && differs(b, t)) || (theirs_trash && differs(b, o)))
    {
        return Some(Value::Null);
    }
    // 양쪽 모두 휴지통에 넣었으면 시각만 다르다 — 늦은 쪽(충돌 아님, 대칭)
    if let (Some(Value::String(os)), Some(Value::String(ts))) = (ot, tt)
        && ot != bt
        && tt != bt
    {
        return Some(Value::String(os.max(ts).clone()));
    }
    cx.v3("trashedAt", ConflictKind::Field, bt, ot, tt)
}

/// 페이지 내용이 base와 다른가 (휴지통 표시와 수정 시각은 뺀다)
fn differs(b: Option<&Map<String, Value>>, x: Option<&Map<String, Value>>) -> bool {
    let keys: BTreeSet<&str> = b
        .into_iter()
        .chain(x)
        .flat_map(|m| m.keys().map(String::as_str))
        .filter(|k| *k != "trashedAt" && *k != "updatedAt")
        .collect();
    keys.into_iter().any(|k| get_in(b, k) != get_in(x, k))
}
