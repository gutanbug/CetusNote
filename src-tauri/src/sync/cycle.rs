//! 페이지 받기·올리기 한 번 (SYNC-03·SYNC-06, docs/product/sync.md §6.1·§7.1·§10).
//! 순서: 받기 → 중복 기본 템플릿 정리(§7.3) → 올리기.
//!
//! 판단 규칙 (페이지 하나, 기준 rev = B):
//! - 새 일지 항목 중 다른 항목의 부모가 아닌 rev가 머리(head)다. B이거나 B의 조상인 것은 뺀다.
//! - 머리가 하나이고 이 기기 내용과 같거나 이 기기가 고치지 않았으면 기준만 옮긴다 (올릴 것 없음).
//! - 머리 내용 해시가 모두 같고 이 기기 내용도 같으면 병합 rev 없이 가장 큰 rev를 기준으로 맞춘다.
//! - 그 밖에 여럿이 갈라졌으면 rev 이름 순으로 접고 이 기기 내용과 3-way 병합해 병합 rev 하나로 올린다.
//!   부모는 최대 2개(§4)이므로 머리가 셋 이상이면 중간 병합 rev를 사슬로 이어 올린다.
//!   자동 병합 검사에 걸리면 이전 방식(진 원격 rev를 충돌 사본으로)을 쓴다.
//! - 자동 병합 뒤에도 남는 충돌은 이 기기 값을 두고, 원격 내용을 충돌 사본으로 남기며 `pages.json`에 적는다.
//!
//! 아직 읽을 수 없는 rev(늦게 도착·해시 불일치·시간 초과)가 있으면 그 페이지를 건너뛰고,
//! 그 항목을 쓴 기기의 커서를 그 앞에 둬서 다음 번에 다시 읽는다. 같은 항목을 다시 읽어도 결과가 같다.

use super::checkpoint;
use super::conflict::{self, Snapshot};
use super::convert;
use super::first::{
    self, AssetTally, CONFLICT_SUFFIX_MAX, DEVICE_PLACEHOLDER, ENTRIES_PER_FRAGMENT, LogEntry,
    ReadErr, RemotePage,
};
use super::gc;
use super::merge::{Conflict, ConflictKind, Side, empty_like, merge_page};
use super::meta;
use super::pages::{LocalPages, content_hash};
use super::remote;
use super::state::{self, LocalState};
use crate::mcp::tools::now_iso;
use crate::storage::{PAGES_DIR, Result, StorageError, Workspace, is_valid_id, validate_page};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::path::Path;
use std::time::SystemTime;

/// 조상 찾기에서 따라가는 rev 수 상한. 넘으면 「모른다」(갈라진 것으로 본다 — 글을 잃지 않는 쪽)
const MAX_WALK: usize = 256;
/// 기준이 있는데 파일이 없는 페이지가 이보다 많고 절반을 넘으면 영구 삭제를 올리지 않는다
/// (워크스페이스 폴더가 잠깐 비어 보이는 경우에 원격을 지우지 않게)
const MASS_DELETE_MIN: usize = 20;

/// 「지금 동기화」 한 번의 결과 (SyncNowResult)
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleResult {
    /// 원격 내용으로 바꾼 페이지 수 (되살린 것 포함)
    pub downloaded: u64,
    /// 올린 rev 수 (영구 삭제 표시 제외)
    pub uploaded: u64,
    /// 원격의 영구 삭제를 적용해 지운 페이지 수
    pub deleted: u64,
    /// 이 기기에서 영구 삭제한 페이지를 원격에 알린 수
    pub tombstones_uploaded: u64,
    pub conflict_copies: u64,
    /// 자동 병합한 페이지 수 (남은 충돌 없음)
    pub merged: u64,
    /// 자동 병합 뒤에도 충돌이 남은 페이지 수 (이 기기 값을 남기고 원격 내용을 충돌 사본으로 뒀다)
    pub conflicts: u64,
    pub templates_removed: u64,
    /// 이 앱보다 새 스키마라 보류한 페이지 수 (§6.5)
    pub blocked: u64,
    /// 아직 읽지 못해 다음 번으로 미룬 페이지 수 (§10)
    pub held: u64,
    pub invalid: u64,
    pub assets_uploaded: u64,
    pub assets_downloaded: u64,
    /// 새로 쓰거나 바꾼 페이지 id — 화면이 읽어서 바깥 변경 경로로 반영한다
    pub written: Vec<String>,
    /// 지운 페이지 id
    pub removed: Vec<String>,
    /// 원격 메타로 workspace.json을 바꿔 썼는가 (설정·태그·즐겨찾기·빠른 메모·순서)
    pub meta_changed: bool,
    /// 원격 메타로 reminders.json을 바꿔 썼는가
    pub reminders_changed: bool,
    /// 이번 번에 GC를 돌렸을 때만 그 결과 (SYNC-08). 하루에 한 번 돈다
    pub gc: Option<gc::GcResult>,
}

/// 실행 설정. 테스트가 체크포인트 간격과 「지금」 시각을 바꾼다
#[derive(Debug, Clone, Copy)]
pub(super) struct Tuning {
    pub checkpoint_every: u64,
    pub now: SystemTime,
}

impl Default for Tuning {
    fn default() -> Self {
        Self {
            checkpoint_every: checkpoint::CHECKPOINT_EVERY,
            now: SystemTime::now(),
        }
    }
}

/// 올릴 rev 한 개
#[derive(Debug, Clone)]
pub struct Upload {
    pub id: String,
    /// 정규화 내용 해시 (기준에 적는다)
    pub hash: String,
    pub page: Value,
    pub parents: Vec<String>,
    /// 영구 삭제 표시. `page`는 지우기 직전 내용(기준본)이다
    pub tombstone: bool,
    /// 미리 정한 rev 이름 (병합 사슬의 중간 rev가 다음 rev의 부모로 쓴다). 없으면 올릴 때 정한다
    pub rev: Option<String>,
    /// 병합 사슬의 중간 rev. 기준·충돌 표시는 사슬의 마지막 rev에 적는다
    pub interim: bool,
}

/// `publish` 결과
pub struct Published {
    /// 올린 것과 그 rev 이름
    pub revs: Vec<(Upload, String)>,
    /// 이 기기 일지의 마지막 seq
    pub own_last: u64,
    pub assets_uploaded: u64,
}

/// rev들을 올린다: 자산 → rev → 일지 조각 → 기기 파일 (§4 쓰는 순서). 올린 것이 없으면 아무것도 쓰지 않는다
pub fn publish(
    ws_dir: &Path,
    root: &Path,
    st: &LocalState,
    own_start: u64,
    items: Vec<Upload>,
) -> Result<Published> {
    publish_with_meta(ws_dir, root, st, own_start, items, Vec::new())
}

/// `publish`에 메타 항목(`{kind:"meta"}`)을 더한다. 메타 항목은 페이지 항목과 같은 조각에 든다
pub fn publish_with_meta(
    ws_dir: &Path,
    root: &Path,
    st: &LocalState,
    own_start: u64,
    items: Vec<Upload>,
    meta_items: Vec<Value>,
) -> Result<Published> {
    let device_id = st.device_id.as_str();
    let now = now_iso();
    let mut entries: Vec<Value> = Vec::new();
    let mut out = Published {
        revs: Vec::new(),
        own_last: own_start,
        assets_uploaded: 0,
    };
    for up in items {
        let assets_map = if up.tombstone || up.interim {
            Map::new()
        } else {
            let (map, created) = first::upload_assets(ws_dir, root, &up.id)?;
            out.assets_uploaded += created;
            map
        };
        let rev = match &up.rev {
            Some(r) => r.clone(),
            None => first::new_rev(device_id)?,
        };
        let mut envelope = Map::new();
        envelope.insert("parents".to_owned(), json!(up.parents));
        envelope.insert("deviceId".to_owned(), json!(device_id));
        envelope.insert("at".to_owned(), json!(now));
        envelope.insert(
            "schemaVersion".to_owned(),
            json!(
                up.page
                    .get("schemaVersion")
                    .and_then(Value::as_u64)
                    .unwrap_or(0)
            ),
        );
        envelope.insert("minApp".to_owned(), json!(env!("CARGO_PKG_VERSION")));
        envelope.insert("assets".to_owned(), Value::Object(assets_map));
        envelope.insert("tombstone".to_owned(), json!(up.tombstone));
        remote::write_rev(ws_dir, &up.id, &rev, envelope, &up.page)?;
        entries.push(json!({"kind": "page", "pageId": up.id, "rev": rev, "parents": up.parents}));
        out.revs.push((up, rev));
    }
    entries.extend(meta_items);
    if entries.is_empty() {
        return Ok(out);
    }
    for chunk in entries.chunks(ENTRIES_PER_FRAGMENT) {
        out.own_last += 1;
        remote::write_log_fragment(
            ws_dir,
            device_id,
            out.own_last,
            &Value::Array(chunk.to_vec()),
        )?;
    }
    write_own_device(ws_dir, st, out.own_last, &now)?;
    Ok(out)
}

fn write_own_device(ws_dir: &Path, st: &LocalState, last: u64, now: &str) -> Result<()> {
    remote::write_device(
        ws_dir,
        &st.device_id,
        &remote::device_file(&st.device_id, &st.device_name, last, st.clock, Some(now)),
    )
}

/// 한 페이지의 rev 부모 관계 (새 일지 항목 + 필요할 때 원격 rev 봉투에서 읽는다)
struct Lineage<'a> {
    ws_dir: &'a Path,
    page_id: &'a str,
    known: BTreeMap<String, Vec<String>>,
}

impl Lineage<'_> {
    fn parents(&mut self, rev: &str) -> Option<Vec<String>> {
        if let Some(p) = self.known.get(rev) {
            return Some(p.clone());
        }
        let env = remote::read_rev(self.ws_dir, self.page_id, rev)
            .ok()
            .flatten()?;
        let parents: Vec<String> = env
            .get("parents")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|p| remote::is_valid_rev(p))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        self.known.insert(rev.to_owned(), parents.clone());
        Some(parents)
    }

    /// `anc`가 `desc`의 (진) 조상인가. 모르면 false
    fn is_ancestor(&mut self, anc: &str, desc: &str) -> bool {
        let mut queue: VecDeque<String> = VecDeque::from([desc.to_owned()]);
        let mut seen: BTreeSet<String> = BTreeSet::new();
        while let Some(rev) = queue.pop_front() {
            if seen.len() >= MAX_WALK {
                return false;
            }
            let Some(parents) = self.parents(&rev) else {
                continue;
            };
            for p in parents {
                if p == anc {
                    return true;
                }
                if seen.insert(p.clone()) {
                    queue.push_back(p);
                }
            }
        }
        false
    }
}

