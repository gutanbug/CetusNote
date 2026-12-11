//! 메타 동기화 (SYNC-08, docs/product/sync.md §5·§7.3).
//! workspace.json(이름·태그 색·즐겨찾기·형제 순서·빠른 메모·템플릿 표시)과 reminders.json을 키 단위로 나눠
//! 일지의 `{kind:"meta"}` 항목과 맞춘다. 기준(마지막으로 맞춘 값)은 `.sync/meta.json`이다.
//! 승자는 `(clock, deviceId)`가 큰 쪽이다. 벽시계는 쓰지 않는다.
//! 이 기기에서 기준 이후 바뀐 키는 `max(본 clock)+1`을 받아 올린다. 그래서 이미 본 원격 값보다 뒤에 놓인다.

use super::merge::merge_order;
use super::state::SYNC_DIR;
use crate::storage::{Result, Workspace, is_valid_id, read_json_opt, write_json};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub const META_FILE: &str = "meta.json";
/// 값 하나의 직렬화 크기 상한
pub const VALUE_CAP: usize = 256 * 1024;
const NAME_MAX: usize = 1_000;
const TAG_NAME_MAX: usize = 100;
const TAG_COLOR_MAX: usize = 64;
const CREATED_MAX: usize = 64;
const REMINDER_PREFIX: &str = "reminder:";

/// 키 종류 (§7.3 키 표)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Name,
    Templates,
    Tag,
    Fav,
    Order,
    Quick,
    Reminder,
}

/// 키의 한 값: 값, 논리 시계, 쓴 기기. 삭제는 `{"deleted": true}` 값이다
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaEntry {
    pub value: Value,
    pub clock: u64,
    pub device_id: String,
}

/// 일지에서 읽은 메타 항목 한 개 (기기는 일지의 주인)
#[derive(Debug, Clone, PartialEq)]
pub struct MetaItem {
    pub key: String,
    pub entry: MetaEntry,
}

/// 키 형식 검사와 종류 판별. 모르는 키는 None
pub fn kind_of(key: &str) -> Option<Kind> {
    match key {
        "name" => return Some(Kind::Name),
        "templatesSeeded" => return Some(Kind::Templates),
        _ => {}
    }
    let (prefix, rest) = key.split_once(':')?;
    let (kind, ok) = match prefix {
        "tag" => (
            Kind::Tag,
            !rest.is_empty()
                && rest.chars().count() <= TAG_NAME_MAX
                && !rest.chars().any(char::is_control),
        ),
        "fav" => (Kind::Fav, is_valid_id(rest)),
        "quick" => (Kind::Quick, is_valid_id(rest)),
        "reminder" => (Kind::Reminder, is_valid_id(rest)),
        "order" => (Kind::Order, rest == "root" || is_valid_id(rest)),
        _ => return None,
    };
    ok.then_some(kind)
}

pub fn tombstone() -> Value {
    json!({ "deleted": true })
}

/// 삭제 표시인가 (`{"deleted": true}`, 또는 예전 형식의 null)
pub fn is_tombstone(v: &Value) -> bool {
    v.is_null() || v.get("deleted").and_then(Value::as_bool) == Some(true)
}

/// 삭제 표시를 정규 형식(`{"deleted": true}`)으로 바꾼다
pub fn norm_value(v: &Value) -> Value {
    norm(v)
}

fn norm(v: &Value) -> Value {
    if is_tombstone(v) {
        tombstone()
    } else {
        v.clone()
    }
}

/// 기준이 없을 때의 값. 없는 것과 같다
fn default_for(kind: Kind) -> Value {
    match kind {
        Kind::Name => json!(""),
        Kind::Templates | Kind::Fav => json!(false),
        _ => tombstone(),
    }
}

