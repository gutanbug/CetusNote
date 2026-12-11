//! 충돌 해결 (SYNC-07, docs/product/sync.md §11.2–11.3).
//! 충돌이 남은 페이지의 조상·원격 쪽 내용과 고른 값은 `.sync/conflicts/<pageId>.json`(스냅숏)에 적는다.
//! 해결 화면을 열 때마다 원격 최신을 따라잡아 다시 병합하고, 저장할 때는 결과를 페이지로 쓴 뒤
//! 원격 head가 그대로면 바로 올리고, 바뀌었으면 사이클 병합 경로에 맡긴다.

use super::cycle::{self, Upload};
use super::first::{self, RemotePage};
use super::merge::{Conflict, ConflictKind, Side, merge_page};
use super::pages::{LocalPages, PageSync, content_hash};
use super::remote;
use super::state::{self, LocalState, SYNC_DIR};
use crate::mcp::tools::{PAGE_SCHEMA_VERSION, iso_at, now_iso};
use crate::storage::{self, Result, StorageError, Workspace, is_valid_id, validate_page};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const CONFLICTS_DIR: &str = "conflicts";
/// 충돌 사본 표기 (화면이 따로 주지 않으므로 사이클과 같은 기본값을 쓴다)
const SUFFIX: &str = " (충돌 사본 · {device})";
const OTHER_DEVICE: &str = "다른 기기";

/// 고른 값 (블록·필드마다). 키는 충돌 path
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "choice", rename_all = "camelCase")]
pub enum Pick {
    Ours,
    Theirs,
    Both,
    Custom { content: Value },
}

/// 페이지 전체 충돌을 고르는 값 (kind page)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WholePage {
    Ours,
    Theirs,
    Both,
}