impl Lineage<'_> {
    /// `rev`와 그 모든 조상. MAX_WALK를 넘으면 None (모른다)
    fn ancestors(&mut self, rev: &str) -> Option<BTreeSet<String>> {
        let mut out: BTreeSet<String> = BTreeSet::from([rev.to_owned()]);
        let mut queue: VecDeque<String> = VecDeque::from([rev.to_owned()]);
        while let Some(r) = queue.pop_front() {
            for p in self.parents(&r).unwrap_or_default() {
                if out.len() >= MAX_WALK {
                    return None;
                }
                if out.insert(p.clone()) {
                    queue.push_back(p);
                }
            }
        }
        Some(out)
    }

    /// 주어진 rev들의 가장 가까운 공통 조상 (다른 공통 조상의 조상이 아닌 것 중 이름이 가장 큰 것).
    /// 공통 조상이 없으면 Ok(None), 알 수 없으면 Err
    fn common_ancestor(&mut self, revs: &[String]) -> std::result::Result<Option<String>, ()> {
        let mut common: Option<BTreeSet<String>> = None;
        for r in revs {
            let anc = self.ancestors(r).ok_or(())?;
            common = Some(match common {
                None => anc,
                Some(c) => c.intersection(&anc).cloned().collect(),
            });
        }
        let Some(common) = common else {
            return Ok(None);
        };
        let mut nearest: Option<String> = None;
        for c in &common {
            let dominated = common
                .iter()
                .any(|d| d != c && self.ancestors(d).is_some_and(|a| a.contains(c)));
            if !dominated {
                nearest = Some(c.clone());
            }
        }
        Ok(nearest)
    }
}

/// 이 기기의 페이지 파일 읽기. 없으면 None. 링크·깨진 파일·id가 다르면 오류(건드리지 않는다)
/// 후보 가운데 파일이 없고(GC로 지워짐) 다른 후보나 일지 항목의 조상인 rev를 고른다.
/// 조상이 아닌 없는 파일은 아직 도착하지 않은 것일 수 있어 그대로 둔다 (다음 번에 다시 본다)
fn drop_gone_ancestors(
    lineage: &mut Lineage,
    ws_dir: &Path,
    page_id: &str,
    cands: &[String],
    entries: &[LogEntry],
) -> Vec<String> {
    let others: Vec<String> = cands
        .iter()
        .cloned()
        .chain(entries.iter().map(|e| e.rev.clone()))
        .collect();
    let mut dropped = Vec::new();
    for c in cands {
        if !matches!(remote::read_rev(ws_dir, page_id, c), Ok(None)) {
            continue;
        }
        if others.iter().any(|o| o != c && lineage.is_ancestor(c, o)) {
            dropped.push(c.clone());
        }
    }
    dropped
}

fn read_local(root: &Path, id: &str) -> Result<Option<Value>> {
    let path = root.join(PAGES_DIR).join(format!("{id}.json"));
    if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(StorageError::new("symlink", "링크 파일은 읽지 않아요"));
    }
    let Some(page) = crate::storage::read_json_opt(&path)? else {
        return Ok(None);
    };
    if validate_page(&page)? != id {
        return Err(StorageError::new("invalid_page", "파일 이름과 id가 달라요"));
    }
    Ok(Some(page))
}

/// 이 기기의 페이지 id 목록 (`pages/<id>.json`, 링크·임시 파일 제외)
fn local_ids(root: &Path) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for e in fs::read_dir(root.join(PAGES_DIR))?.flatten() {
        if !e.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(id) = name.strip_suffix(".json").filter(|s| is_valid_id(s)) {
            out.push(id.to_owned());
        }
    }
    out.sort();
    Ok(out)
}

fn page_missing(root: &Path, id: &str) -> bool {
    matches!(
        fs::symlink_metadata(root.join(PAGES_DIR).join(format!("{id}.json"))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound
    )
}

/// 중복 기본 템플릿 중 지울 것 (§7.3). 휴지통에 없는 페이지를 `template.builtin` 키로 묶어,
/// 고친 것이 있으면 고치지 않은 것을 모두 지우고, 모두 그대로면 id가 가장 작은 것 하나만 남긴다.
/// 어느 기기에서 해도 같은 페이지가 남는다
fn duplicate_templates(pages: &[(String, Value)]) -> Vec<String> {
    let mut groups: BTreeMap<&str, Vec<(&str, bool)>> = BTreeMap::new();
    for (id, page) in pages {
        if page.get("trashedAt").is_some_and(|t| !t.is_null()) {
            continue;
        }
        if let Some(key) = first::builtin_key(page) {
            groups
                .entry(key)
                .or_default()
                .push((id.as_str(), first::is_unedited_template(page)));
        }
    }
    let mut out = Vec::new();
    for (_, mut group) in groups {
        if group.len() < 2 {
            continue;
        }
        group.sort();
        let any_edited = group.iter().any(|(_, unedited)| !unedited);
        let skip = usize::from(!any_edited);
        out.extend(
            group
                .iter()
                .filter(|(_, unedited)| *unedited)
                .skip(skip)
                .map(|(id, _)| (*id).to_owned()),
        );
    }
    out.sort();
    out
}

/// 순서 키: 수정이 삭제를 이기고, 나머지는 rev 이름 (§7.1)
fn rank(tombstone: bool, rev: &str) -> (bool, String) {
    (!tombstone, rev.to_owned())
}

/// 자동 병합 뒤 기준과 함께 적을 것 (올린 뒤에 pages.json에 반영한다)
#[derive(Default)]
struct Pending {
    conflicts: Vec<Conflict>,
    conflict_rev: Option<String>,
    assets_from: Option<String>,
    /// 충돌이 남았을 때의 스냅숏 (SYNC-07)
    snapshot: Option<Snapshot>,
}

struct Cycle<'a> {
    ws: &'a Workspace,
    device_id: String,
    root: &'a Path,
    ws_dir: &'a Path,
    max_schema: u64,
    conflict_suffix: &'a str,
    device_names: BTreeMap<String, String>,
    sync: LocalPages,
    result: CycleResult,
    tally: AssetTally,
    /// 기기 id → 커서를 이 값보다 앞으로 두지 않는다 (다시 읽을 항목)
    holds: BTreeMap<String, u64>,
    /// 이번에 올리지 않을 페이지 (보류·미룸)
    skip_push: BTreeSet<String>,
    /// 이 기기 쪽이 이겨서 병합 rev로 올릴 페이지 → 부모
    force: BTreeMap<String, Vec<String>>,
    /// 기본 템플릿을 받았는가 (중복 정리 계기)
    builtin_written: bool,
    /// 병합 rev를 올린 뒤 기준에 함께 적을 것
    pending: BTreeMap<String, Pending>,
    /// 머리가 셋 이상일 때 마지막 병합 rev 앞에 올릴 중간 rev들 (부모는 2개 이하, §4)
    chain: BTreeMap<String, Vec<Upload>>,
}