/// 원격에서 받은 항목이 이 키의 모양이고 크기 안인가 (§7.3). 깨진 항목은 버린다
pub fn valid_entry(key: &str, value: &Value, clock: u64) -> bool {
    let Some(kind) = kind_of(key) else {
        return false;
    };
    if clock == 0 {
        return false;
    }
    match serde_json::to_vec(value) {
        Ok(bytes) if bytes.len() <= VALUE_CAP => {}
        _ => return false,
    }
    if is_tombstone(value) {
        return true;
    }
    match kind {
        Kind::Name => value
            .as_str()
            .is_some_and(|s| s.chars().count() <= NAME_MAX),
        Kind::Templates | Kind::Fav => value.is_boolean(),
        Kind::Tag => value
            .as_str()
            .is_some_and(|s| s.chars().count() <= TAG_COLOR_MAX),
        Kind::Order => value
            .as_array()
            .is_some_and(|ids| ids.iter().all(|i| i.as_str().is_some_and(is_valid_id))),
        Kind::Quick => {
            value
                .get("text")
                .and_then(Value::as_str)
                .is_some_and(|t| !t.trim().is_empty())
                && value
                    .get("createdAt")
                    .and_then(Value::as_str)
                    .is_some_and(|c| c.chars().count() <= CREATED_MAX)
        }
        Kind::Reminder => {
            let id = key.split_once(':').map_or("", |(_, rest)| rest);
            value.get("id").and_then(Value::as_str) == Some(id)
        }
    }
}

/// `(clock, deviceId)`가 큰 쪽. 같으면 큰 쪽 기기 id가 이긴다
fn newer(a: &MetaEntry, b: Option<&MetaEntry>) -> bool {
    match b {
        None => true,
        Some(b) => (a.clock, a.device_id.as_str()) > (b.clock, b.device_id.as_str()),
    }
}

/// 항목들에서 키마다 이기는 값. 체크포인트 요약(키별 최신 값)에도 쓴다
pub fn latest(items: impl IntoIterator<Item = MetaItem>) -> BTreeMap<String, MetaEntry> {
    let mut out: BTreeMap<String, MetaEntry> = BTreeMap::new();
    for it in items {
        if newer(&it.entry, out.get(&it.key)) {
            out.insert(it.key, it.entry);
        }
    }
    out
}

/// 일지 조각에 넣을 항목 한 개
pub fn push_json(key: &str, value: &Value, clock: u64) -> Value {
    json!({ "kind": "meta", "key": key, "value": value, "clock": clock })
}

fn path(root: &Path) -> PathBuf {
    root.join(SYNC_DIR).join(META_FILE)
}

/// `.sync/meta.json` (기준). 없으면 빈 기준
pub fn read_base(root: &Path) -> Result<BTreeMap<String, MetaEntry>> {
    match read_json_opt(&path(root))? {
        None => Ok(BTreeMap::new()),
        Some(v) => Ok(serde_json::from_value(v)?),
    }
}

pub fn write_base(root: &Path, base: &BTreeMap<String, MetaEntry>) -> Result<()> {
    write_json(&path(root), &serde_json::to_value(base)?)
}

/// workspace.json·reminders.json을 키 값 목록으로 바꾼다. 값이 기본값과 같은 키는 빼고, 모양 검사는 하지 않는다
/// (모양이 틀린 것도 그대로 둬야 다시 쓸 때 잃지 않는다. 올릴 때 `valid_entry`로 거른다)
pub fn local_keys(ws: &Value, reminders: &Value) -> BTreeMap<String, Value> {
    let mut out: BTreeMap<String, Value> = BTreeMap::new();
    if let Some(name) = ws
        .get("name")
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty())
    {
        out.insert("name".into(), json!(name));
    }
    if ws.get("templatesSeeded") == Some(&Value::Bool(true)) {
        out.insert("templatesSeeded".into(), json!(true));
    }
    if let Some(tags) = ws.get("tags").and_then(Value::as_object) {
        for (name, color) in tags {
            out.insert(format!("tag:{name}"), color.clone());
        }
    }
    if let Some(favs) = ws.get("favorites").and_then(Value::as_array) {
        for id in favs.iter().filter_map(Value::as_str) {
            out.insert(format!("fav:{id}"), json!(true));
        }
    }
    if let Some(order) = ws.get("order").and_then(Value::as_object) {
        for (parent, ids) in order {
            out.insert(format!("order:{parent}"), ids.clone());
        }
    }
    if let Some(notes) = ws.get("quickNotes").and_then(Value::as_array) {
        for n in notes {
            let Some(id) = n.get("id").and_then(Value::as_str) else {
                continue;
            };
            let value = json!({
                "text": n.get("text").cloned().unwrap_or(Value::Null),
                "createdAt": n.get("createdAt").cloned().unwrap_or(json!("")),
            });
            out.insert(format!("quick:{id}"), value);
        }
    }
    if let Some(list) = reminders.get("reminders").and_then(Value::as_array) {
        for r in list {
            if let Some(id) = r.get("id").and_then(Value::as_str) {
                out.insert(format!("{REMINDER_PREFIX}{id}"), r.clone());
            }
        }
    }
    out
}