/// 충돌 스냅숏 `.sync/conflicts/<pageId>.json`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// 두 쪽의 공통 조상 내용
    pub ancestor: Value,
    /// 원격 쪽 내용 (충돌 사본과 같은 내용)
    pub theirs: Value,
    pub theirs_rev: String,
    pub theirs_device: String,
    #[serde(default)]
    pub picks: BTreeMap<String, Pick>,
    /// 해결 화면을 열 때 본 이 기기 내용의 해시 (없으면 옛 기록). 저장 때 파일이 바뀌었는지 가린다
    #[serde(default)]
    pub ours_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictItem {
    pub path: String,
    pub kind: ConflictKind,
    pub ancestor: Value,
    pub ours: Value,
    pub theirs: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSide {
    pub device_name: String,
    pub at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSession {
    pub page_id: String,
    pub merged: Value,
    pub ours: Value,
    pub theirs: Value,
    pub conflicts: Vec<ConflictItem>,
    pub picks: BTreeMap<String, Pick>,
    pub ours_side: ConflictSide,
    pub theirs_side: ConflictSide,
    pub remote_refreshed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveResult {
    pub resolved: bool,
    pub session: Option<ConflictSession>,
    /// 해결 화면을 연 뒤 이 기기 파일이 바뀌어 저장하지 않았다 (session은 새 화면)
    pub local_changed: bool,
    /// 이 저장으로 바뀐 페이지 id (해결한 페이지, 휴지통으로 옮긴 사본, 사이클이 받은 페이지).
    /// Rust가 쓴 파일은 바깥 변경 검사에 잡히지 않아 화면이 이 목록으로 다시 읽는다
    pub changed: Vec<String>,
}

fn check_id(id: &str) -> Result<()> {
    if is_valid_id(id) {
        Ok(())
    } else {
        Err(StorageError::new(
            "invalid_argument",
            "페이지 번호가 올바르지 않아요",
        ))
    }
}

fn snapshot_path(root: &Path, id: &str) -> PathBuf {
    root.join(SYNC_DIR)
        .join(CONFLICTS_DIR)
        .join(format!("{id}.json"))
}

pub fn read_snapshot(root: &Path, id: &str) -> Result<Option<Snapshot>> {
    check_id(id)?;
    match storage::read_json_opt(&snapshot_path(root, id))? {
        Some(v) => serde_json::from_value(v)
            .map(Some)
            .map_err(|_| StorageError::new("invalid_json", "충돌 기록을 읽을 수 없어요")),
        None => Ok(None),
    }
}

pub fn write_snapshot(root: &Path, id: &str, snap: &Snapshot) -> Result<()> {
    check_id(id)?;
    fs::create_dir_all(root.join(SYNC_DIR).join(CONFLICTS_DIR))?;
    storage::write_json(&snapshot_path(root, id), &serde_json::to_value(snap)?)
}

pub fn clear_snapshot(root: &Path, id: &str) -> Result<()> {
    check_id(id)?;
    match fs::remove_file(snapshot_path(root, id)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// 원격 head 내용들 (rev 이름 순, 삭제 표시 제외) 과 기기 이름. 워크스페이스가 안 닿거나 하나라도 못 읽으면 None
fn remote_heads(ws_dir: &Path, id: &str) -> Option<(Vec<RemotePage>, BTreeMap<String, String>)> {
    if !remote::is_readable_dir(ws_dir) {
        return None;
    }
    let log = first::read_log(ws_dir, &BTreeMap::new(), None);
    let entries: Vec<_> = log.entries.iter().filter(|e| e.page_id == id).collect();
    let referenced: BTreeSet<&str> = entries
        .iter()
        .flat_map(|e| e.parents.iter().map(String::as_str))
        .collect();
    let mut revs: Vec<&str> = entries
        .iter()
        .map(|e| e.rev.as_str())
        .filter(|r| !referenced.contains(r))
        .collect();
    revs.sort();
    revs.dedup();
    let mut heads = Vec::new();
    for rev in revs {
        let rp = first::read_head(ws_dir, id, rev, PAGE_SCHEMA_VERSION).ok()?;
        if !rp.tombstone {
            heads.push(rp);
        }
    }
    if heads.is_empty() {
        return None;
    }
    Some((heads, log.device_names))
}

/// 여러 head를 rev 이름 순으로 접는다 (사이클 merge_remote와 같은 규칙). 못 접으면 다음 head로 넘긴다
fn fold(base: &Value, heads: &[RemotePage]) -> (Value, String) {
    let head = &heads[0];
    let mut acc = (head.page.clone(), head.device_id.clone());
    for h in &heads[1..] {
        let merged = merge_page(
            base,
            Side {
                page: &acc.0,
                device: &acc.1,
            },
            Side {
                page: &h.page,
                device: &h.device_id,
            },
        );
        acc = match merged {
            Some(m) => (m.page, h.device_id.clone()),
            None => (h.page.clone(), h.device_id.clone()),
        };
    }
    acc
}

/// 스냅숏이 없는 옛 기록: 기록한 rev(원격)를 theirs로, 그 rev의 첫 부모를 조상으로 쓴다.
/// 원격에 못 닿으면 충돌 사본 페이지 내용을 theirs로 쓴다
fn legacy_snapshot(
    ws: &Workspace,
    ws_dir: &Path,
    id: &str,
    entry: &PageSync,
    base: &Value,
) -> Result<Snapshot> {
    let rev = entry.conflict_rev.clone().unwrap_or_default();
    if let Ok(rp) = first::read_head(ws_dir, id, &rev, PAGE_SCHEMA_VERSION) {
        let parent = remote::read_rev(ws_dir, id, &rev)
            .ok()
            .flatten()
            .and_then(|env| {
                env.get("parents")
                    .and_then(Value::as_array)
                    .and_then(|p| p.first())
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        let ancestor = parent
            .and_then(|p| first::read_head(ws_dir, id, &p, PAGE_SCHEMA_VERSION).ok())
            .map_or_else(|| base.clone(), |pp| pp.page);
        return Ok(Snapshot {
            ancestor,
            theirs: rp.page,
            theirs_rev: rev,
            theirs_device: rp.device_id,
            picks: BTreeMap::new(),
            ours_hash: None,
        });
    }
    let theirs = ws
        .read_page(&first::copy_id(id, &rev))?
        .unwrap_or_else(|| base.clone());
    Ok(Snapshot {
        ancestor: base.clone(),
        theirs,
        theirs_rev: rev,
        theirs_device: String::new(),
        picks: BTreeMap::new(),
        ours_hash: None,
    })
}

/// 해결 화면을 다시 계산한 결과 (파일·원격은 아직 바꾸지 않았다)
struct Refreshed {
    st: LocalState,
    entry: PageSync,
    ours: Value,
    merged: Value,
    theirs: Value,
    conflicts: Vec<Conflict>,
    snapshot: Snapshot,
    heads: Option<Vec<RemotePage>>,
    names: BTreeMap<String, String>,
    ours_at: Option<String>,
    theirs_at: Option<String>,
}

/// 원격 최신을 따라잡아 다시 병합한다 (§11.2). 충돌 기록이 없으면 None.
/// 원격 head H는 기준 M과 함께 접어 theirs'를 만든다 (겹치면 H가 이긴다). 기준 M은 옮기지 않는다.
fn refresh(ws: &Workspace, id: &str) -> Result<Option<Refreshed>> {
    check_id(id)?;
    let root = ws.root.as_path();
    let st = state::read(root)?
        .ok_or_else(|| StorageError::new("sync_not_connected", "동기화가 연결되어 있지 않아요"))?;
    let sync = LocalPages::load(root)?;
    let Some(entry) = sync.get(id).filter(|e| !e.conflicts.is_empty()).cloned() else {
        return Ok(None);
    };
    let base = sync
        .base_page(id)
        .ok_or_else(|| StorageError::new("not_found", "동기화 기준을 찾지 못했어요"))?;
    let ours = ws
        .read_page(id)?
        .ok_or_else(|| StorageError::new("not_found", "페이지를 찾지 못했어요"))?;
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    let (heads, names) = match remote_heads(&ws_dir, id) {
        Some((h, n)) => (Some(h), n),
        None => (None, BTreeMap::new()),
    };
    let mut snapshot = match read_snapshot(root, id)? {
        Some(s) => s,
        None => legacy_snapshot(ws, &ws_dir, id, &entry, &base)?,
    };
    if let Some(hs) = &heads {
        let (hp, hd) = fold(&base, hs);
        // H가 기준 M과 같으면 (이 기기가 낸 병합 rev만 남은 경우) 합칠 것이 없다.
        // 합치면 H의 updatedAt(이 기기의 수정 시각)이 상대 쪽 시각으로 번진다.
        if content_hash(&hp) != content_hash(&base) {
            let theirs_before = page_at(&snapshot.theirs);
            let merged = merge_page(
                &base,
                Side {
                    page: &hp,
                    device: &hd,
                },
                Side {
                    page: &snapshot.theirs,
                    device: &snapshot.theirs_device,
                },
            );
            if let Some(m) = merged {
                snapshot.theirs = m.page;
            }
            // H가 이 기기의 rev면 그 시각은 상대 쪽 시각이 아니다. 상대 쪽 시각은 이전 값을 유지한다.
            if hd == st.device_id {
                set_page_at(&mut snapshot.theirs, theirs_before);
            }
            snapshot.theirs_rev = hs[hs.len() - 1].rev.clone();
            // 원격 쪽 기기: 이 기기가 낸 병합 rev만 남았으면 이전 스냅숏의 기기를 그대로 쓴다
            if let Some(other) = hs.iter().rev().find(|h| h.device_id != st.device_id) {
                snapshot.theirs_device = other.device_id.clone();
            }
        }
    }
    let merged = merge_page(
        &snapshot.ancestor,
        Side {
            page: &ours,
            device: &st.device_id,
        },
        Side {
            page: &snapshot.theirs,
            device: &snapshot.theirs_device,
        },
    );
    let ours_at =
        page_at(&ours).or_else(|| file_time_iso(&ws.pages_dir().join(format!("{id}.json"))));
    let theirs_at =
        page_at(&snapshot.theirs).or_else(|| rev_time(&ws_dir, id, &snapshot.theirs_rev));
    let (merged, conflicts) = match merged {
        Some(m) => (m.page, m.conflicts),
        None => (
            ours.clone(),
            vec![Conflict {
                path: "page".to_owned(),
                kind: ConflictKind::Page,
            }],
        ),
    };
    let paths: BTreeSet<String> = conflicts.iter().map(|c| c.path.clone()).collect();
    snapshot.picks.retain(|p, _| paths.contains(p));
    Ok(Some(Refreshed {
        st,
        entry,
        ours,
        merged,
        theirs: snapshot.theirs.clone(),
        conflicts,
        snapshot,
        heads,
        names,
        ours_at,
        theirs_at,
    }))
}

/// 페이지의 `updatedAt` (없으면 None)
fn page_at(p: &Value) -> Option<String> {
    p.get("updatedAt")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// 페이지의 `updatedAt`을 되돌린다 (None이면 키를 뺀다)
fn set_page_at(p: &mut Value, at: Option<String>) {
    match (p.as_object_mut(), at) {
        (Some(obj), Some(at)) => {
            obj.insert("updatedAt".to_owned(), json!(at));
        }
        (Some(obj), None) => {
            obj.remove("updatedAt");
        }
        _ => {}
    }
}

/// 파일 수정 시각 (ISO)
fn file_time_iso(path: &Path) -> Option<String> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let d = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(iso_at(d))
}

/// 원격 rev를 낸 시각 (rev 봉투의 `at`)
fn rev_time(ws_dir: &Path, id: &str, rev: &str) -> Option<String> {
    remote::read_rev(ws_dir, id, rev)
        .ok()
        .flatten()?
        .get("at")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// 병합 문서에 나오는 블록 id를 문서 순서(깊이 우선)로 모은다
fn block_order(node: &Value, out: &mut Vec<String>) {
    if let Some(bid) = node
        .get("attrs")
        .and_then(|a| a.get("bid"))
        .and_then(Value::as_str)
    {
        out.push(bid.to_owned());
    }
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for c in children {
            block_order(c, out);
        }
    }
}

/// 블록 id로 노드를 찾는다 (문서 순서 깊이 우선)
fn find_block(node: &Value, bid: &str) -> Option<Value> {
    if node
        .get("attrs")
        .and_then(|a| a.get("bid"))
        .and_then(Value::as_str)
        == Some(bid)
    {
        return Some(node.clone());
    }
    node.get("content")?
        .as_array()?
        .iter()
        .find_map(|c| find_block(c, bid))
}

/// 충돌 path가 가리키는 값 (필드 경로 또는 블록 노드). 없으면 null
fn value_at(page: &Value, path: &str) -> Value {
    if let Some(bid) = path.strip_prefix("block:") {
        return find_block(&page["content"], bid).unwrap_or(Value::Null);
    }
    let mut cur = page;
    for seg in path.split('.') {
        match cur.get(seg) {
            Some(v) => cur = v,
            None => return Value::Null,
        }
    }
    cur.clone()
}

/// 페이지 속성의 화면 순서 (src/features/collection/model.ts BUILTIN_KEYS)
const PROP_ORDER: [&str; 5] = ["status", "assignee", "start", "due", "tags"];
/// 최상위 필드의 화면 순서. 나머지 최상위 필드는 이름 순으로 뒤에 둔다
const TOP_ORDER: [&str; 3] = ["title", "icon", "cover"];

/// 충돌 표시 순서: 페이지 → 제목·아이콘·커버 → 나머지 최상위 필드 → props(속성 순) → 블록(문서 순)
fn display_rank(path: &str, block_order: &[String]) -> (u8, usize, String) {
    if path == "page" {
        return (0, 0, String::new());
    }
    if let Some(bid) = path.strip_prefix("block:") {
        let pos = block_order
            .iter()
            .position(|b| b == bid)
            .unwrap_or(usize::MAX);
        return (4, pos, String::new());
    }
    if let Some(key) = path.strip_prefix("props.") {
        let head = key.split('.').next().unwrap_or(key);
        let pos = PROP_ORDER
            .iter()
            .position(|k| *k == head)
            .unwrap_or(PROP_ORDER.len());
        return (3, pos, key.to_owned());
    }
    match TOP_ORDER.iter().position(|k| *k == path) {
        Some(pos) => (1, pos, String::new()),
        None => (2, 0, path.to_owned()),
    }
}

/// 충돌 목록: 필드·페이지 충돌을 먼저, 블록 충돌은 병합 문서 순서로 둔다
fn items(
    conflicts: &[Conflict],
    merged: &Value,
    ancestor: &Value,
    ours: &Value,
    theirs: &Value,
) -> Vec<ConflictItem> {
    let mut order = Vec::new();
    block_order(&merged["content"], &mut order);
    let mut out: Vec<ConflictItem> = conflicts
        .iter()
        .map(|c| {
            let (a, o, t) = if c.kind == ConflictKind::Page {
                (ancestor.clone(), ours.clone(), theirs.clone())
            } else {
                (
                    value_at(ancestor, &c.path),
                    value_at(ours, &c.path),
                    value_at(theirs, &c.path),
                )
            };
            ConflictItem {
                path: c.path.clone(),
                kind: c.kind,
                ancestor: a,
                ours: o,
                theirs: t,
            }
        })
        .collect();
    out.sort_by_key(|c| display_rank(&c.path, &order));
    out
}

fn session(id: &str, r: &Refreshed) -> ConflictSession {
    ConflictSession {
        page_id: id.to_owned(),
        merged: r.merged.clone(),
        ours: r.ours.clone(),
        theirs: r.theirs.clone(),
        conflicts: items(
            &r.conflicts,
            &r.merged,
            &r.snapshot.ancestor,
            &r.ours,
            &r.theirs,
        ),
        picks: r.snapshot.picks.clone(),
        ours_side: ConflictSide {
            device_name: r.st.device_name.clone(),
            at: r.ours_at.clone(),
        },
        theirs_side: ConflictSide {
            device_name: r
                .names
                .get(&r.snapshot.theirs_device)
                .cloned()
                .unwrap_or_else(|| OTHER_DEVICE.to_owned()),
            at: r.theirs_at.clone(),
        },
        remote_refreshed: r.heads.is_some(),
    }
}

/// 충돌이 없어졌다: 합친 결과를 페이지로 쓰고 기록·스냅숏을 지운다 (다음 사이클이 올린다)
fn finish(ws: &Workspace, id: &str, ours: &Value, merged: &Value) -> Result<()> {
    let root = ws.root.as_path();
    if merged != ours {
        ws.save_version(ours)?;
        ws.write_page(merged)?;
    }
    let mut sync = LocalPages::load(root)?;
    sync.set_conflicts(id, Vec::new(), None);
    sync.save()?;
    clear_snapshot(root, id)
}

/// 해결 화면을 연다 (§11.2): 원격 최신을 따라잡아 다시 병합하고 기록·스냅숏을 갱신한다.
/// 충돌이 없으면 None (기록은 지운다)
pub fn open(ws: &Workspace, id: &str) -> Result<Option<ConflictSession>> {
    let Some(r) = refresh(ws, id)? else {
        return Ok(None);
    };
    let root = ws.root.as_path();
    if r.conflicts.is_empty() {
        finish(ws, id, &r.ours, &r.merged)?;
        return Ok(None);
    }
    let mut sync = LocalPages::load(root)?;
    sync.set_conflicts(id, r.conflicts.clone(), r.entry.conflict_rev.clone());
    sync.save()?;
    let mut snap = r.snapshot.clone();
    snap.ours_hash = Some(content_hash(&r.ours));
    write_snapshot(root, id, &snap)?;
    Ok(Some(session(id, &r)))
}

/// 고른 값을 스냅숏에 적는다 (나중에 열어도 경로로 이어 붙인다)
pub fn save_picks(ws: &Workspace, id: &str, picks: BTreeMap<String, Pick>) -> Result<()> {
    let root = ws.root.as_path();
    let Some(mut snap) = read_snapshot(root, id)? else {
        return Err(StorageError::new("not_found", "충돌 기록이 없어요"));
    };
    snap.picks = picks;
    write_snapshot(root, id, &snap)
}

/// 휴지통에 넣는다 (이미 있거나 없으면 아무것도 하지 않는다)
/// 옮겼으면 `true`
fn trash_copy(ws: &Workspace, copy: &str) -> Result<bool> {
    let Some(mut page) = ws.read_page(copy)? else {
        return Ok(false);
    };
    if page.get("trashedAt").is_some_and(|t| !t.is_null()) {
        return Ok(false);
    }
    let now = now_iso();
    page["trashedAt"] = json!(&now);
    page["updatedAt"] = json!(&now);
    ws.write_page(&page)?;
    Ok(true)
}

/// 해결 저장 (§11.2·§11.3). `page`는 화면에서 고른 값을 반영한 최종 페이지,
/// `whole`은 페이지 전체 충돌일 때 고른 값이다 (있으면 `page`는 무시한다).
pub fn resolve(
    ws: &Workspace,
    id: &str,
    page: Option<Value>,
    whole: Option<WholePage>,
) -> Result<ResolveResult> {
    let root = ws.root.as_path();
    let Some(r) = refresh(ws, id)? else {
        return Err(StorageError::new("not_found", "충돌이 없어요"));
    };
    // 0. 해결 화면을 연 뒤 이 기기 파일이 바뀌었으면 (바깥 편집) 화면의 페이지는 낡았다. 쓰지 않고 새 화면을 돌려준다
    if let Some(seen) = r.snapshot.ours_hash.as_deref() {
        if seen != content_hash(&r.ours) {
            // 바깥 편집으로 충돌이 없어졌다면 open이 합친 결과를 쓰고 None을 돌려준다
            let session = open(ws, id)?;
            return Ok(ResolveResult {
                resolved: session.is_none(),
                session,
                local_changed: true,
                changed: vec![id.to_owned()],
            });
        }
    }
    // 1. 두 내용을 버전 기록에 남긴다 (잘못 골랐을 때 되돌릴 수 있게)
    ws.save_version(&r.ours)?;
    ws.save_version(&r.theirs)?;
    // 2. 결과 페이지를 쓴다
    let result = match whole {
        Some(WholePage::Theirs) => r.theirs.clone(),
        Some(_) => r.ours.clone(),
        None => {
            page.ok_or_else(|| StorageError::new("invalid_argument", "저장할 페이지가 없어요"))?
        }
    };
    if result.get("id").and_then(Value::as_str) != Some(id) {
        return Err(StorageError::new(
            "invalid_argument",
            "다른 페이지의 내용이에요",
        ));
    }
    validate_page(&result)?;
    ws.write_page(&result)?;
    let mut changed = vec![id.to_owned()];
    // 3. 충돌 사본은 휴지통으로 (「둘 다」면 사본을 남긴다)
    if let Some(rev) = r.entry.conflict_rev.as_deref() {
        if whole != Some(WholePage::Both) {
            let copy = first::copy_id(id, rev);
            if trash_copy(ws, &copy)? {
                changed.push(copy);
            }
        }
    }
    // 4. 기록을 지운다. 원격 head가 기준 그대로면 결과를 기준 위에 올리고, 바뀌었으면 사이클 병합에 맡긴다
    let mut sync = LocalPages::load(root)?;
    sync.set_conflicts(id, Vec::new(), None);
    sync.save()?;
    clear_snapshot(root, id)?;
    let base_rev = r.entry.base_rev.clone();
    let mut st = r.st;
    match &r.heads {
        Some(hs)
            if base_rev.is_some() && hs.len() == 1 && Some(&hs[0].rev) == base_rev.as_ref() =>
        {
            let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
            let log = first::read_log(&ws_dir, &BTreeMap::new(), None);
            let own_start = log
                .device_last
                .get(&st.device_id)
                .copied()
                .unwrap_or(0)
                .max(st.cursors.get(&st.device_id).copied().unwrap_or(0));
            let pushed = cycle::publish(
                &ws_dir,
                root,
                &st,
                own_start,
                vec![Upload {
                    id: id.to_owned(),
                    hash: content_hash(&result),
                    page: result.clone(),
                    parents: base_rev.into_iter().collect(),
                    tombstone: false,
                    rev: None,
                    interim: false,
                }],
            )?;
            for (up, rev) in &pushed.revs {
                sync.set_base(&up.id, Some(rev.as_str()), &up.hash, &up.page)?;
            }
            st.cursors.insert(st.device_id.clone(), pushed.own_last);
            st.last_sync_at = Some(now_iso());
            state::write(root, &st)?;
            sync.save()?;
        }
        // 원격이 바뀌었다: 사이클이 이 기기 결과와 새 head를 병합한다 (새 충돌이 있으면 기록된다)
        Some(_) => {
            let cy = cycle::run(ws, PAGE_SCHEMA_VERSION, SUFFIX)?;
            changed.extend(cy.written);
        }
        // 원격에 못 닿았다: 로컬만 쓰고 다음 사이클이 올린다
        None => {}
    }
    // 5. 새 충돌이 남았으면 그것만 돌려준다
    let again = LocalPages::load(root)?
        .get(id)
        .is_some_and(|e| !e.conflicts.is_empty());
    let session = if again { open(ws, id)? } else { None };
    Ok(ResolveResult {
        resolved: session.is_none(),
        session,
        local_changed: false,
        changed,
    })
}