impl Cycle<'_> {
    fn hold(&mut self, entries: &[LogEntry]) {
        for e in entries {
            let cap = e.seq.saturating_sub(1);
            let slot = self.holds.entry(e.device.clone()).or_insert(cap);
            *slot = (*slot).min(cap);
        }
    }

    fn defer(&mut self, id: &str, entries: &[LogEntry]) {
        self.hold(entries);
        self.skip_push.insert(id.to_owned());
        self.result.held += 1;
    }

    fn suffix_for(&self, device_id: &str) -> String {
        let device = self
            .device_names
            .get(device_id)
            .map_or("다른 기기", String::as_str);
        self.conflict_suffix.replace(DEVICE_PLACEHOLDER, device)
    }

    /// 진 원격 rev를 충돌 사본 페이지로 남긴다 (이미 있으면 그대로)
    fn keep_copy(&mut self, rp: &RemotePage) -> Result<()> {
        let id = first::copy_id(&rp.page_id, &rp.rev);
        let suffix = self.suffix_for(&rp.device_id);
        if first::write_remote(
            self.ws,
            self.ws_dir,
            rp,
            &id,
            Some(&suffix),
            &mut self.tally,
        )?
        .is_some()
        {
            self.result.conflict_copies += 1;
            self.result.written.push(id);
        }
        Ok(())
    }

    /// 원격 내용으로 바꾼다. 지금 내용(`local`)은 먼저 버전 기록에 남긴다.
    /// 바로 앞에서 파일이 바뀌었으면(이 앱이 그사이 저장) 쓰지 않고 false
    fn replace_with(&mut self, rp: &RemotePage, local: Option<&Value>) -> Result<bool> {
        let now = read_local(self.root, &rp.page_id)?;
        if now.as_ref().map(content_hash) != local.map(content_hash) {
            return Ok(false);
        }
        if let Some(l) = local {
            self.ws.save_version(l)?;
        }
        let assets_ok = first::fetch_assets(
            self.ws_dir,
            self.root,
            &rp.assets,
            &rp.page_id,
            &rp.page_id,
            &mut self.tally,
        );
        self.ws.write_page(&rp.page)?;
        self.sync
            .set_base(&rp.page_id, Some(&rp.rev), &rp.hash, &rp.page)?;
        if !assets_ok {
            self.sync.set_assets_from(&rp.page_id, Some(&rp.rev));
        }
        self.result.downloaded += 1;
        self.result.written.push(rp.page_id.clone());
        if first::builtin_key(&rp.page).is_some() {
            self.builtin_written = true;
        }
        Ok(true)
    }

    /// 원격의 살아 있는 head들을 rev 이름 순으로 접고(§6.1) 이 기기 내용과 3-way 병합해 쓴다 (SYNC-06, §7).
    /// 병합 rev의 부모는 원격 head 전부 (+ 기준이 아직 head면 기준). 검사에 걸리면 false를 돌려주고 아무것도 쓰지 않는다
    #[allow(clippy::too_many_arguments)]
    fn merge_remote(
        &mut self,
        id: &str,
        entries: &[LogEntry],
        base_rev: Option<&str>,
        base_is_head: bool,
        read: &[(RemotePage, bool)],
        local: Option<&Value>,
        local_changed: bool,
    ) -> Result<bool> {
        let mut lineage = Lineage {
            ws_dir: self.ws_dir,
            page_id: id,
            known: entries
                .iter()
                .map(|e| (e.rev.clone(), e.parents.clone()))
                .collect(),
        };
        let mut revs: Vec<String> = read.iter().map(|(r, _)| r.rev.clone()).collect();
        revs.extend(base_rev.map(str::to_owned));
        // 공통 조상 내용: 그 rev를 읽고, 못 읽으면 기준본 사본, 그것도 없으면 빈 페이지
        let anc_rev = lineage.common_ancestor(&revs).unwrap_or(None);
        let anc_read = anc_rev
            .as_deref()
            .and_then(|r| first::read_head(self.ws_dir, id, r, self.max_schema).ok())
            .map(|rp| rp.page);
        // 기준 rev가 아직 head면 그 내용도 접기 입력이다 (이 기기가 쓴 것이 원격에 남아 있다)
        let base_head = match (base_is_head, base_rev) {
            (true, Some(b)) => match first::read_head(self.ws_dir, id, b, self.max_schema) {
                Ok(rp) => Some(rp),
                Err(_) => return Ok(false),
            },
            _ => None,
        };
        let mut live: Vec<&RemotePage> = read
            .iter()
            .map(|(r, _)| r)
            .chain(base_head.iter())
            .filter(|r| !r.tombstone)
            .collect();
        live.sort_by(|a, b| a.rev.cmp(&b.rev));
        let Some(first_live) = live.first() else {
            return Ok(false);
        };
        let anc = anc_read
            .or_else(|| self.sync.base_page(id))
            .unwrap_or_else(|| empty_like(&first_live.page));

        // 원격 head 접기 (§6.1): 머리 전부를 rev 이름 순으로 acc = merge(anc, acc, next). 삭제 표시는 내용이 없어 건너뛴다.
        // folded[j] = 앞쪽 j+1개를 접은 내용 (삭제 표시만 있으면 첫 머리의 내용)
        let mut seq: Vec<&RemotePage> = read
            .iter()
            .map(|(r, _)| r)
            .chain(base_head.iter())
            .collect();
        seq.sort_by(|a, b| a.rev.cmp(&b.rev));
        let mut conflicts: Vec<Conflict> = Vec::new();
        let mut folded: Vec<Value> = Vec::with_capacity(seq.len());
        let mut acc: Option<(Value, String)> = None;
        for h in &seq {
            if !h.tombstone {
                acc = Some(match acc.take() {
                    None => (h.page.clone(), h.device_id.clone()),
                    Some((a, dev)) => {
                        let Some(m) = merge_page(
                            &anc,
                            Side {
                                page: &a,
                                device: &dev,
                            },
                            Side {
                                page: &h.page,
                                device: &h.device_id,
                            },
                        ) else {
                            return Ok(false);
                        };
                        conflicts.extend(m.conflicts);
                        (m.page, h.device_id.clone())
                    }
                });
            }
            folded.push(
                acc.as_ref()
                    .map_or_else(|| seq[0].page.clone(), |(p, _)| p.clone()),
            );
        }
        let Some((acc_page, acc_dev)) = acc else {
            return Ok(false);
        };

        // 이 기기가 고쳤으면 기준과 3-way 병합, 아니면 원격 접은 내용을 그대로.
        // 「고쳤다」는 공통 조상(anc) 기준이다: 기준 M이 갈라진 옛 rev의 원격 쪽과 다른 조상을 쓰면
        // 이 기기 내용이 M과 같아도 조상과는 달라 병합에 들어가야 한다 (SYNC-07 fork)
        let local_moved = local.is_some_and(|l| content_hash(l) != content_hash(&anc));
        let content = match local {
            Some(l) if local_changed || local_moved => match merge_page(
                &anc,
                Side {
                    page: l,
                    device: &self.device_id,
                },
                Side {
                    page: &acc_page,
                    device: &acc_dev,
                },
            ) {
                Some(m) => {
                    conflicts.extend(m.conflicts);
                    m.page
                }
                // 자동 병합 검사에 걸렸다: 이 기기 페이지를 남기고 원격 내용은 사본으로 둔다 (페이지 전체 충돌)
                None => {
                    conflicts = vec![Conflict {
                        path: "page".to_owned(),
                        kind: ConflictKind::Page,
                    }];
                    l.clone()
                }
            },
            _ => acc_page.clone(),
        };

        // 쓰기 전 다시 읽기 확인: 그사이 바뀌었으면 미룬다
        if read_local(self.root, id)?.as_ref().map(content_hash) != local.map(content_hash) {
            self.defer(id, entries);
            return Ok(true);
        }
        let mut assets_from = None;
        for h in &live {
            if !first::fetch_assets(self.ws_dir, self.root, &h.assets, id, id, &mut self.tally) {
                assets_from = Some(h.rev.clone());
            }
        }
        if local.map(content_hash) != Some(content_hash(&content)) {
            if let Some(l) = local {
                self.ws.save_version(l)?;
            }
            self.ws.write_page(&content)?;
            self.result.written.push(id.to_owned());
        }

        // 남은 충돌: 원격 접은 내용을 충돌 사본으로 (id는 마지막 원격 rev로 정해 여러 기기에서도 같다)
        let conflict_rev = if conflicts.is_empty() {
            self.result.merged += 1;
            None
        } else {
            let last = live[live.len() - 1];
            let copy = RemotePage {
                page_id: id.to_owned(),
                rev: last.rev.clone(),
                hash: content_hash(&acc_page),
                page: acc_page.clone(),
                assets: last.assets.clone(),
                device_id: acc_dev.clone(),
                parents: Vec::new(),
                tombstone: false,
            };
            self.keep_copy(&copy)?;
            self.result.conflicts += 1;
            Some(last.rev.clone())
        };

        // 부모는 최대 2개(§4). 머리가 m개면 rev m-1개를 사슬로 잇는다: R1 = [s0, s1], Rj = [R(j-1), sj], 마지막이 병합 rev.
        // 중간 rev는 앞쪽 접은 내용을 담고, 미리 정한 이름으로 다음 rev가 부모로 가리킨다
        let m = seq.len();
        let mut interim: Vec<Upload> = Vec::new();
        let mut prev: Option<String> = None;
        for j in 1..m.saturating_sub(1) {
            let parents = match &prev {
                None => vec![seq[0].rev.clone(), seq[1].rev.clone()],
                Some(p) => vec![p.clone(), seq[j].rev.clone()],
            };
            let rev = first::new_rev(&self.device_id)?;
            let page = folded[j].clone();
            interim.push(Upload {
                id: id.to_owned(),
                hash: content_hash(&page),
                page,
                parents,
                tombstone: false,
                rev: Some(rev.clone()),
                interim: true,
            });
            prev = Some(rev);
        }
        let parents: Vec<String> = match prev {
            Some(p) => vec![p, seq[m - 1].rev.clone()],
            None => seq.iter().map(|r| r.rev.clone()).collect(),
        };
        self.force.insert(id.to_owned(), parents);
        self.chain.insert(id.to_owned(), interim);
        // 원격 쪽 기기: 머리 중 이 기기가 아닌 마지막 것 (이 기기의 아직 안 접힌 머리는 제외)
        let other_dev = seq
            .iter()
            .rev()
            .find(|h| !h.tombstone && h.device_id != self.device_id)
            .map_or_else(|| acc_dev.clone(), |h| h.device_id.clone());
        let snapshot = (!conflicts.is_empty()).then(|| Snapshot {
            ancestor: anc.clone(),
            theirs: acc_page.clone(),
            theirs_rev: live[live.len() - 1].rev.clone(),
            theirs_device: other_dev,
            picks: BTreeMap::new(),
            ours_hash: None,
        });
        self.pending.insert(
            id.to_owned(),
            Pending {
                conflicts,
                conflict_rev,
                assets_from,
                snapshot,
            },
        );
        Ok(true)
    }

    /// 원격 영구 삭제를 적용한다. 지금 내용은 먼저 버전 기록에 남긴다
    fn delete_with(&mut self, id: &str, local: &Value) -> Result<bool> {
        let now = read_local(self.root, id)?;
        if now.as_ref().map(content_hash) != Some(content_hash(local)) {
            return Ok(false);
        }
        self.ws.save_version(local)?;
        self.ws.remove_page_synced(id)?;
        self.sync.remove(id)?;
        self.result.deleted += 1;
        self.result.removed.push(id.to_owned());
        Ok(true)
    }

    /// 페이지 하나 받기 (§6.1)
    fn pull_page(&mut self, id: &str, entries: &[LogEntry], retry: Vec<String>) -> Result<()> {
        let base = self.sync.get(id).cloned();
        let base_rev = base.as_ref().and_then(|b| b.base_rev.clone());
        let mut lineage = Lineage {
            ws_dir: self.ws_dir,
            page_id: id,
            known: entries
                .iter()
                .map(|e| (e.rev.clone(), e.parents.clone()))
                .collect(),
        };
        let referenced: BTreeSet<&str> = entries
            .iter()
            .flat_map(|e| e.parents.iter().map(String::as_str))
            .collect();
        let mut cands: BTreeSet<String> = entries
            .iter()
            .filter(|e| !referenced.contains(e.rev.as_str()))
            .map(|e| e.rev.clone())
            .collect();
        cands.extend(retry.iter().cloned());

        // 기준과 같거나 기준의 조상인 것은 이미 반영했다
        let mut heads: Vec<(String, bool)> = Vec::new();
        for rev in cands {
            match base_rev.as_deref() {
                Some(b) if b == rev => {}
                Some(b) if lineage.is_ancestor(b, &rev) => heads.push((rev, true)),
                Some(b) if lineage.is_ancestor(&rev, b) => {}
                _ => heads.push((rev, false)),
            }
        }
        // GC로 파일이 지워진 옛 후보는 다른 후보·항목의 조상이면 건너뛴다 (무한 보류 방지, SYNC-08)
        let names: Vec<String> = heads.iter().map(|(r, _)| r.clone()).collect();
        let dropped = drop_gone_ancestors(&mut lineage, self.ws_dir, id, &names, entries);
        heads.retain(|(r, _)| !dropped.contains(r));
        if heads.is_empty() {
            if !retry.is_empty() {
                self.sync.set_blocked(id, &[])?;
            }
            return Ok(());
        }

        // 후보 내용 읽기. 하나라도 못 읽으면 이 페이지는 다음 번에 다시 본다
        // 새 스키마가 섞이면 후보 전부를 보류로 적어 두고 다음 번에 함께 다시 본다
        let all: Vec<String> = heads.iter().map(|(r, _)| r.clone()).collect();
        let mut read: Vec<(RemotePage, bool)> = Vec::new();
        for (rev, desc) in heads {
            match first::read_head(self.ws_dir, id, &rev, self.max_schema) {
                Ok(rp) => read.push((rp, desc)),
                Err(ReadErr::Blocked) => {
                    self.sync.set_blocked(id, &all)?;
                    self.skip_push.insert(id.to_owned());
                    self.result.blocked += 1;
                    return Ok(());
                }
                Err(ReadErr::Invalid) => {
                    self.defer(id, entries);
                    return Ok(());
                }
            }
        }
        if !retry.is_empty() {
            self.sync.set_blocked(id, &[])?;
        }

        let local = match read_local(self.root, id) {
            Ok(l) => l,
            Err(_) => {
                self.defer(id, entries);
                return Ok(());
            }
        };
        let local_hash = local.as_ref().map(content_hash);
        let local_changed = match (&base, &local_hash) {
            (Some(b), Some(h)) => b.base_rev.is_none() || &b.base_hash != h,
            (Some(_), None) => true,
            (None, Some(_)) => true,
            (None, None) => false,
        };

        let any_desc = read.iter().any(|(_, d)| *d);
        let winner_idx = read
            .iter()
            .enumerate()
            .filter(|(_, (_, d))| *d || !any_desc)
            .max_by_key(|(_, (rp, _))| rank(rp.tombstone, &rp.rev))
            .map(|(i, _)| i)
            .unwrap_or(0);
        let best_rank = rank(read[winner_idx].0.tombstone, &read[winner_idx].0.rev);
        // 원격이 모두 기준과 갈라져 있으면 기준(이 기기 쪽)도 후보다
        let base_wins = !any_desc
            && base_rev
                .as_deref()
                .is_some_and(|b| rank(local.is_none(), b) > best_rank);

        // 살아 있는 원격 head가 여럿이거나, 이 기기와 갈라졌으면 병합한다 (SYNC-06). 검사에 걸리면 아래 이전 방식
        let any_live = read.iter().any(|(r, _)| !r.tombstone);
        let base_is_head = base_rev.is_some() && !any_desc;
        let heads_n = read.len() + usize::from(base_is_head);
        // 머리가 여럿이어도 내용 해시가 모두 같고 이 기기 내용도 같으면 병합 rev 없이 가장 큰 rev로 맞춘다 (올릴 것 없음)
        let one_content = !read.iter().any(|(r, _)| r.tombstone)
            && read.iter().all(|(r, _)| r.hash == read[0].0.hash)
            && (!base_is_head || base.as_ref().is_some_and(|b| b.base_hash == read[0].0.hash));
        if one_content && local_hash.as_deref() == Some(read[0].0.hash.as_str()) {
            let top = read
                .iter()
                .map(|(r, _)| r)
                .max_by(|a, b| a.rev.cmp(&b.rev))
                .expect("heads are non-empty here");
            // 기준 rev가 가장 크면 바꿀 것이 없다
            if !base_is_head || base_rev.as_deref().is_none_or(|b| b < top.rev.as_str()) {
                let assets_ok = first::fetch_assets(
                    self.ws_dir,
                    self.root,
                    &top.assets,
                    id,
                    id,
                    &mut self.tally,
                );
                self.sync
                    .set_base(id, Some(&top.rev), &top.hash, &top.page)?;
                if !assets_ok {
                    self.sync.set_assets_from(id, Some(&top.rev));
                }
            }
            return Ok(());
        }
        let single_hash = &read[winner_idx].0.hash;
        let needs_merge = (heads_n > 1 && !one_content)
            || (local.is_some() && local_changed && local_hash.as_ref() != Some(single_hash));
        if any_live
            && needs_merge
            && self.merge_remote(
                id,
                entries,
                base_rev.as_deref(),
                base_is_head,
                &read,
                local.as_ref(),
                local_changed,
            )?
        {
            return Ok(());
        }

        // 진 원격 rev(삭제 표시 제외)는 충돌 사본으로
        let winner_hash = read[winner_idx].0.hash.clone();
        let losers: Vec<usize> = (0..read.len())
            .filter(|&i| base_wins || i != winner_idx)
            .filter(|&i| !read[i].0.tombstone)
            .filter(|&i| base_wins || read[i].0.hash != winner_hash)
            .filter(|&i| Some(&read[i].0.hash) != local_hash.as_ref())
            .collect();
        for i in losers {
            let rp = &read[i].0;
            // 빌려 쓰는 동안 self를 바꾸므로 필요한 값만 꺼내 둔다
            let copy = RemotePage {
                page_id: rp.page_id.clone(),
                rev: rp.rev.clone(),
                hash: rp.hash.clone(),
                page: rp.page.clone(),
                assets: rp.assets.clone(),
                device_id: rp.device_id.clone(),
                parents: rp.parents.clone(),
                tombstone: false,
            };
            self.keep_copy(&copy)?;
        }

        if base_wins {
            let b = base_rev.clone().unwrap_or_default();
            match &local {
                // 이 기기 내용으로 원격 head를 하나로 모은다
                Some(_) => {
                    self.force
                        .insert(id.to_owned(), vec![b, read[winner_idx].0.rev.clone()]);
                }
                // 이 기기도 원격도 지웠다
                None => self.sync.remove(id)?,
            }
            return Ok(());
        }

        let w = read.swap_remove(winner_idx).0;
        if w.tombstone {
            match &local {
                None => self.sync.remove(id)?,
                Some(l) if !local_changed => {
                    if !self.delete_with(id, l)? {
                        self.defer(id, entries);
                    }
                }
                // 이 기기에서 고친 것이 이긴다: 기준을 삭제 rev로 두고 그 뒤에 올린다 (§7.1 되살리기)
                Some(_) => {
                    self.sync.set_base(id, Some(&w.rev), &w.hash, &w.page)?;
                    self.force.insert(id.to_owned(), vec![w.rev.clone()]);
                }
            }
            return Ok(());
        }
        match &local {
            None => {
                if !self.replace_with(&w, None)? {
                    self.defer(id, entries);
                }
            }
            Some(_) if local_hash.as_deref() == Some(w.hash.as_str()) => {
                let assets_ok =
                    first::fetch_assets(self.ws_dir, self.root, &w.assets, id, id, &mut self.tally);
                self.sync.set_base(id, Some(&w.rev), &w.hash, &w.page)?;
                if !assets_ok {
                    self.sync.set_assets_from(id, Some(&w.rev));
                }
            }
            Some(l) if !local_changed => {
                if !self.replace_with(&w, Some(l))? {
                    self.defer(id, entries);
                }
            }
            // 갈라짐: 이 기기 내용은 그대로 두고 원격 내용을 충돌 사본으로. 기준은 원격 rev → 올리기가 그 뒤에 붙인다
            Some(_) => {
                self.keep_copy(&w)?;
                self.sync.set_base(id, Some(&w.rev), &w.hash, &w.page)?;
                // 기준 파일 상태가 이 기기 파일과 같게 적혔으므로 크기·시각 비교로 건너뛰지 않게 한다
                self.force.insert(id.to_owned(), vec![w.rev.clone()]);
            }
        }
        Ok(())
    }
}