/// 키 값으로 workspace.json·reminders.json을 다시 만든다. 즐겨찾기·빠른 메모·알림의 기존 순서는 지키고,
/// 기준 밖의 필드(schemaVersion 등)는 그대로 둔다. 살아 있지 않은 키는 뺀다
pub fn apply_local(
    ws: &Value,
    reminders: &Value,
    keys: &BTreeMap<String, Value>,
) -> (Value, Value) {
    let live = |key: &str| keys.get(key).filter(|v| !is_tombstone(v));

    let mut ws_out: Map<String, Value> = ws.as_object().cloned().unwrap_or_default();
    ws_out.insert(
        "name".into(),
        live("name").cloned().unwrap_or_else(|| json!("")),
    );
    ws_out.insert(
        "templatesSeeded".into(),
        json!(live("templatesSeeded").and_then(Value::as_bool) == Some(true)),
    );
    let tags: Map<String, Value> = keys
        .iter()
        .filter(|(_, v)| !is_tombstone(v))
        .filter_map(|(k, v)| Some((k.strip_prefix("tag:")?.to_owned(), v.clone())))
        .collect();
    ws_out.insert("tags".into(), Value::Object(tags));
    let order: Map<String, Value> = keys
        .iter()
        .filter(|(_, v)| !is_tombstone(v))
        .filter_map(|(k, v)| Some((k.strip_prefix("order:")?.to_owned(), v.clone())))
        .collect();
    ws_out.insert("order".into(), Value::Object(order));

    // 즐겨찾기: 기존 순서를 지키고, 새로 켜진 것은 뒤에 붙인다
    let fav_on: BTreeSet<&str> = keys
        .iter()
        .filter(|(_, v)| v.as_bool() == Some(true))
        .filter_map(|(k, _)| k.strip_prefix("fav:"))
        .collect();
    let mut favs: Vec<&str> = Vec::new();
    for id in ws
        .get("favorites")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if fav_on.contains(id) && !favs.contains(&id) {
            favs.push(id);
        }
    }
    for id in &fav_on {
        if !favs.contains(id) {
            favs.push(id);
        }
    }
    ws_out.insert("favorites".into(), json!(favs));

    // 빠른 메모: 기존 순서를 지키고 내용은 키 값으로 바꾼다
    let mut notes: Vec<Value> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for n in ws
        .get("quickNotes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = n.get("id").and_then(Value::as_str) else {
            continue;
        };
        if seen.contains(id) {
            continue;
        }
        if let Some(v) = live(&format!("quick:{id}")) {
            notes.push(note_json(id, v));
            seen.insert(id.to_owned());
        }
    }
    for (k, v) in keys {
        let Some(id) = k.strip_prefix("quick:") else {
            continue;
        };
        if !is_tombstone(v) && !seen.contains(id) {
            notes.push(note_json(id, v));
            seen.insert(id.to_owned());
        }
    }
    ws_out.insert("quickNotes".into(), json!(notes));

    // 알림: 같은 방식
    let mut list: Vec<Value> = Vec::new();
    let mut seen_r: BTreeSet<String> = BTreeSet::new();
    for r in reminders
        .get("reminders")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = r.get("id").and_then(Value::as_str) else {
            continue;
        };
        if seen_r.contains(id) {
            continue;
        }
        if let Some(v) = live(&format!("{REMINDER_PREFIX}{id}")) {
            list.push(v.clone());
            seen_r.insert(id.to_owned());
        }
    }
    for (k, v) in keys {
        let Some(id) = k.strip_prefix(REMINDER_PREFIX) else {
            continue;
        };
        if !is_tombstone(v) && !seen_r.contains(id) {
            list.push(v.clone());
            seen_r.insert(id.to_owned());
        }
    }
    let mut rem_out: Map<String, Value> = reminders.as_object().cloned().unwrap_or_default();
    rem_out.entry("schemaVersion").or_insert(json!(1));
    rem_out.insert("reminders".into(), json!(list));

    (Value::Object(ws_out), Value::Object(rem_out))
}

