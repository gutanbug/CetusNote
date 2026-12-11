//! 처음 연결 (SYNC-02, docs/product/sync.md §9 「처음 연결할 때」): 올리기 · 받기 · 합치기와 자산.
//! 기존 페이지 파일은 절대 덮어쓰지 않는다. 같은 id에 다른 내용이 있으면 충돌 사본을 새 페이지로 만든다.
//! 쓰는 순서: 자산 → rev → 일지 조각 → 기기 파일 (§4). 다시 실행해도 같은 결과가 나온다.

use super::assets;
use super::checkpoint;
use super::cycle::{Upload, publish_with_meta};
use super::meta::{self, MetaEntry, MetaItem};
use super::pages::{LocalPages, content_hash};
use super::remote::{self, SMALL_JSON_CAP};
use super::state::{self, LocalState};
use crate::mcp::tools::{new_page_id, now_iso};
use crate::storage::{
    self, ASSETS_DIR, PAGES_DIR, Result, StorageError, Workspace, is_valid_id, validate_page,
};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// 일지 조각 한 개의 항목 수 (§4: 조각은 1MB 이하로 나눈다)
pub(super) const ENTRIES_PER_FRAGMENT: usize = 500;
/// 충돌 사본 표기 최대 글자 수
pub(super) const CONFLICT_SUFFIX_MAX: usize = 100;
/// 충돌 사본 표기 속 기기 이름 자리
pub(super) const DEVICE_PLACEHOLDER: &str = "{device}";
/// 합치기 전 자동 백업을 몇 개까지 두는가 (사용자 결정 2026-12-10)
const MERGE_BACKUP_KEEP: usize = 3;
const MERGE_BACKUP_PREFIX: &str = "CetusNote-sync-";

/// 처음 연결의 방식 (§9 표)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// 원격에 페이지가 없다 → 올리기
    Upload,
    /// 이 기기에 페이지가 없다 → 받기
    Download,
    /// 둘 다 있다 → 합치기 (먼저 백업)
    Merge,
}

/// 확인 대화상자에 보여줄 계획 (SyncFirstPlan)
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstPlan {
    pub mode: Mode,
    /// 빈 템플릿을 뺀 이 기기의 페이지 수
    pub local_pages: u64,
    /// 원격 일지에 head가 있는 페이지 수
    pub remote_pages: u64,
}

/// 처음 맞추기 결과 (SyncFirstResult)
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstResult {
    pub uploaded: u64,
    pub downloaded: u64,
    pub same: u64,
    pub conflict_copies: u64,
    pub templates_removed: u64,
    /// 스키마가 이 앱보다 새 rev → 건너뜀 (쓰지도, 덮어 올리지도 않는다)
    pub blocked: u64,
    /// 형식·해시·크기가 맞지 않음 → 건너뜀
    pub invalid: u64,
    pub assets_uploaded: u64,
    pub assets_downloaded: u64,
    /// 합치기 전에 만든 백업 zip 경로
    pub backup: Option<String>,
    /// 이번에 새로 쓴 페이지 id(받은 것·충돌 사본) — 화면이 읽어서 반영한다.
    /// 동기화가 쓴 파일은 자기 쓰기로 기록돼 바깥 변경 확인이 다시 잡지 않는다
    pub written: Vec<String>,
    /// 이번에 지운 페이지 id(중복 기본 템플릿)
    pub removed: Vec<String>,
}

/// 원격 head 하나 (rev 이름과 부모 목록)
#[derive(Debug, Clone, PartialEq)]
struct Head {
    rev: String,
    parents: Vec<String>,
}

/// 일지 항목 한 개 (어느 기기의 몇 번 조각에서 읽었는지 함께 둔다)
#[derive(Debug, Clone, PartialEq)]
pub(super) struct LogEntry {
    pub device: String,
    pub seq: u64,
    pub page_id: String,
    pub rev: String,
    pub parents: Vec<String>,
}

/// 원격 일지를 커서 뒤부터 읽은 결과 (§4.1)
#[derive(Debug, Default)]
pub(super) struct LogRead {
    pub entries: Vec<LogEntry>,
    /// 메타 항목 (키별 최신 값은 `meta::latest`로 구한다)
    pub meta: Vec<MetaItem>,
    /// 기기 id → 기기 파일의 lastSeq (내 기기 포함)
    pub device_last: BTreeMap<String, u64>,
    /// 기기 id → 실제로 읽은 마지막 연속 seq (커서)
    pub cursors: BTreeMap<String, u64>,
    /// 기기 id → 기기 이름
    pub device_names: BTreeMap<String, String>,
    /// 형식이 맞지 않아 버린 일지 항목 수
    pub invalid: u64,
}

/// 원격 일지를 읽은 결과
#[derive(Debug, Default)]
struct Remote {
    /// 키 → 원격에서 이기는 메타 값 (§7.3)
    meta: BTreeMap<String, MetaEntry>,
    /// 페이지 id → head 목록. 여러 개면 rev 이름이 큰 것이 먼저다
    heads: BTreeMap<String, Vec<Head>>,
    /// 기기 id → 기기 파일의 lastSeq (내 기기 포함)
    device_last: BTreeMap<String, u64>,
    /// 기기 id → 실제로 읽은 마지막 연속 seq (커서)
    cursors: BTreeMap<String, u64>,
    /// 기기 id → 기기 이름
    device_names: BTreeMap<String, String>,
    /// 형식이 맞지 않아 버린 일지 항목 수
    invalid: u64,
}

/// 원격 head 내용 한 개
pub(super) struct RemotePage {
    pub page_id: String,
    pub rev: String,
    pub hash: String,
    pub page: Value,
    /// rev의 `assets` 대응표 (로컬 키 → sha256)
    pub assets: Map<String, Value>,
    pub device_id: String,
    pub parents: Vec<String>,
    /// 영구 삭제 표시 (§7.1). `page`는 지우기 직전 내용이다
    pub tombstone: bool,
}