/// 「지금 동기화」: 받기 → 중복 기본 템플릿 정리 → 올리기. 처음 맞추기(SYNC-02)를 끝낸 뒤에만 한다
pub fn run(ws: &Workspace, max_schema: u64, conflict_suffix: &str) -> Result<CycleResult> {
    let result = run_tuned(ws, max_schema, conflict_suffix, &Tuning::default())?;
    // 성공한 주기 뒤 암호화 변환을 한 걸음 한다. 실패해도 주기 결과는 그대로이고 다음 주기에 다시 한다
    if let Ok((st, ws_dir)) = first::connected(&ws.root) {
        if let Err(e) = convert::step(
            &ws_dir,
            &st.workspace_id,
            &st.device_id,
            convert::STEP_BUDGET,
        ) {
            eprintln!("암호화 변환을 하지 못했어요: {}", e.code);
        }
    }
    Ok(result)
}

pub(super) fn run_tuned(
    ws: &Workspace,
    max_schema: u64,
    conflict_suffix: &str,
    tuning: &Tuning,
) -> Result<CycleResult> {
    if conflict_suffix.chars().count() > CONFLICT_SUFFIX_MAX {
        return Err(StorageError::new(
            "invalid_argument",
            "충돌 사본 표기가 너무 길어요",
        ));
    }
    let root = ws.root.as_path();
    let (mut st, ws_dir) = first::connected(root)?;
    // 암호화가 켜졌거나 끄는 중이면 키를 먼저 얻는다. 없으면 아무것도 쓰기 전에 멈춘다 (sync_key_required)
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    if !st.initialized {
        return Err(StorageError::new(
            "sync_not_initialized",
            "처음 맞추기를 먼저 해야 해요",
        ));
    }
    // 제거됐던 기기가 돌아왔다: 새 기기 id로 처음 맞추기부터 다시 한다 (SYNC-08 결정 3).
    // 화면은 sync_not_initialized를 받으면 처음 연결의 「합치기」 확인 흐름을 보인다
    if remote::removed_ids(&ws_dir).contains(&st.device_id) {
        st.device_id = super::new_id()?;
        st.initialized = false;
        st.cursors.clear();
        // 새 id의 일지 폴더와 기기 파일을 연결할 때처럼 먼저 만든다. 없으면 다음 동기화가 실패한다
        let now = now_iso();
        remote::create_log_dir(&ws_dir, &st.device_id)?;
        remote::write_device(
            &ws_dir,
            &st.device_id,
            &remote::device_file(&st.device_id, &st.device_name, 0, 0, Some(&now)),
        )?;
        state::write(root, &st)?;
        return Err(StorageError::new(
            "sync_not_initialized",
            "처음 맞추기를 먼저 해야 해요",
        ));
    }
    if !fs::symlink_metadata(root.join(PAGES_DIR)).is_ok_and(|m| m.is_dir()) {
        return Err(StorageError::new("not_found", "페이지 폴더가 없어요"));
    }

    let log = first::read_log(&ws_dir, &st.cursors, Some(&st.device_id));
    let mut cy = Cycle {
        ws,
        device_id: st.device_id.clone(),
        pending: BTreeMap::new(),
        chain: BTreeMap::new(),
        root,
        ws_dir: &ws_dir,
        max_schema,
        conflict_suffix,
        device_names: log.device_names.clone(),
        sync: LocalPages::load(root)?,
        result: CycleResult {
            invalid: log.invalid,
            ..CycleResult::default()
        },
        tally: AssetTally::default(),
        holds: BTreeMap::new(),
        skip_push: BTreeSet::new(),
        force: BTreeMap::new(),
        builtin_written: false,
    };

    // 충돌이 남은 페이지는 받기·올리기 모두 건너뛴다 (SYNC-07)
    cy.skip_push.extend(cy.sync.conflicted_ids());

    // 1. 받기: 새 일지 항목을 페이지별로 모으고, 보류 중인 rev도 다시 본다
    let mut by_page: BTreeMap<String, Vec<LogEntry>> = BTreeMap::new();
    for e in log.entries {
        by_page.entry(e.page_id.clone()).or_default().push(e);
    }
    let mut retry: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for id in cy.sync.ids() {
        let revs = cy
            .sync
            .get(&id)
            .map(|e| e.blocked.clone())
            .unwrap_or_default();
        if !revs.is_empty() {
            by_page.entry(id.clone()).or_default();
            retry.insert(id, revs);
        }
    }
    for (id, entries) in &by_page {
        if cy.skip_push.contains(id) {
            // 충돌이 남은 페이지: 받지 않고 항목은 다음 번에 다시 본다
            cy.hold(entries);
            continue;
        }
        cy.pull_page(id, entries, retry.remove(id).unwrap_or_default())?;
    }

    // 1-2. 지난번에 받지 못한 그림·첨부를 다시 받는다. 받은 것이 있으면 화면이 그 페이지를 다시 그리게 한다
    for (id, rev) in cy.sync.assets_pending() {
        if cy.skip_push.contains(&id) || page_missing(root, &id) {
            continue;
        }
        let Ok(rp) = first::read_head(&ws_dir, &id, &rev, max_schema) else {
            continue;
        };
        // 다시 못 받은 것은 처음 받을 때 이미 셌으므로 「손상」으로 다시 세지 않는다
        let mut again = AssetTally::default();
        if first::fetch_assets(&ws_dir, root, &rp.assets, &id, &id, &mut again) {
            cy.sync.set_assets_from(&id, None);
        }
        if again.downloaded > 0 {
            cy.tally.downloaded += again.downloaded;
            cy.result.written.push(id);
        }
    }

    // 1-3. 메타 받기 → 맞추기 (SYNC-08 §7.3). 바뀐 파일만 다시 쓰고, 올릴 키는 아래 일지 조각에 같이 적는다
    let remote_meta = meta::latest(log.meta);
    let base = meta::read_base(root)?;
    let synced = meta::sync_files(ws, &base, &remote_meta, &st.device_id, st.clock, false)?;
    cy.result.meta_changed = synced.workspace_changed;
    cy.result.reminders_changed = synced.reminders_changed;
    st.clock = synced.clock;
    let meta_items: Vec<Value> = synced
        .pushes
        .iter()
        .map(|(k, v, c)| meta::push_json(k, v, *c))
        .collect();
    let meta_base = synced.base;

    // 2. 이 기기에서 바뀐 페이지 (크기·수정 시각이 기준과 같으면 읽지 않는다)
    let mut changed: BTreeMap<String, (Value, String)> = BTreeMap::new();
    let mut builtin_changed = false;
    for id in local_ids(root)? {
        if cy.skip_push.contains(&id) || cy.sync.get(&id).is_some_and(|e| !e.blocked.is_empty()) {
            continue;
        }
        let forced = cy.force.contains_key(&id);
        if !forced && cy.sync.file_unchanged(&id) {
            continue;
        }
        let Ok(Some(page)) = read_local(root, &id) else {
            continue;
        };
        let hash = content_hash(&page);
        if !forced
            && cy
                .sync
                .get(&id)
                .is_some_and(|b| b.base_rev.is_some() && b.base_hash == hash)
        {
            cy.sync.touch(&id);
            continue;
        }
        if first::builtin_key(&page).is_some() {
            builtin_changed = true;
        }
        changed.insert(id, (page, hash));
    }

    // 3. 중복 기본 템플릿 정리 (§7.3): 기본 템플릿을 받았거나 올릴 때만 전체를 본다
    if cy.builtin_written || builtin_changed {
        let all: Vec<(String, Value)> = local_ids(root)?
            .into_iter()
            .filter_map(|id| read_local(root, &id).ok().flatten().map(|p| (id, p)))
            .collect();
        for id in duplicate_templates(&all) {
            if cy.skip_push.contains(&id) {
                continue;
            }
            ws.remove_page_synced(&id)?;
            changed.remove(&id);
            cy.force.remove(&id);
            cy.chain.remove(&id);
            cy.result.written.retain(|w| w != &id);
            cy.result.templates_removed += 1;
            cy.result.removed.push(id.clone());
            if cy.sync.get(&id).is_some_and(|e| e.base_rev.is_none()) {
                cy.sync.remove(&id)?;
            }
        }
    }

    // 4. 올릴 것: 바뀐 페이지 + 이 기기에서 지운 페이지(영구 삭제 표시)
    let mut uploads: Vec<Upload> = Vec::new();
    for (id, (page, hash)) in changed {
        let parents = match cy.force.get(&id) {
            Some(p) => p.clone(),
            None => cy
                .sync
                .get(&id)
                .and_then(|b| b.base_rev.clone())
                .into_iter()
                .collect(),
        };
        if let Some(interim) = cy.chain.remove(&id) {
            uploads.extend(interim);
        }
        uploads.push(Upload {
            id,
            hash,
            page,
            parents,
            tombstone: false,
            rev: None,
            interim: false,
        });
    }
    let gone: Vec<String> = cy
        .sync
        .ids()
        .into_iter()
        .filter(|id| !cy.skip_push.contains(id))
        .filter(|id| {
            cy.sync
                .get(id)
                .is_some_and(|e| e.base_rev.is_some() && e.blocked.is_empty())
        })
        .filter(|id| page_missing(root, id))
        .collect();
    let total = cy.sync.ids().len();
    if gone.len() > MASS_DELETE_MIN && gone.len() * 2 > total {
        // 폴더가 잠깐 비어 보이는 것일 수 있다. 원격을 지우지 않고 다음 번에 다시 본다
        cy.result.held += gone.len() as u64;
    } else {
        for id in gone {
            let entry = cy.sync.get(&id).cloned();
            let Some(page) = cy.sync.base_page(&id) else {
                cy.sync.remove(&id)?;
                continue;
            };
            let Some(entry) = entry else { continue };
            uploads.push(Upload {
                id,
                hash: entry.base_hash,
                page,
                parents: entry.base_rev.into_iter().collect(),
                tombstone: true,
                rev: None,
                interim: false,
            });
        }
    }

    let own_start = log
        .device_last
        .get(&st.device_id)
        .copied()
        .unwrap_or(0)
        .max(st.cursors.get(&st.device_id).copied().unwrap_or(0));
    let pushed = publish_with_meta(&ws_dir, root, &st, own_start, uploads, meta_items)?;
    // 체크포인트는 기기 파일을 쓴 뒤에 (lastSeq가 체크포인트 seq 이상이 되도록). 실패해도 동기화는 끝낸다
    if let Err(e) = checkpoint::write_if_due(
        &ws_dir,
        &st.device_id,
        own_start,
        pushed.own_last,
        tuning.checkpoint_every,
    ) {
        eprintln!("체크포인트를 쓰지 못했어요: {}", e.code);
    }
    cy.result.assets_uploaded += pushed.assets_uploaded;
    for (up, rev) in &pushed.revs {
        if up.tombstone {
            cy.sync.remove(&up.id)?;
            cy.result.tombstones_uploaded += 1;
        } else if up.interim {
            cy.result.uploaded += 1;
        } else {
            cy.sync.set_base(&up.id, Some(rev), &up.hash, &up.page)?;
            cy.result.uploaded += 1;
            if let Some(p) = cy.pending.remove(&up.id) {
                cy.sync.set_conflicts(&up.id, p.conflicts, p.conflict_rev);
                match p.snapshot {
                    Some(s) => conflict::write_snapshot(root, &up.id, &s)?,
                    None => conflict::clear_snapshot(root, &up.id)?,
                }
                if let Some(r) = p.assets_from {
                    cy.sync.set_assets_from(&up.id, Some(&r));
                }
            }
        }
    }

    // 5. 마무리: 기준 저장 → 커서(미룬 항목 앞까지) → 기기 파일의 마지막으로 본 시각
    cy.sync.save()?;
    let now = now_iso();
    if pushed.revs.is_empty() {
        // 올린 것이 없어도 「마지막으로 본 시각」은 갱신한다. 실패해도 받기 결과는 그대로 둔다
        let _ = write_own_device(&ws_dir, &st, pushed.own_last, &now);
    }
    let mut cursors = log.cursors;
    for (dev, cap) in &cy.holds {
        if let Some(c) = cursors.get_mut(dev) {
            *c = (*c).min(*cap);
        }
    }
    cursors.insert(st.device_id.clone(), pushed.own_last);
    st.cursors = cursors;
    st.last_sync_at = Some(now);
    // 6. GC: 받기가 끝난 뒤, 하루에 한 번 (SYNC-08). 실패하면 다음 번에 다시 한다
    let mut gc_result = None;
    if gc::due(st.last_gc_at.as_deref(), tuning.now)
        && let Ok(r) = gc::run(root, &ws_dir, tuning.now)
    {
        st.last_gc_at = Some(gc::stamp(tuning.now));
        gc_result = Some(r);
    }
    meta::write_base(root, &meta_base)?;
    state::write(root, &st)?;

    let mut result = cy.result;
    result.gc = gc_result;
    result.assets_downloaded += cy.tally.downloaded;
    result.invalid += cy.tally.invalid;
    result.written.sort();
    result.written.dedup();
    result.removed.sort();
    result.removed.dedup();
    Ok(result)
}