fn note_json(id: &str, v: &Value) -> Value {
    json!({
        "id": id,
        "text": v.get("text").cloned().unwrap_or(json!("")),
        "createdAt": v.get("createdAt").cloned().unwrap_or(json!("")),
    })
}

/// 맞추기 결과 (순수 함수 `reconcile`의 출력)
#[derive(Debug, Default)]
pub struct Reconciled {
    /// 맞춘 뒤 키 값 (파일에 쓸 내용)
    pub keys: BTreeMap<String, Value>,
    /// 새 기준 (`.sync/meta.json`)
    pub base: BTreeMap<String, MetaEntry>,
    /// 올릴 항목: (키, 값, clock). 일지 조각에 `push_json`으로 적는다
    pub pushes: Vec<(String, Value, u64)>,
    /// 맞춘 뒤 논리 시계 (state.json에 쓴다)
    pub clock: u64,
}

fn eff(map: &BTreeMap<String, Value>, key: &str, kind: Kind) -> Value {
    map.get(key).map(norm).unwrap_or_else(|| default_for(kind))
}

fn record_push(out: &mut Reconciled, key: &str, value: Value, self_id: &str, clock: u64) {
    out.keys.insert(key.to_owned(), value.clone());
    if !valid_entry(key, &value, clock) {
        // 모양이 틀린 값은 올리지 않는다. 기준도 그대로 둬서 다음 번에 다시 본다
        return;
    }
    out.base.insert(
        key.to_owned(),
        MetaEntry {
            value: value.clone(),
            clock,
            device_id: self_id.to_owned(),
        },
    );
    out.pushes.push((key.to_owned(), value, clock));
}