/// head 내용을 읽지 못한 이유
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum ReadErr {
    /// 이 앱이 모르는 스키마 (§6.5)
    Blocked,
    /// 깨졌거나 형식이 틀림, 아직 도착하지 않음, 읽기 시간 초과
    Invalid,
}

fn not_connected() -> StorageError {
    StorageError::new("sync_not_connected", "동기화가 연결되어 있지 않아요")
}

fn invalid_data(msg: &str) -> StorageError {
    StorageError::new("invalid_json", msg.to_owned())
}

pub(super) fn new_rev(device_id: &str) -> Result<String> {
    let short = device_id
        .get(..6)
        .ok_or_else(|| StorageError::new("invalid_id", "잘못된 기기 id"))?
        .to_ascii_lowercase();
    let ulid = new_page_id().map_err(|e| StorageError::new("io", e))?;
    Ok(format!("{ulid}-{short}"))
}

/// 연결 상태와 원격 워크스페이스 폴더를 읽는다
pub(super) fn connected(root: &Path) -> Result<(LocalState, std::path::PathBuf)> {
    let st = state::read(root)?.ok_or_else(not_connected)?;
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    if !remote::is_readable_dir(&ws_dir) {
        return Err(StorageError::new(
            "sync_unreachable",
            "원격 폴더를 읽을 수 없어요",
        ));
    }
    Ok((st, ws_dir))
}

/// 빈 템플릿: 내용을 고친 적 없는 기본 템플릿 (`template.builtin`이 있고 createdAt == updatedAt)
pub(super) fn is_unedited_template(page: &Value) -> bool {
    builtin_key(page).is_some()
        && page.get("createdAt").is_some()
        && page.get("createdAt") == page.get("updatedAt")
}