#[cfg(test)]
pub(in crate::sync) mod tests {
    use super::*;
    use crate::sync::connect_with;
    use std::path::PathBuf;

    pub(in crate::sync) const SUFFIX: &str = " (충돌 사본 · {device})";

    pub(in crate::sync) fn pid(n: u32) -> String {
        format!("01JD{n:022}")
    }

    pub(in crate::sync) fn page(
        id: &str,
        title: &str,
        builtin: Option<&str>,
        created: &str,
        updated: &str,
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
            "schemaVersion": 11,
            "content": {"type": "doc", "content": []},
        })
    }

    pub(in crate::sync) fn note(id: &str, title: &str) -> Value {
        page(
            id,
            title,
            None,
            "2026-12-01T00:00:00Z",
            "2026-12-01T00:00:00Z",
        )
    }

    pub(in crate::sync) fn title(root: &Path, id: &str) -> Option<String> {
        read_local(root, id)
            .unwrap()
            .map(|p| p["title"].as_str().unwrap().to_owned())
    }

    /// 이 번 실행의 결과. GC 결과(`gc`)는 따로 보므로 비운다
    pub(in crate::sync) fn now(ws: &Workspace) -> CycleResult {
        let mut r = run(ws, 11, SUFFIX).unwrap();
        r.gc = None;
        r
    }

    /// 같은 원격에 붙은 두 기기 A·B. A가 `pages`를 올리고 B가 받은 상태로 시작한다
    pub(in crate::sync) struct Env {
        pub(in crate::sync) _tmp: tempfile::TempDir,
        pub(in crate::sync) a: Workspace,
        pub(in crate::sync) b: Workspace,
        pub(in crate::sync) ws_dir: PathBuf,
    }

    pub(in crate::sync) fn env(pages: &[Value]) -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let (ra, rb, remote) = (
            tmp.path().join("a"),
            tmp.path().join("b"),
            tmp.path().join("remote"),
        );
        fs::create_dir_all(&remote).unwrap();
        let a = Workspace::open(ra.clone()).unwrap();
        let b = Workspace::open(rb.clone()).unwrap();
        let st = connect_with(&ra, &remote, "A", None).unwrap();
        connect_with(&rb, &remote, "B", st.workspace_id.as_deref()).unwrap();
        for p in pages {
            a.write_page(p).unwrap();
        }
        first::run(&a, 11, SUFFIX).unwrap();
        first::run(&b, 11, SUFFIX).unwrap();
        let ws_dir = remote::workspace_dir(&remote, st.workspace_id.as_deref().unwrap());
        Env {
            _tmp: tmp,
            a,
            b,
            ws_dir,
        }
    }

    pub(in crate::sync) fn edit(ws: &Workspace, id: &str, new_title: &str) {
        let mut p = read_local(&ws.root, id).unwrap().unwrap();
        p["title"] = json!(new_title);
        p["updatedAt"] = json!("2026-12-09T00:00:00Z");
        ws.write_page(&p).unwrap();
    }

    fn rev_files(ws_dir: &Path, id: &str) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = fs::read_dir(ws_dir.join("revs").join(id))
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .collect();
        out.sort();
        out
    }

    #[test]
    fn nothing_to_do_is_quiet_and_needs_first_connect() {
        let e = env(&[note(&pid(1), "가")]);
        let r = now(&e.a);
        assert_eq!(r, CycleResult::default());
        assert_eq!(now(&e.b), CycleResult::default());

        // 처음 맞추기 전에는 하지 않는다
        let tmp = tempfile::tempdir().unwrap();
        let c = Workspace::open(tmp.path().join("c")).unwrap();
        fs::create_dir_all(tmp.path().join("r")).unwrap();
        connect_with(&c.root, &tmp.path().join("r"), "C", None).unwrap();
        assert_eq!(
            run(&c, 11, SUFFIX).unwrap_err().code,
            "sync_not_initialized"
        );
    }

    #[test]
    fn edit_on_one_device_is_received_with_history_snapshot() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        edit(&e.a, &id, "고침");
        let up = now(&e.a);
        assert_eq!((up.uploaded, up.downloaded), (1, 0));

        let down = now(&e.b);
        assert_eq!(
            (down.downloaded, down.uploaded, down.conflict_copies),
            (1, 0, 0)
        );
        assert_eq!(down.written, vec![id.clone()]);
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("고침"));
        // 덮기 전 내용이 버전 기록에 남는다
        let versions = e.b.list_versions(&id).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(
            e.b.read_version(&id, &versions[0].id).unwrap()["title"],
            "처음"
        );

        // 다시 해도 아무 일이 없다 (받은 것을 다시 올리지 않는다)
        assert_eq!(now(&e.b), CycleResult::default());
        assert_eq!(now(&e.a), CycleResult::default());
        assert_eq!(rev_files(&e.ws_dir, &id).len(), 2);
    }

    #[test]
    fn diverged_edit_keeps_both_and_converges() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        edit(&e.a, &id, "A가 고침");
        edit(&e.b, &id, "B가 고침");
        assert_eq!(now(&e.a).uploaded, 1);

        // B: 이 기기 내용은 그대로, A 내용은 충돌 사본. B 내용은 A rev 뒤에 올린다
        let rb = now(&e.b);
        assert_eq!((rb.conflict_copies, rb.downloaded), (1, 0));
        assert_eq!(rb.uploaded, 2, "원본과 충돌 사본을 올린다");
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("B가 고침"));
        let copy = rb.written.iter().find(|w| **w != id).unwrap().clone();
        assert_eq!(
            title(&e.b.root, &copy).as_deref(),
            Some("A가 고침 (충돌 사본 · A)")
        );

        // A: B의 rev가 A의 rev 뒤에 붙었으므로 그대로 받는다. 사본도 받는다
        let ra = now(&e.a);
        assert_eq!((ra.downloaded, ra.conflict_copies, ra.uploaded), (2, 0, 0));
        assert_eq!(title(&e.a.root, &id).as_deref(), Some("B가 고침"));
        assert_eq!(
            title(&e.a.root, &copy).as_deref(),
            Some("A가 고침 (충돌 사본 · A)")
        );
        assert_eq!(now(&e.a), CycleResult::default());
        assert_eq!(now(&e.b), CycleResult::default());
    }

    #[test]
    fn permanent_delete_is_sent_and_applied() {
        let (keep, gone) = (pid(1), pid(2));
        let e = env(&[note(&keep, "남김"), note(&gone, "지움")]);
        e.a.remove_page_synced(&gone).unwrap();
        let ra = now(&e.a);
        assert_eq!((ra.tombstones_uploaded, ra.uploaded), (1, 0));

        let rb = now(&e.b);
        assert_eq!((rb.deleted, rb.removed.clone()), (1, vec![gone.clone()]));
        assert!(page_missing(&e.b.root, &gone));
        assert_eq!(e.b.list_versions(&gone).unwrap().len(), 1, "지우기 전 내용");
        assert_eq!(title(&e.b.root, &keep).as_deref(), Some("남김"));
        assert_eq!(now(&e.b), CycleResult::default());
        assert_eq!(now(&e.a), CycleResult::default());
    }

    #[test]
    fn edit_wins_over_permanent_delete() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        e.a.remove_page_synced(&id).unwrap();
        edit(&e.b, &id, "B가 고침");
        assert_eq!(now(&e.a).tombstones_uploaded, 1);

        // B: 고친 쪽이 이긴다 → 지우지 않고 삭제 rev 뒤에 올린다
        let rb = now(&e.b);
        assert_eq!((rb.deleted, rb.uploaded), (0, 1));
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("B가 고침"));

        // A: 되살아난다
        let ra = now(&e.a);
        assert_eq!(ra.downloaded, 1);
        assert_eq!(title(&e.a.root, &id).as_deref(), Some("B가 고침"));
    }

    #[test]
    fn delete_racing_remote_edit_resurrects_page() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        edit(&e.a, &id, "A가 고침");
        now(&e.a);
        // B는 받기 전에 지웠다 → 원격 수정이 이긴다(되살림). 영구 삭제는 올리지 않는다
        e.b.remove_page_synced(&id).unwrap();
        let rb = now(&e.b);
        assert_eq!((rb.downloaded, rb.tombstones_uploaded), (1, 0));
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("A가 고침"));
    }

    #[test]
    fn missing_rev_is_held_and_retried() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        edit(&e.a, &id, "고침");
        now(&e.a);
        // 클라우드가 일지를 먼저 옮기고 rev는 아직 안 옮긴 상황
        let newest = rev_files(&e.ws_dir, &id).pop().unwrap();
        let parked = e.ws_dir.join("parked.gz");
        fs::rename(&newest, &parked).unwrap();
        let held = now(&e.b);
        assert_eq!((held.held, held.downloaded), (1, 0));
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("처음"));
        // 그사이 B에서 고친 것도 올리지 않는다 (다음에 받은 뒤 판단)
        let again = now(&e.b);
        assert_eq!(again.held, 1);

        fs::rename(&parked, &newest).unwrap();
        let got = now(&e.b);
        assert_eq!((got.held, got.downloaded), (0, 1));
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("고침"));
    }

    #[test]
    fn newer_schema_is_blocked_until_app_knows_it() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        let mut p = read_local(&e.a.root, &id).unwrap().unwrap();
        p["title"] = json!("새 앱");
        p["schemaVersion"] = json!(12);
        e.a.write_page(&p).unwrap();
        assert_eq!(run(&e.a, 12, SUFFIX).unwrap().uploaded, 1);

        edit(&e.b, &id, "B 고침");
        let rb = now(&e.b);
        assert_eq!((rb.blocked, rb.uploaded, rb.downloaded), (1, 0, 0));
        assert_eq!(now(&e.b).blocked, 1, "다시 해도 보류");
        // 앱이 새 스키마를 알게 되면 보류를 풀고 보통 규칙으로 맞춘다 (B도 고쳤으므로 갈라짐)
        let later = run(&e.b, 12, SUFFIX).unwrap();
        assert_eq!((later.blocked, later.conflict_copies), (0, 1));
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("B 고침"));
        assert!(
            LocalPages::load(&e.b.root)
                .unwrap()
                .get(&id)
                .unwrap()
                .blocked
                .is_empty()
        );
    }

    #[test]
    fn seeded_template_duplicates_collapse_to_one() {
        let e = env(&[note(&pid(1), "노트")]);
        // 처음 맞추기 뒤 두 기기가 각자 기본 템플릿을 넣었다
        let (ta, tb) = (pid(30), pid(20));
        let t = |id: &str| {
            page(
                id,
                "주간",
                Some("weekly"),
                "2026-12-05T00:00:00Z",
                "2026-12-05T00:00:00Z",
            )
        };
        e.a.write_page(&t(&ta)).unwrap();
        e.b.write_page(&t(&tb)).unwrap();
        assert_eq!(now(&e.a).uploaded, 1);

        // B: A 것(30)을 받고, 둘 다 고치지 않았으므로 id가 작은 B 것(20)을 남긴다.
        // A 것은 이미 올라갔으므로 영구 삭제를 알린다
        let rb = now(&e.b);
        assert_eq!(rb.templates_removed, 1);
        assert_eq!(rb.removed, vec![ta.clone()]);
        assert!(!rb.written.contains(&ta));
        assert_eq!((rb.uploaded, rb.tombstones_uploaded), (1, 1));
        assert!(page_missing(&e.b.root, &ta));

        // A: 삭제를 받고 B 것을 받는다 → 둘 다 하나만 남는다
        let ra = now(&e.a);
        assert_eq!((ra.deleted, ra.downloaded), (1, 1));
        assert!(page_missing(&e.a.root, &ta));
        assert!(!page_missing(&e.a.root, &tb));
        assert_eq!(now(&e.a), CycleResult::default());
        assert_eq!(now(&e.b), CycleResult::default());
    }

    #[test]
    fn missing_asset_is_retried_on_next_sync() {
        let id = pid(1);
        let e = env(&[note(&id, "그림")]);
        let png = {
            let mut b = b"\x89PNG\r\n\x1a\n".to_vec();
            b.extend_from_slice(b"cycle-asset");
            b
        };
        let src = e.a.write_asset(&id, &png).unwrap();
        let mut p = read_local(&e.a.root, &id).unwrap().unwrap();
        p["content"] = json!({"src": src});
        e.a.write_page(&p).unwrap();
        assert_eq!(now(&e.a).assets_uploaded, 1);

        // 원격 자산이 아직 도착하지 않았다: 페이지는 받고 자산은 나중에
        let remote_asset = fs::read_dir(e.ws_dir.join("assets"))
            .unwrap()
            .flatten()
            .map(|f| f.path())
            .find(|p| p.extension().is_some_and(|x| x == "png"))
            .unwrap();
        let parked = e.ws_dir.join("parked.png");
        fs::rename(&remote_asset, &parked).unwrap();
        let first = now(&e.b);
        assert_eq!((first.downloaded, first.assets_downloaded), (1, 0));
        assert!(!e.b.root.join(&src).exists());
        let pending = LocalPages::load(&e.b.root).unwrap().assets_pending();
        assert_eq!(pending.len(), 1);

        // 아직 없으면 조용히 기다린다 (손상으로 다시 세지 않는다)
        let wait = now(&e.b);
        assert_eq!((wait.invalid, wait.assets_downloaded), (0, 0));

        fs::rename(&parked, &remote_asset).unwrap();
        let got = now(&e.b);
        assert_eq!(got.assets_downloaded, 1);
        assert_eq!(got.written, vec![id.clone()], "화면이 다시 그리게 한다");
        assert_eq!(fs::read(e.b.root.join(&src)).unwrap(), png);
        assert!(
            LocalPages::load(&e.b.root)
                .unwrap()
                .assets_pending()
                .is_empty()
        );
        assert_eq!(now(&e.b), CycleResult::default());
    }

    #[test]
    fn duplicate_template_rule() {
        let t = |id: u32, updated: &str| {
            (
                pid(id),
                page(
                    &pid(id),
                    "t",
                    Some("daily"),
                    "2026-12-01T00:00:00Z",
                    updated,
                ),
            )
        };
        let same = "2026-12-01T00:00:00Z";
        // 모두 그대로 → 가장 작은 id만 남긴다
        assert_eq!(
            duplicate_templates(&[t(3, same), t(1, same), t(2, same)]),
            vec![pid(2), pid(3)]
        );
        // 고친 것이 있으면 고치지 않은 것만 지운다
        assert_eq!(
            duplicate_templates(&[t(1, same), t(2, "2026-12-02T00:00:00Z")]),
            vec![pid(1)]
        );
        // 휴지통·다른 키·하나뿐인 키는 건드리지 않는다
        let mut trashed = t(4, same);
        trashed.1["trashedAt"] = json!("2026-12-03T00:00:00Z");
        assert!(duplicate_templates(&[t(1, same), trashed]).is_empty());
    }

    #[test]
    fn concurrent_remote_heads_pick_one_and_copy_the_other() {
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        // A와 B가 서로 모르고 고쳐 올렸다 (B는 받기 전에 올린 것처럼 일지를 직접 쓴다)
        edit(&e.a, &id, "A");
        now(&e.a);
        let base = LocalPages::load(&e.b.root)
            .unwrap()
            .get(&id)
            .unwrap()
            .clone();
        let st_b = state::read(&e.b.root).unwrap().unwrap();
        let mut pb = read_local(&e.b.root, &id).unwrap().unwrap();
        pb["title"] = json!("B");
        let pushed = publish(
            &e.ws_dir,
            &e.b.root,
            &st_b,
            st_b.cursors[&st_b.device_id],
            vec![Upload {
                id: id.clone(),
                hash: content_hash(&pb),
                page: pb,
                parents: base.base_rev.into_iter().collect(),
                tombstone: false,
                rev: None,
                interim: false,
            }],
        )
        .unwrap();
        let b_rev = pushed.revs[0].1.clone();

        // A는 자기 rev(RA)와 B의 rev가 갈라진 것을 본다. 내용은 B 것(이 기기가 안 고쳤으니 접은 원격 내용)을 쓰고,
        // 두 head를 부모로 하는 병합 rev를 올려 원격 head를 하나로 모은다
        let ra_rev = LocalPages::load(&e.a.root)
            .unwrap()
            .get(&id)
            .unwrap()
            .base_rev
            .clone()
            .unwrap();
        let ra = now(&e.a);
        // 제목을 A와 B가 각각 고쳤으므로 충돌: 이 기기(A) 값을 남기고 원격(B) 내용을 사본으로 둔다
        assert_eq!((ra.conflict_copies, ra.conflicts), (1, 1));
        assert_eq!(ra.uploaded, 2, "병합 rev와 충돌 사본");
        assert_eq!(title(&e.a.root, &id).as_deref(), Some("A"));
        let merged = LocalPages::load(&e.a.root)
            .unwrap()
            .get(&id)
            .unwrap()
            .base_rev
            .clone()
            .unwrap();
        let env = remote::read_rev(&e.ws_dir, &id, &merged).unwrap().unwrap();
        let mut parents: Vec<&str> = env["parents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap())
            .collect();
        parents.sort();
        let mut want = vec![b_rev.as_str(), ra_rev.as_str()];
        want.sort();
        assert_eq!(parents, want);
        now(&e.b);
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("A"));
        assert_eq!(now(&e.a), CycleResult::default());
        assert_eq!(now(&e.b), CycleResult::default());
    }

    /// 본문 문단 하나짜리 페이지 (병합 테스트용)
    pub(in crate::sync) fn para_page(id: &str, text: &str) -> Value {
        let mut p = note(id, "t");
        p["content"] = json!({"type": "doc", "content": [
            {"type": "paragraph", "attrs": {"bid": "p1"}, "content": [{"type": "text", "text": text}]}
        ]});
        p
    }

    pub(in crate::sync) fn set_text(ws: &Workspace, id: &str, text: &str) {
        let mut p = read_local(&ws.root, id).unwrap().unwrap();
        p["content"]["content"][0]["content"][0]["text"] = json!(text);
        p["updatedAt"] = json!("2026-12-09T00:00:00Z");
        ws.write_page(&p).unwrap();
    }

    pub(in crate::sync) fn text_of(root: &Path, id: &str) -> String {
        read_local(root, id).unwrap().unwrap()["content"]["content"][0]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    pub(in crate::sync) fn base_of(root: &Path, id: &str) -> String {
        LocalPages::load(root)
            .unwrap()
            .get(id)
            .unwrap()
            .base_rev
            .clone()
            .unwrap()
    }

    #[test]
    fn disjoint_text_edits_in_one_paragraph_merge_without_copy() {
        let id = pid(1);
        let e = env(&[para_page(&id, "abcdef")]);
        set_text(&e.a, &id, "1abcdef");
        assert_eq!(now(&e.a).uploaded, 1);
        set_text(&e.b, &id, "abcdef2");
        let rb = now(&e.b);
        assert_eq!(
            (rb.merged, rb.conflicts, rb.conflict_copies, rb.uploaded),
            (1, 0, 0, 1)
        );
        assert_eq!(text_of(&e.b.root, &id), "1abcdef2");
        now(&e.a);
        assert_eq!(text_of(&e.a.root, &id), "1abcdef2");
        assert_eq!(now(&e.a), CycleResult::default());
        assert_eq!(now(&e.b), CycleResult::default());
        assert!(
            LocalPages::load(&e.b.root)
                .unwrap()
                .get(&id)
                .unwrap()
                .conflicts
                .is_empty()
        );
    }

    #[test]
    fn same_range_text_edit_keeps_ours_and_records_conflict() {
        let id = pid(1);
        let e = env(&[para_page(&id, "abcdef")]);
        set_text(&e.a, &id, "abXYZef");
        now(&e.a);
        let ra = base_of(&e.a.root, &id);
        set_text(&e.b, &id, "abQQQef");
        let rb = now(&e.b);
        assert_eq!((rb.merged, rb.conflicts, rb.conflict_copies), (0, 1, 1));
        assert_eq!(text_of(&e.b.root, &id), "abQQQef", "이 기기 값을 남긴다");
        let copy = first::copy_id(&id, &ra);
        assert_eq!(text_of(&e.b.root, &copy), "abXYZef");
        let entry = LocalPages::load(&e.b.root)
            .unwrap()
            .get(&id)
            .unwrap()
            .clone();
        assert_eq!(entry.conflicts.len(), 1);
        assert_eq!(entry.conflict_rev.as_deref(), Some(ra.as_str()));

        now(&e.a);
        assert_eq!(text_of(&e.a.root, &id), "abQQQef");
        assert_eq!(text_of(&e.a.root, &copy), "abXYZef");
        assert_eq!(now(&e.a), CycleResult::default());
        assert_eq!(now(&e.b), CycleResult::default());
    }

    /// 기준 rev를 이 기기 기준으로 적고, 그 rev로 올린 것처럼 일지에 쓴다 (처음 맞춘 뒤 동시에 갈라진 상황을 만든다)
    fn publish_edit(ws: &Workspace, ws_dir: &Path, base: &str, page: Value) -> String {
        let st = state::read(&ws.root).unwrap().unwrap();
        let id = page["id"].as_str().unwrap().to_owned();
        let hash = content_hash(&page);
        ws.write_page(&page).unwrap();
        let pushed = publish(
            ws_dir,
            &ws.root,
            &st,
            st.cursors[&st.device_id],
            vec![Upload {
                id: id.clone(),
                hash: hash.clone(),
                page: page.clone(),
                parents: vec![base.to_owned()],
                tombstone: false,
                rev: None,
                interim: false,
            }],
        )
        .unwrap();
        let rev = pushed.revs[0].1.clone();
        // run과 같게 이 기기의 일지 커서를 올려 둔다 (안 그러면 다음 올리기가 같은 조각 번호를 쓴다)
        let mut st = st;
        st.cursors.insert(st.device_id.clone(), pushed.own_last);
        state::write(&ws.root, &st).unwrap();
        let mut pages = LocalPages::load(&ws.root).unwrap();
        pages.set_base(&id, Some(&rev), &hash, &page).unwrap();
        pages.save().unwrap();
        rev
    }

    #[test]
    fn three_devices_diverged_fold_to_one_head() {
        let id = pid(1);
        let tmp = tempfile::tempdir().unwrap();
        let (ra, rb, rc, remote) = (
            tmp.path().join("a"),
            tmp.path().join("b"),
            tmp.path().join("c"),
            tmp.path().join("remote"),
        );
        fs::create_dir_all(&remote).unwrap();
        let a = Workspace::open(ra.clone()).unwrap();
        let b = Workspace::open(rb.clone()).unwrap();
        let c = Workspace::open(rc.clone()).unwrap();
        let st = connect_with(&ra, &remote, "A", None).unwrap();
        let wsid = st.workspace_id.as_deref();
        connect_with(&rb, &remote, "B", wsid).unwrap();
        connect_with(&rc, &remote, "C", wsid).unwrap();
        a.write_page(&para_page(&id, "abcdef")).unwrap();
        first::run(&a, 11, SUFFIX).unwrap();
        first::run(&b, 11, SUFFIX).unwrap();
        first::run(&c, 11, SUFFIX).unwrap();
        let ws_dir = remote::workspace_dir(&remote, wsid.unwrap());
        let r0 = base_of(&a.root, &id);

        // 세 기기가 같은 기준(r0)에서 서로 다른 곳을 고쳐 동시에 올렸다
        let mut pa = read_local(&a.root, &id).unwrap().unwrap();
        pa["title"] = json!("A제목");
        publish_edit(&a, &ws_dir, &r0, pa);
        let mut pb = para_page(&id, "1abcdef");
        pb["updatedAt"] = json!("2026-12-09T00:00:00Z");
        publish_edit(&b, &ws_dir, &r0, pb);
        let mut pc = para_page(&id, "abcdef2");
        pc["updatedAt"] = json!("2026-12-09T00:00:00Z");
        publish_edit(&c, &ws_dir, &r0, pc);

        // A가 먼저 접는다: 세 head 전부가 부모가 된 병합 rev 하나
        let r1 = now(&a);
        assert_eq!((r1.merged, r1.conflicts, r1.conflict_copies), (1, 0, 0));
        now(&b);
        now(&c);
        for _ in 0..2 {
            now(&a);
            now(&b);
            now(&c);
        }
        for ws in [&a, &b, &c] {
            assert_eq!(title(&ws.root, &id).as_deref(), Some("A제목"));
            assert_eq!(text_of(&ws.root, &id), "1abcdef2");
        }
        let head = base_of(&a.root, &id);
        assert_eq!(base_of(&b.root, &id), head);
        assert_eq!(base_of(&c.root, &id), head);
        assert_eq!(now(&a), CycleResult::default());
        assert_eq!(now(&b), CycleResult::default());
        assert_eq!(now(&c), CycleResult::default());
    }

    #[test]
    fn same_content_heads_adopt_the_max_rev_without_uploading() {
        // 두 기기가 같은 내용을 따로 적었다: 병합 rev를 또 만들지 않고 큰 rev로 기준을 맞춘다
        let id = pid(1);
        let e = env(&[note(&id, "처음")]);
        edit(&e.a, &id, "같음");
        edit(&e.b, &id, "같음");
        let ra = now(&e.a);
        let rb = now(&e.b);
        assert_eq!(
            (ra.uploaded, rb.uploaded),
            (1, 0),
            "B는 A의 rev를 받아 맞춘다"
        );
        let head = base_of(&e.a.root, &id);
        assert_eq!(base_of(&e.b.root, &id), head);
        for ws in [&e.a, &e.b] {
            assert_eq!(now(ws), CycleResult::default());
        }
        assert_eq!(base_of(&e.a.root, &id), head);
        assert_eq!(base_of(&e.b.root, &id), head);
    }

    #[test]
    fn bidless_list_item_merges_and_title_conflict_copies() {
        // bid 없는 목록 항목도 id를 채워 병합한다. 여기서 남는 충돌은 제목뿐이라 충돌 사본(이 기기 내용 유지)이 생긴다
        let id = pid(1);
        let mut base = note(&id, "처음");
        base["content"] = json!({"type": "doc", "content": [
            {"type": "bulletList", "attrs": {"bid": "l1"}, "content": [
                {"type": "listItem", "content": [
                    {"type": "paragraph", "attrs": {"bid": "p1"}, "content": [{"type": "text", "text": "x"}]}
                ]}
            ]}
        ]});
        let e = env(&[base]);
        edit(&e.a, &id, "A가 고침");
        assert_eq!(now(&e.a).uploaded, 1);
        edit(&e.b, &id, "B가 고침");
        let rb = now(&e.b);
        assert_eq!((rb.merged, rb.conflicts, rb.conflict_copies), (0, 1, 1));
        assert_eq!(title(&e.b.root, &id).as_deref(), Some("B가 고침"));
        assert_eq!(rb.uploaded, 2, "병합 rev(이 기기 내용)와 충돌 사본");
        assert!(
            !LocalPages::load(&e.b.root)
                .unwrap()
                .get(&id)
                .unwrap()
                .conflicts
                .is_empty()
        );
    }
}