/// 목록 3-way 병합 (order 키). 값은 id 문자열 배열
fn merge_lists(base: &Value, ours: &Value, theirs: &Value, ours_first: bool) -> Vec<String> {
    let list = |v: &Value| -> Vec<String> {
        v.as_array()
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    let (b, o, t) = (list(base), list(ours), list(theirs));
    let members: BTreeSet<String> = b.iter().chain(&o).chain(&t).cloned().collect();
    merge_order(
        &members,
        [b.as_slice(), o.as_slice(), t.as_slice()],
        ours_first,
    )
}

/// 처음 연결의 값: 집합(즐겨찾기·템플릿 표시)은 합치고, 나머지는 원격 값을 쓴다 (§9)
fn first_value(kind: Kind, loc: &Value, rem: Option<&Value>) -> Value {
    match kind {
        Kind::Templates | Kind::Fav => {
            json!(loc.as_bool() == Some(true) || rem.and_then(Value::as_bool) == Some(true))
        }
        _ => rem.cloned().unwrap_or_else(|| loc.clone()),
    }
}

/// 키마다 맞춘다 (순수 함수).
/// - `local`: 지금 파일에서 읽은 키 값, `base`: `.sync/meta.json`, `remote`: 원격 항목 중 키별 최신 값
/// - `first`: 처음 연결이면 `first_value` 규칙(원격 우선, 집합은 합집합)을 쓴다
///
/// 기준보다 새 원격 값이 있고 이 기기는 안 바꿨으면 받는다. 둘 다 바꿨으면: 목록(order)은 3-way 병합,
/// 나머지는 이 기기 값을 올린다 (이 기기 값의 clock이 이미 본 값보다 크다 — 수정이 이긴다, §7.1).
pub fn reconcile(
    local: &BTreeMap<String, Value>,
    base: &BTreeMap<String, MetaEntry>,
    remote: &BTreeMap<String, MetaEntry>,
    self_id: &str,
    clock: u64,
    first: bool,
) -> Reconciled {
    let seen = base
        .values()
        .chain(remote.values())
        .map(|e| e.clock)
        .max()
        .unwrap_or(0);
    let floor = clock.max(seen);
    let push_clock = floor + 1;
    let mut out = Reconciled {
        keys: local.clone(),
        base: base.clone(),
        pushes: Vec::new(),
        clock: floor,
    };

    let all: BTreeSet<&String> = local
        .keys()
        .chain(base.keys())
        .chain(remote.keys())
        .collect();
    for key in all {
        let Some(kind) = kind_of(key) else {
            continue;
        };
        let rem = remote.get(key);
        let base_e = base.get(key);
        let loc = eff(local, key, kind);
        let basev = base_e
            .map(|e| norm(&e.value))
            .unwrap_or_else(|| default_for(kind));
        let rem_val = rem.map(|r| norm(&r.value));

        if first {
            let v = first_value(kind, &loc, rem_val.as_ref());
            out.keys.insert(key.clone(), v.clone());
            match rem {
                Some(r) if norm(&r.value) == v => {
                    out.base.insert(key.clone(), r.clone());
                }
                _ if v != default_for(kind) => record_push(&mut out, key, v, self_id, push_clock),
                _ => {}
            }
            continue;
        }

        let loc_changed = loc != basev;
        let remote_new = rem.filter(|r| newer(r, base_e));
        match (loc_changed, remote_new) {
            (false, None) => {}
            (false, Some(r)) => {
                out.keys.insert(key.clone(), norm(&r.value));
                out.base.insert(key.clone(), r.clone());
            }
            (true, Some(r)) if norm(&r.value) == loc => {
                out.base.insert(key.clone(), r.clone());
            }
            (true, Some(r)) if kind == Kind::Order => {
                let rv = norm(&r.value);
                let ours_first = self_id < r.device_id.as_str();
                let merged = Value::Array(
                    merge_lists(&basev, &loc, &rv, ours_first)
                        .into_iter()
                        .map(Value::String)
                        .collect(),
                );
                if merged == rv {
                    out.keys.insert(key.clone(), rv);
                    out.base.insert(key.clone(), r.clone());
                } else {
                    record_push(&mut out, key, merged, self_id, push_clock);
                }
            }
            (true, _) => record_push(&mut out, key, loc, self_id, push_clock),
        }
    }
    if !out.pushes.is_empty() {
        out.clock = push_clock;
    }
    out
}

/// 맞추기 전체: 파일 읽기 → 키 비교 → 바뀐 파일만 쓰기
#[derive(Debug, Default)]
pub struct Synced {
    pub clock: u64,
    pub base: BTreeMap<String, MetaEntry>,
    pub pushes: Vec<(String, Value, u64)>,
    /// workspace.json을 바꿔 썼는가
    pub workspace_changed: bool,
    /// reminders.json을 바꿔 썼는가
    pub reminders_changed: bool,
}

fn differs(
    local: &BTreeMap<String, Value>,
    keys: &BTreeMap<String, Value>,
    reminder: bool,
) -> bool {
    local
        .keys()
        .chain(keys.keys())
        .filter(|k| k.starts_with(REMINDER_PREFIX) == reminder)
        .any(|k| match kind_of(k) {
            Some(kind) => eff(local, k, kind) != eff(keys, k, kind),
            None => false,
        })
}

/// 워크스페이스 파일과 원격 메타를 맞춘다. 파일은 실제로 바뀐 것만 다시 쓴다(자기 쓰기 표시 포함)
pub fn sync_files(
    ws: &Workspace,
    base: &BTreeMap<String, MetaEntry>,
    remote: &BTreeMap<String, MetaEntry>,
    self_id: &str,
    clock: u64,
    first: bool,
) -> Result<Synced> {
    let ws_old = ws.read_meta()?.unwrap_or_else(|| json!({}));
    let rem_old = ws
        .read_reminders()?
        .unwrap_or_else(|| json!({ "schemaVersion": 1, "reminders": [] }));
    let local = local_keys(&ws_old, &rem_old);
    let r = reconcile(&local, base, remote, self_id, clock, first);

    let mut out = Synced {
        clock: r.clock,
        base: r.base,
        pushes: r.pushes,
        ..Synced::default()
    };
    if differs(&local, &r.keys, false) || differs(&local, &r.keys, true) {
        let (ws_new, rem_new) = apply_local(&ws_old, &rem_old, &r.keys);
        if differs(&local, &r.keys, false) && ws_new != ws_old {
            ws.write_meta(&ws_new)?;
            out.workspace_changed = true;
        }
        if differs(&local, &r.keys, true) && rem_new != rem_old {
            ws.write_reminders(&rem_new)?;
            out.reminders_changed = true;
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "meta_tests.rs"]
mod tests;