pub(super) fn builtin_key(page: &Value) -> Option<&str> {
    page.get("template")
        .and_then(|t| t.get("builtin"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

/// 로컬 페이지 (읽지 못한 파일은 건드리지 않고 뺀다)
fn local_pages(ws: &Workspace) -> Result<BTreeMap<String, Value>> {
    Ok(ws
        .load_all()?
        .pages
        .into_iter()
        .filter_map(|p| {
            let id = p.get("id")?.as_str()?.to_owned();
            Some((id, p))
        })
        .collect())
}

fn decide(local_count: u64, remote_count: u64) -> Mode {
    if remote_count == 0 {
        Mode::Upload
    } else if local_count == 0 {
        Mode::Download
    } else {
        Mode::Merge
    }
}

/// 일지 항목 한 개를 읽는다. `meta`는 SYNC-02가 쓰지 않으므로 None(세지 않음), 깨진 것은 Err
fn parse_entry(item: &Value) -> std::result::Result<Option<(String, Head)>, ()> {
    match item.get("kind").and_then(Value::as_str) {
        Some("meta") => return Ok(None),
        Some("page") => {}
        _ => return Err(()),
    }
    let bad = || ();
    let page_id = item.get("pageId").and_then(Value::as_str).ok_or_else(bad)?;
    let rev = item.get("rev").and_then(Value::as_str).ok_or_else(bad)?;
    let parents: Vec<String> = item
        .get("parents")
        .and_then(Value::as_array)
        .ok_or_else(bad)?
        .iter()
        .map(|p| {
            p.as_str()
                .filter(|s| remote::is_valid_rev(s))
                .map(str::to_owned)
                .ok_or_else(bad)
        })
        .collect::<std::result::Result<_, _>>()?;
    if !is_valid_id(page_id) || !remote::is_valid_rev(rev) || parents.len() > 2 {
        return Err(());
    }
    Ok(Some((
        page_id.to_owned(),
        Head {
            rev: rev.to_owned(),
            parents,
        },
    )))
}

/// 메타 항목 한 개 (§7.3). 키·값 모양·clock이 맞아야 한다. 기기는 일지의 주인이다
pub(super) fn parse_meta(item: &Value, device: &str) -> std::result::Result<MetaItem, ()> {
    let key = item.get("key").and_then(Value::as_str).ok_or(())?;
    let value = item.get("value").ok_or(())?;
    let clock = item.get("clock").and_then(Value::as_u64).ok_or(())?;
    if !meta::valid_entry(key, value, clock) {
        return Err(());
    }
    Ok(MetaItem {
        key: key.to_owned(),
        entry: MetaEntry {
            value: meta::norm_value(value),
            clock,
            device_id: device.to_owned(),
        },
    })
}

/// 원격 폴더의 일지를 `from` 커서 뒤부터 읽는다. 기기 파일의 lastSeq까지 연속으로 읽고, 빈 곳에서 멈춘다 (§4.1).
/// `skip` 기기(이 기기)의 일지는 읽지 않는다. 커서는 그대로 둔다
pub(super) fn read_log(ws_dir: &Path, from: &BTreeMap<String, u64>, skip: Option<&str>) -> LogRead {
    let mut out = LogRead::default();
    for dev in remote::list_devices(ws_dir, "") {
        out.device_names.insert(dev.device_id, dev.name);
    }
    if let Ok(entries) = fs::read_dir(ws_dir.join("devices")) {
        for e in entries.flatten() {
            let file = e.file_name().to_string_lossy().into_owned();
            let Some(id) = file.strip_suffix(".json") else {
                continue;
            };
            if !is_valid_id(id) {
                continue;
            }
            let Ok(Some(v)) = remote::read_remote_json(&e.path(), SMALL_JSON_CAP) else {
                continue;
            };
            if v.get("deviceId").and_then(Value::as_str) != Some(id) {
                continue;
            }
            if let Some(seq) = v.get("lastSeq").and_then(Value::as_u64) {
                out.device_last.insert(id.to_owned(), seq);
            }
        }
    }

    for (dev, last) in out.device_last.clone() {
        let start = from.get(&dev).copied().unwrap_or(0);
        if skip == Some(dev.as_str()) {
            out.cursors.insert(dev, start);
            continue;
        }
        let mut consumed = start;
        let mut seq = start + 1;
        // 처음 읽는 기기는 최신 체크포인트부터 잇는다 (SYNC-08 §12)
        if start == 0
            && let Some(cp) = apply_checkpoint(ws_dir, &dev, last, 0, &mut out)
        {
            consumed = cp;
            seq = cp + 1;
        }
        while seq <= last {
            match remote::read_log_fragment(ws_dir, &dev, seq) {
                Ok(Some(Value::Array(items))) => {
                    for item in &items {
                        if item.get("kind").and_then(Value::as_str) == Some("meta") {
                            match parse_meta(item, &dev) {
                                Ok(m) => out.meta.push(m),
                                Err(()) => out.invalid += 1,
                            }
                            continue;
                        }
                        match parse_entry(item) {
                            Ok(Some((page_id, head))) => out.entries.push(LogEntry {
                                device: dev.clone(),
                                seq,
                                page_id,
                                rev: head.rev,
                                parents: head.parents,
                            }),
                            Ok(None) => {}
                            Err(()) => out.invalid += 1,
                        }
                    }
                    consumed = seq;
                    seq += 1;
                }
                // 조각이 없으면: GC로 지워졌을 수 있으니 커서보다 새 체크포인트가 있으면 그 뒤부터 잇는다. 없으면 빈 곳이다
                Ok(None) => match apply_checkpoint(ws_dir, &dev, last, consumed, &mut out) {
                    Some(cp) => {
                        consumed = cp;
                        seq = cp + 1;
                    }
                    None => break,
                },
                // 깨진 조각·시간 초과: 여기서 멈춘다. 다음 번에 다시 읽는다
                Ok(Some(_)) | Err(_) => {
                    out.invalid += 1;
                    break;
                }
            }
        }
        out.cursors.insert(dev, consumed);
    }
    out
}

/// 기기의 최신 체크포인트를 읽은 결과에 더한다. `consumed`보다 새롭고 `last` 이하일 때만. 적용한 seq를 돌려준다
fn apply_checkpoint(
    ws_dir: &Path,
    dev: &str,
    last: u64,
    consumed: u64,
    out: &mut LogRead,
) -> Option<u64> {
    let (seq, v) = match checkpoint::latest(ws_dir, dev) {
        Ok(Some(x)) => x,
        Ok(None) => return None,
        Err(_) => {
            out.invalid += 1;
            return None;
        }
    };
    if seq <= consumed || seq > last {
        return None;
    }
    match checkpoint::entries(dev, seq, &v) {
        Ok((entries, meta)) => {
            out.entries.extend(entries);
            out.meta.extend(meta);
            Some(seq)
        }
        Err(()) => {
            out.invalid += 1;
            None
        }
    }
}

/// 원격 일지 전체를 읽고 페이지별 head를 구한다. head = 다른 rev의 부모가 아닌 rev.
fn read_remote(ws_dir: &Path) -> Remote {
    let log = read_log(ws_dir, &BTreeMap::new(), None);
    let mut out = Remote {
        meta: meta::latest(log.meta),
        device_last: log.device_last,
        cursors: log.cursors,
        device_names: log.device_names,
        invalid: log.invalid,
        ..Remote::default()
    };
    // 페이지 id → (rev → 부모 목록)
    let mut by_page: BTreeMap<String, BTreeMap<String, Vec<String>>> = BTreeMap::new();
    for e in log.entries {
        by_page
            .entry(e.page_id)
            .or_default()
            .insert(e.rev, e.parents);
    }

    for (page_id, revs) in by_page {
        let referenced: BTreeSet<&str> = revs.values().flatten().map(String::as_str).collect();
        let mut list: Vec<Head> = revs
            .iter()
            .filter(|(rev, _)| !referenced.contains(rev.as_str()))
            .map(|(rev, parents)| Head {
                rev: rev.clone(),
                parents: parents.clone(),
            })
            .collect();
        if list.is_empty() {
            continue;
        }
        list.sort_by(|a, b| b.rev.cmp(&a.rev));
        out.heads.insert(page_id, list);
    }
    out
}

/// 처음 연결 계획: 방식과 페이지 수만 본다 (쓰지 않는다)
pub fn plan(ws: &Workspace) -> Result<FirstPlan> {
    let (_st, ws_dir) = connected(&ws.root)?;
    let remote = read_remote(&ws_dir);
    let local_count = local_pages(ws)?
        .values()
        .filter(|p| !is_unedited_template(p))
        .count() as u64;
    let remote_count = remote.heads.len() as u64;
    Ok(FirstPlan {
        mode: decide(local_count, remote_count),
        local_pages: local_count,
        remote_pages: remote_count,
    })
}

/// 원격 head 내용을 읽고 검사한다 (rev 해시는 `read_rev`가 맞춰 본다)
pub(super) fn read_head(
    ws_dir: &Path,
    page_id: &str,
    rev: &str,
    max_schema: u64,
) -> std::result::Result<RemotePage, ReadErr> {
    let env = match remote::read_rev(ws_dir, page_id, rev) {
        Ok(Some(env)) => env,
        _ => return Err(ReadErr::Invalid),
    };
    let tombstone = env.get("tombstone").and_then(Value::as_bool) == Some(true);
    let page = env.get("page").cloned().ok_or(ReadErr::Invalid)?;
    let id = validate_page(&page).map_err(|_| ReadErr::Invalid)?;
    if id != page_id {
        return Err(ReadErr::Invalid);
    }
    let page_schema = page
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let env_schema = env
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if page_schema.max(env_schema) > max_schema {
        return Err(ReadErr::Blocked);
    }
    Ok(RemotePage {
        page_id: page_id.to_owned(),
        rev: rev.to_owned(),
        hash: content_hash(&page),
        assets: env
            .get("assets")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
        device_id: env
            .get("deviceId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        parents: env
            .get("parents")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|p| remote::is_valid_rev(p))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        tombstone,
        page,
    })
}

/// 충돌 사본의 페이지 id: 원본 id와 원격 rev로 정한다. 다시 실행해도 같은 id가 나와 사본이 두 번 생기지 않는다.
pub(super) fn copy_id(page_id: &str, rev: &str) -> String {
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let digest = Sha256::digest(format!("conflict:{page_id}:{rev}").as_bytes());
    let mut out = String::with_capacity(26);
    let (mut acc, mut bits) = (0u32, 0u32);
    for byte in digest {
        acc = ((acc << 8) | u32::from(byte)) & 0xFFFF;
        bits += 8;
        while bits >= 5 && out.len() < 26 {
            bits -= 5;
            out.push(char::from(ALPHABET[((acc >> bits) & 31) as usize]));
        }
    }
    out
}

/// 원격 페이지를 새 id의 페이지로 바꾼다: 자산 경로 접두어와 제목 표기를 바꾼다
pub(super) fn copy_page(page: &Value, from: &str, to: &str, title_suffix: &str) -> Result<Value> {
    let text = serde_json::to_string(page)?.replace(
        &format!("{ASSETS_DIR}/{from}/"),
        &format!("{ASSETS_DIR}/{to}/"),
    );
    let mut copy: Value = serde_json::from_str(&text)?;
    let obj = copy
        .as_object_mut()
        .ok_or_else(|| invalid_data("페이지는 객체여야 해요"))?;
    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    obj.insert("id".to_owned(), json!(to));
    obj.insert("title".to_owned(), json!(format!("{title}{title_suffix}")));
    Ok(copy)
}

/// 자산 대응표대로 받는다. 키의 페이지 id는 `from`과 같아야 하고, 받은 경로는 `to`로 바꾼다.
/// 받지 못한 자산은 세기만 하고 페이지 쓰기는 막지 않는다. 다 받았으면(또는 이미 있으면) true.
/// 형식이 틀린 키는 다시 받아도 소용없으므로 false로 치지 않는다
pub(super) fn fetch_assets(
    ws_dir: &Path,
    root: &Path,
    map: &Map<String, Value>,
    from: &str,
    to: &str,
    tally: &mut AssetTally,
) -> bool {
    let prefix = format!("{ASSETS_DIR}/{from}/");
    let mut ok = true;
    for (key, sha) in map {
        let Some(name) = key.strip_prefix(&prefix) else {
            tally.invalid += 1;
            continue;
        };
        let target = format!("{ASSETS_DIR}/{to}/{name}");
        match assets::download(ws_dir, root, &target, sha.as_str().unwrap_or("")) {
            Ok(true) => tally.downloaded += 1,
            Ok(false) => {}
            Err(_) => {
                tally.invalid += 1;
                ok = false;
            }
        }
    }
    ok
}

/// 자산 받기 개수 (받은 것 · 받지 못한 것)
#[derive(Debug, Default)]
pub(super) struct AssetTally {
    pub downloaded: u64,
    pub invalid: u64,
}

/// 원격 페이지를 `new_id` 파일로 새로 쓴다. 같은 이름의 파일이 있으면 아무것도 하지 않고 None.
/// 썼으면 자산을 모두 받았는지를 돌려준다. `suffix`가 있으면 충돌 사본이다(id·자산 경로·제목을 바꾼다).
pub(super) fn write_remote(
    ws: &Workspace,
    ws_dir: &Path,
    rp: &RemotePage,
    new_id: &str,
    suffix: Option<&str>,
    tally: &mut AssetTally,
) -> Result<Option<bool>> {
    let root = ws.root.as_path();
    if fs::symlink_metadata(root.join(PAGES_DIR).join(format!("{new_id}.json"))).is_ok() {
        return Ok(None);
    }
    let page = match suffix {
        Some(s) => copy_page(&rp.page, &rp.page_id, new_id, s)?,
        None => rp.page.clone(),
    };
    let assets_ok = fetch_assets(ws_dir, root, &rp.assets, &rp.page_id, new_id, tally);
    ws.write_page(&page)?;
    Ok(Some(assets_ok))
}

/// 합치기 전 자동 백업 (기존 백업 코드 재사용). 경로를 돌려준다
fn backup_before_merge(root: &Path) -> Result<String> {
    let dir = root.join(storage::backup::AUTO_DIR);
    fs::create_dir_all(&dir)?;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = dir.join(format!("{MERGE_BACKUP_PREFIX}{millis}.zip"));
    storage::backup::create_backup(root, &dest, &now_iso())?;
    prune_merge_backups(&dir, MERGE_BACKUP_KEEP);
    Ok(dest.to_string_lossy().into_owned())
}

/// 합치기 백업을 최근 `keep`개만 남긴다. 이름의 밀리초가 클수록 최근이다. 지우지 못해도 합치기는 계속한다
fn prune_merge_backups(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut found: Vec<(u128, std::path::PathBuf)> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let ms = name
                .strip_prefix(MERGE_BACKUP_PREFIX)?
                .strip_suffix(".zip")?
                .parse::<u128>()
                .ok()?;
            Some((ms, e.path()))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in found.into_iter().skip(keep) {
        let _ = fs::remove_file(path);
    }
}

/// 로컬 페이지와 그 기준·자산을 지운다 (빈 템플릿 중복 제거, 휴지통을 거치지 않는다)
fn remove_local_page(root: &Path, sync: &mut LocalPages, id: &str) -> Result<()> {
    match fs::remove_file(root.join(PAGES_DIR).join(format!("{id}.json"))) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let dir = root.join(ASSETS_DIR).join(id);
    match fs::symlink_metadata(&dir) {
        Ok(m) if m.file_type().is_symlink() => fs::remove_file(&dir)?,
        Ok(m) if m.is_dir() => fs::remove_dir_all(&dir)?,
        _ => {}
    }
    sync.remove(id)
}

/// 로컬 자산 전부를 올린다. 대응표(로컬 키 → sha256)와 새로 올린 개수를 돌려준다
pub(super) fn upload_assets(
    ws_dir: &Path,
    root: &Path,
    page_id: &str,
) -> Result<(Map<String, Value>, u64)> {
    let mut map = Map::new();
    let mut created = 0;
    for key in assets::local_assets(root, page_id) {
        let (sha, is_new) = assets::upload(ws_dir, root, &key)?;
        if is_new {
            created += 1;
        }
        map.insert(key, json!(sha));
    }
    Ok((map, created))
}

/// 처음 맞추기 실행. 방식은 원격·로컬 상태로 정한다 (`plan`과 같은 규칙).
/// `max_schema`: 이 앱이 아는 페이지 스키마 상한. `conflict_suffix`: 충돌 사본 제목 뒤에 붙일 말(`{device}` = 원격 기기 이름).
pub fn run(ws: &Workspace, max_schema: u64, conflict_suffix: &str) -> Result<FirstResult> {
    if conflict_suffix.chars().count() > CONFLICT_SUFFIX_MAX {
        return Err(StorageError::new(
            "invalid_argument",
            "충돌 사본 표기가 너무 길어요",
        ));
    }
    let root = ws.root.as_path();
    let (mut st, ws_dir) = connected(root)?;
    let remote = read_remote(&ws_dir);
    let mut local = local_pages(ws)?;
    let mut sync = LocalPages::load(root)?;
    let mut result = FirstResult {
        invalid: remote.invalid,
        ..FirstResult::default()
    };

    let local_count = local.values().filter(|p| !is_unedited_template(p)).count() as u64;
    let mode = decide(local_count, remote.heads.len() as u64);
    if mode == Mode::Merge {
        result.backup = Some(backup_before_merge(root)?);
    }

    // 1. 원격 head 내용 읽기. 주 head를 못 읽으면 그 페이지는 건드리지 않는다 (올려 덮지 않게)
    let mut pages: BTreeMap<String, RemotePage> = BTreeMap::new();
    let mut extras: Vec<RemotePage> = Vec::new();
    let mut skip: BTreeSet<String> = BTreeSet::new();
    // 주 head가 영구 삭제 표시인 페이지 → 받지 않는다. 이 기기에 남아 있으면 그 뒤에 올린다(수정이 이긴다, §7.1)
    let mut tombs: BTreeMap<String, String> = BTreeMap::new();
    for (page_id, heads) in &remote.heads {
        for (i, head) in heads.iter().enumerate() {
            match read_head(&ws_dir, page_id, &head.rev, max_schema) {
                Ok(rp) if rp.tombstone => {
                    if i == 0 {
                        tombs.insert(page_id.clone(), rp.rev);
                    }
                }
                Ok(rp) if i == 0 => {
                    pages.insert(page_id.clone(), rp);
                }
                Ok(rp) => extras.push(rp),
                Err(e) => {
                    match e {
                        ReadErr::Blocked => result.blocked += 1,
                        ReadErr::Invalid => result.invalid += 1,
                    }
                    if i == 0 {
                        skip.insert(page_id.clone());
                        break;
                    }
                }
            }
        }
    }

    // 2. 빈 기본 템플릿 중복 제거: 원격에 같은 기본 키의 다른 페이지가 있고, 로컬 것을 고친 적이 없으면 지운다
    let mut remote_builtin: BTreeMap<&str, &str> = BTreeMap::new();
    for rp in pages.values() {
        if let Some(key) = builtin_key(&rp.page) {
            remote_builtin.entry(key).or_insert(rp.page_id.as_str());
        }
    }
    let removable: Vec<String> = local
        .iter()
        .filter(|(id, page)| {
            is_unedited_template(page)
                && !remote.heads.contains_key(id.as_str())
                && builtin_key(page)
                    .and_then(|k| remote_builtin.get(k))
                    .is_some()
        })
        .map(|(id, _)| id.clone())
        .collect();
    for id in removable {
        remove_local_page(root, &mut sync, &id)?;
        local.remove(&id);
        result.templates_removed += 1;
        result.removed.push(id);
    }

    // 3. 원격 내용을 로컬에 반영: 없으면 받기, 같으면 기준만 맞추고, 다르면 충돌 사본을 만든다
    let mut tally = AssetTally::default();
    for rp in pages.values() {
        if skip.contains(&rp.page_id) {
            continue;
        }
        let Some(lp) = local.get(&rp.page_id) else {
            let written = write_remote(ws, &ws_dir, rp, &rp.page_id, None, &mut tally)?;
            sync.set_base(&rp.page_id, Some(&rp.rev), &rp.hash, &rp.page)?;
            if let Some(assets_ok) = written {
                result.downloaded += 1;
                result.written.push(rp.page_id.clone());
                if !assets_ok {
                    sync.set_assets_from(&rp.page_id, Some(&rp.rev));
                }
            }
            continue;
        };
        let local_hash = content_hash(lp);
        let base = sync.get(&rp.page_id).cloned();
        if local_hash == rp.hash {
            result.same += 1;
            let assets_ok = fetch_assets(
                &ws_dir,
                root,
                &rp.assets,
                &rp.page_id,
                &rp.page_id,
                &mut tally,
            );
            sync.set_base(&rp.page_id, Some(&rp.rev), &rp.hash, &rp.page)?;
            if !assets_ok {
                sync.set_assets_from(&rp.page_id, Some(&rp.rev));
            }
        } else if base
            .as_ref()
            .is_some_and(|b| b.base_rev.as_deref() == Some(rp.rev.as_str()))
        {
            // 기준이 이미 이 rev다. 바뀐 쪽은 올리기 단계가 본다
        } else if base.as_ref().is_some_and(|b| b.base_hash == local_hash) {
            // 이 기기는 기준 이후 안 바뀌었고 원격만 나아갔다 → 받는다(덮기 전 버전 기록, SYNC-03).
            // 커서를 끝까지 옮기므로 여기서 받지 않으면 다음 동기화가 이 항목을 다시 보지 않는다
            ws.save_version(lp)?;
            let assets_ok = fetch_assets(
                &ws_dir,
                root,
                &rp.assets,
                &rp.page_id,
                &rp.page_id,
                &mut tally,
            );
            ws.write_page(&rp.page)?;
            sync.set_base(&rp.page_id, Some(&rp.rev), &rp.hash, &rp.page)?;
            if !assets_ok {
                sync.set_assets_from(&rp.page_id, Some(&rp.rev));
            }
            result.downloaded += 1;
            result.written.push(rp.page_id.clone());
        } else {
            let device = remote
                .device_names
                .get(&rp.device_id)
                .map_or("다른 기기", String::as_str);
            let suffix = conflict_suffix.replace(DEVICE_PLACEHOLDER, device);
            let id = copy_id(&rp.page_id, &rp.rev);
            if write_remote(ws, &ws_dir, rp, &id, Some(&suffix), &mut tally)?.is_some() {
                result.conflict_copies += 1;
                result.written.push(id.clone());
            }
            // 원본 id의 기준은 원격 rev다. 이 기기의 내용은 원본 파일에 그대로 두고 올리기 단계에서 원격 뒤에 붙인다
            sync.set_base(&rp.page_id, Some(&rp.rev), &rp.hash, &rp.page)?;
        }
    }
    // 같은 페이지의 다른 head(갈라진 원격 rev)도 충돌 사본으로 남긴다
    for rp in &extras {
        let Some(main) = pages.get(&rp.page_id) else {
            continue;
        };
        if main.hash == rp.hash {
            continue;
        }
        let device = remote
            .device_names
            .get(&rp.device_id)
            .map_or("다른 기기", String::as_str);
        let suffix = conflict_suffix.replace(DEVICE_PLACEHOLDER, device);
        let id = copy_id(&rp.page_id, &rp.rev);
        if write_remote(ws, &ws_dir, rp, &id, Some(&suffix), &mut tally)?.is_some() {
            result.conflict_copies += 1;
            result.written.push(id.clone());
        }
    }

    result.assets_downloaded += tally.downloaded;
    result.invalid += tally.invalid;

    // 4. 올리기: 이 기기에서 바뀐 페이지를 원격 head 뒤에 rev로 올린다
    let local = local_pages(ws)?;
    let device_id = st.device_id.clone();
    let mut pending: Vec<Upload> = Vec::new();
    for (id, page) in &local {
        if skip.contains(id) {
            continue;
        }
        let hash = content_hash(page);
        let base = sync.get(id).cloned();
        // 기준과 같으면 이 기기는 안 바뀐 것이다 (원격이 나아갔으면 다음 동기화의 받기가 본다)
        if base.as_ref().is_some_and(|b| b.base_hash == hash) {
            continue;
        }
        let parents: Vec<String> = match (pages.get(id), tombs.get(id)) {
            (Some(rp), _) if rp.hash == hash => {
                sync.set_base(id, Some(&rp.rev), &hash, page)?;
                continue;
            }
            (Some(rp), _) => vec![rp.rev.clone()],
            (None, Some(tomb)) => vec![tomb.clone()],
            (None, None) => base.and_then(|b| b.base_rev).into_iter().collect(),
        };
        pending.push(Upload {
            id: id.clone(),
            hash,
            page: page.clone(),
            parents,
            tombstone: false,
            rev: None,
            interim: false,
        });
    }

    let own_start = remote.device_last.get(&device_id).copied().unwrap_or(0);
    // 메타 (SYNC-08): 원격 값과 맞추고, 올릴 항목은 같은 일지 조각에 적는다
    let base = meta::read_base(root)?;
    let synced = meta::sync_files(ws, &base, &remote.meta, &device_id, st.clock, true)?;
    st.clock = synced.clock;
    let meta_items: Vec<Value> = synced
        .pushes
        .iter()
        .map(|(k, v, c)| meta::push_json(k, v, *c))
        .collect();
    let pushed = publish_with_meta(&ws_dir, root, &st, own_start, pending, meta_items)?;
    result.uploaded += pushed.revs.len() as u64;
    result.assets_uploaded += pushed.assets_uploaded;
    for (up, rev) in &pushed.revs {
        sync.set_base(&up.id, Some(rev), &up.hash, &up.page)?;
    }
    let own_last = pushed.own_last;
    let now = now_iso();

    // 5. 마무리: 기준 저장 → 연결 상태에 처음 맞추기 완료 표시
    sync.save()?;
    let mut cursors = remote.cursors.clone();
    cursors.insert(device_id.clone(), own_last);
    st.cursors = cursors.into_iter().collect();
    st.initialized = true;
    st.last_sync_at = Some(now);
    meta::write_base(root, &synced.base)?;
    state::write(root, &st)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::connect_with;
    use std::path::PathBuf;

    fn pid(n: u32) -> String {
        format!("01JD{n:022}")
    }

    fn page(
        id: &str,
        title: &str,
        builtin: Option<&str>,
        created: &str,
        updated: &str,
        schema: u64,
    ) -> Value {
        json!({
            "id": id,
            "kind": "page",
            "parentId": null,
            "title": title,
            "icon": null,
            "createdAt": created,
            "updatedAt": updated,
            "trashedAt": null,
            "template": builtin.map(|b| json!({"builtin": b})),
            "schemaVersion": schema,
            "content": {"type": "doc", "content": []},
        })
    }

    fn png() -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
        bytes.extend_from_slice(b"first-test-image");
        bytes
    }

    fn read_page(root: &Path, id: &str) -> Value {
        serde_json::from_slice(&fs::read(root.join("pages").join(format!("{id}.json"))).unwrap())
            .unwrap()
    }

    fn count_files(dir: &Path) -> usize {
        let Ok(entries) = fs::read_dir(dir) else {
            return 0;
        };
        entries
            .flatten()
            .map(|e| {
                if e.path().is_dir() {
                    count_files(&e.path())
                } else {
                    1
                }
            })
            .sum()
    }

    fn go(ws: &Workspace) -> FirstResult {
        run(ws, 11, " (충돌 사본 · {device})").unwrap()
    }

    /// A(업로더)와 B(빈 기기)를 같은 원격에 붙인다
    struct Env {
        _tmp: tempfile::TempDir,
        a: PathBuf,
        b: PathBuf,
        remote: PathBuf,
    }

    fn env() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b, remote) = (
            tmp.path().join("a"),
            tmp.path().join("b"),
            tmp.path().join("remote"),
        );
        fs::create_dir_all(&remote).unwrap();
        Workspace::open(a.clone()).unwrap();
        Workspace::open(b.clone()).unwrap();
        let st = connect_with(&a, &remote, "A", None).unwrap();
        connect_with(&b, &remote, "B", st.workspace_id.as_deref()).unwrap();
        Env {
            _tmp: tmp,
            a,
            b,
            remote,
        }
    }

    fn ws_dir(e: &Env) -> PathBuf {
        let st = state::read(&e.a).unwrap().unwrap();
        remote::workspace_dir(&e.remote, &st.workspace_id)
    }

    /// A가 P1(그림 포함)·P2·D_A(기본 템플릿, 고친 것)를 올리고, B는 빈 템플릿만 가진 상태로 받는다
    fn uploaded_and_downloaded() -> (Env, Workspace, Workspace, String) {
        let e = env();
        let wa = Workspace::open(e.a.clone()).unwrap();
        let (p1, p2, d_a) = (pid(1), pid(2), pid(3));
        let img = wa.write_asset(&p1, &png()).unwrap();
        let mut p1_page = page(
            &p1,
            "노트",
            None,
            "2026-12-01T00:00:00Z",
            "2026-12-01T00:00:00Z",
            11,
        );
        p1_page["content"] = json!({"src": img});
        wa.write_page(&p1_page).unwrap();
        wa.write_page(&page(
            &p2,
            "둘째",
            None,
            "2026-12-02T00:00:00Z",
            "2026-12-02T00:00:00Z",
            11,
        ))
        .unwrap();
        wa.write_page(&page(
            &d_a,
            "일일",
            Some("daily"),
            "2026-12-03T00:00:00Z",
            "2026-12-04T00:00:00Z",
            11,
        ))
        .unwrap();
        assert_eq!(plan(&wa).unwrap().mode, Mode::Upload);
        let up = go(&wa);
        assert_eq!(
            (up.uploaded, up.assets_uploaded, up.backup.clone()),
            (3, 1, None)
        );

        let wb = Workspace::open(e.b.clone()).unwrap();
        wb.write_page(&page(
            &pid(10),
            "빈 템플릿",
            Some("daily"),
            "2026-12-01T00:00:00Z",
            "2026-12-01T00:00:00Z",
            11,
        ))
        .unwrap();
        let p = plan(&wb).unwrap();
        assert_eq!(
            (p.mode, p.local_pages, p.remote_pages),
            (Mode::Download, 0, 3)
        );
        let down = go(&wb);
        assert_eq!(
            (
                down.downloaded,
                down.templates_removed,
                down.assets_downloaded
            ),
            (3, 1, 1)
        );
        // 화면이 다시 읽을 목록: 받은 페이지와 지운 템플릿
        let mut written = down.written.clone();
        written.sort();
        assert_eq!(written, vec![p1.clone(), p2.clone(), d_a.clone()]);
        assert_eq!(down.removed, vec![pid(10)]);
        (e, wa, wb, img)
    }

    #[test]
    fn upload_then_download_copies_pages_assets_and_removes_template() {
        let (e, _wa, _wb, img) = uploaded_and_downloaded();
        assert!(!e.b.join("pages").join(format!("{}.json", pid(10))).exists());
        for id in [pid(1), pid(2), pid(3)] {
            assert_eq!(read_page(&e.a, &id), read_page(&e.b, &id));
        }
        assert_eq!(
            fs::read(e.b.join(&img)).unwrap(),
            fs::read(e.a.join(&img)).unwrap()
        );
        assert_eq!(
            state::read(&e.b)
                .unwrap()
                .unwrap()
                .cursors
                .get(&state::read(&e.a).unwrap().unwrap().device_id),
            Some(&1)
        );
    }

    #[test]
    fn concurrent_edit_becomes_conflict_copy_and_rerun_is_idempotent() {
        let (e, wa, wb, img) = uploaded_and_downloaded();
        let p1 = pid(1);

        // A가 P1을 고쳐 올린다 (원격 head가 A의 새 rev)
        let mut a_p1 = read_page(&e.a, &p1);
        a_p1["title"] = json!("A 수정");
        a_p1["updatedAt"] = json!("2026-12-05T00:00:00Z");
        wa.write_page(&a_p1).unwrap();
        let ra = go(&wa);
        assert_eq!((ra.uploaded, ra.backup.is_some()), (1, true));

        // B는 기준 이후 P1을 다르게 고친 상태로 합친다
        let mut b_p1 = read_page(&e.b, &p1);
        b_p1["title"] = json!("B 수정");
        b_p1["updatedAt"] = json!("2026-12-05T01:00:00Z");
        wb.write_page(&b_p1).unwrap();
        let b_before = fs::read(e.b.join("pages").join(format!("{p1}.json"))).unwrap();
        let rb = go(&wb);
        assert_eq!((rb.conflict_copies, rb.uploaded), (1, 2));
        assert_eq!(
            fs::read(e.b.join("pages").join(format!("{p1}.json"))).unwrap(),
            b_before
        );

        // 사본: A의 내용, 제목 표기, 자산 경로가 사본 id로 바뀜
        let copy = fs::read_dir(e.b.join("pages"))
            .unwrap()
            .flatten()
            .map(|f| f.path())
            .find_map(|path| {
                let v: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
                let title = v["title"].as_str().unwrap_or("").to_owned();
                title.contains("충돌 사본").then_some(v)
            })
            .expect("충돌 사본");
        let copy_id = copy["id"].as_str().unwrap().to_owned();
        assert_eq!(copy["title"], "A 수정 (충돌 사본 · A)");
        let src = copy["content"]["src"].as_str().unwrap();
        assert!(src.starts_with(&format!("assets/{copy_id}/")));
        assert_eq!(
            fs::read(e.b.join(src)).unwrap(),
            fs::read(e.a.join(&img)).unwrap()
        );

        // 다시 실행해도 새 rev·일지·사본이 생기지 않는다
        let remote_before = (
            count_files(&ws_dir(&e).join("revs")),
            count_files(&ws_dir(&e).join("log")),
        );
        for ws in [&wa, &wb] {
            let again = go(ws);
            assert_eq!(
                (again.uploaded, again.conflict_copies, again.downloaded),
                // A: 충돌 사본 + B가 A rev 뒤에 올린 p1 (A는 기준 이후 안 고쳤으므로 받는다)
                (0, 0, if ws.root == e.a { 2 } else { 0 })
            );
        }
        assert_eq!(go(&wb).conflict_copies, 0);
        let remote_after = (
            count_files(&ws_dir(&e).join("revs")),
            count_files(&ws_dir(&e).join("log")),
        );
        assert_eq!(remote_before, remote_after);
    }

    #[test]
    fn schema_too_new_is_blocked_and_tampered_rev_is_invalid() {
        let e = env();
        let wa = Workspace::open(e.a.clone()).unwrap();
        wa.write_page(&page(&pid(1), "정상", None, "t", "t", 11))
            .unwrap();
        wa.write_page(&page(&pid(2), "깨짐", None, "t", "t", 11))
            .unwrap();
        wa.write_page(&page(&pid(9), "미래", None, "t", "t", 12))
            .unwrap();
        assert_eq!(run(&wa, 99, "").unwrap().uploaded, 3);

        // 원격 rev 하나를 깨뜨린다 (gzip이 아닌 내용)
        let rev_dir = ws_dir(&e).join("revs").join(pid(2));
        for f in fs::read_dir(&rev_dir).unwrap().flatten() {
            fs::write(f.path(), b"not gzip").unwrap();
        }

        let wc_dir = e._tmp.path().join("c");
        let wc = Workspace::open(wc_dir.clone()).unwrap();
        connect_with(
            &wc_dir,
            &e.remote,
            "C",
            state::read(&e.a)
                .unwrap()
                .map(|s| s.workspace_id)
                .as_deref(),
        )
        .unwrap();
        let res = go(&wc);
        assert_eq!((res.downloaded, res.blocked), (1, 1));
        assert!(res.invalid >= 1);
        assert!(
            wc_dir
                .join("pages")
                .join(format!("{}.json", pid(1)))
                .is_file()
        );
        assert!(
            !wc_dir
                .join("pages")
                .join(format!("{}.json", pid(2)))
                .exists()
        );
        assert!(
            !wc_dir
                .join("pages")
                .join(format!("{}.json", pid(9)))
                .exists()
        );
        assert!(state::read(&wc_dir).unwrap().unwrap().initialized);
    }

    #[test]
    fn merge_backups_keep_latest_three() {
        let tmp = tempfile::tempdir().unwrap();
        for ms in [100u64, 900, 300, 1000, 50] {
            fs::write(tmp.path().join(format!("CetusNote-sync-{ms}.zip")), b"z").unwrap();
        }
        fs::write(tmp.path().join("CetusNote-2026-12-01.zip"), b"daily").unwrap();
        prune_merge_backups(tmp.path(), 3);
        let mut left: Vec<String> = fs::read_dir(tmp.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(
            left,
            vec![
                "CetusNote-2026-12-01.zip",
                "CetusNote-sync-1000.zip",
                "CetusNote-sync-300.zip",
                "CetusNote-sync-900.zip",
            ]
        );
    }

    #[test]
    fn copy_id_is_stable_and_valid() {
        let id = copy_id(&pid(1), "01JD0000000000000000000002-abc123");
        assert!(is_valid_id(&id));
        assert_eq!(id, copy_id(&pid(1), "01JD0000000000000000000002-abc123"));
        assert_ne!(id, copy_id(&pid(1), "01JD0000000000000000000003-abc123"));
    }
}