#[cfg(test)]
mod skip_tests {
    use super::*;

    /// 파일이 GC로 지워진 조상 rev는 건너뛰고(후보가 다른 항목의 조상), 아직 도착하지 않은 rev는 남긴다
    #[test]
    fn missing_ancestor_is_skipped_but_unknown_rev_is_deferred() {
        let tmp = tempfile::tempdir().unwrap();
        let ws_dir = tmp.path();
        let page = "01JG0000000000000000000002";
        let dev = "01JF0000000000000000000001";
        let rev = |n: u32| format!("{dev}-{n:06}");
        // r2만 파일이 있고 r1은 없다. r2는 r1을 부모로 가진다
        let mut e = Map::new();
        e.insert("parents".to_owned(), json!([rev(1)]));
        e.insert("deviceId".to_owned(), json!(dev));
        e.insert("at".to_owned(), json!("2027-01-01T00:00:00.000Z"));
        e.insert("schemaVersion".to_owned(), json!(11));
        e.insert("minApp".to_owned(), json!("0.1.0"));
        e.insert("assets".to_owned(), json!({}));
        e.insert("tombstone".to_owned(), json!(false));
        remote::write_rev(ws_dir, page, &rev(2), e, &json!({"id": page, "title": "t"})).unwrap();

        let entries = vec![LogEntry {
            device: dev.to_owned(),
            seq: 3,
            page_id: page.to_owned(),
            rev: rev(3),
            parents: vec![rev(2)],
        }];
        let mut lineage = Lineage {
            ws_dir,
            page_id: page,
            known: entries
                .iter()
                .map(|x| (x.rev.clone(), x.parents.clone()))
                .collect(),
        };
        let dropped = drop_gone_ancestors(&mut lineage, ws_dir, page, &[rev(1)], &entries);
        assert_eq!(dropped, vec![rev(1)]);

        // 어디에도 조상으로 보이지 않는 없는 rev는 보류 (다음 번에 다시 본다)
        let dropped = drop_gone_ancestors(&mut lineage, ws_dir, page, &[rev(9)], &entries);
        assert!(dropped.is_empty());
    }
}
