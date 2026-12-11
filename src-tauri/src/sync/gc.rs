//! 원격 폴더 정리 (SYNC-08, docs/product/sync.md §4.1·§12). 지우기만 한다. 파일을 다시 쓰지 않고, 없는 파일은 무시한다.
//!
//! 규칙 (모두 만족해야 지운다):
//! - rev: 알려진 더 새 rev가 조상으로 가진다는 것을 일지·체크포인트의 parents로 증명할 수 있다.
//!   증명하지 못하면 남긴다. 아직 일지에 없는 rev(도착 전)도 남긴다. 파일 mtime이 30일 넘었다.
//! - 자산: 지워지지 않는 rev(= 어느 head이거나 아직 증명되지 않은 rev)가 참조하지 않는다. mtime 30일 넘었다.
//! - 일지 조각: 그 기기의 최신 체크포인트 seq 이하이고 mtime 30일 넘었다.
//! - 체크포인트: 그 기기의 최신 것이 아니고 mtime 30일 넘었다.
//!
//! 제거된 기기의 head도 head로 본다. 후손이 없으면 아무도 받지 않은 내용이므로 남고, 후손이 있으면 head가 아니어서 규칙대로 지워질 수 있다.

use super::checkpoint::{self, CHECKPOINT_CAP};
use super::remote;
use super::state::SYNC_DIR;
use crate::mcp::tools::iso_at;
use crate::storage::{ASSETS_DIR, Result, is_valid_id};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 파일을 지우기 전 유예 (mtime 기준)
pub const GRACE: Duration = Duration::from_secs(30 * 86_400);
/// 자동 GC 간격
const GC_GAP: Duration = Duration::from_secs(86_400);
const GC_CACHE_FILE: &str = "gc.json";

/// GC 결과 (CycleResult.gc, sync_gc). 지운 파일 수
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GcResult {
    pub revs: u64,
    pub assets: u64,
    pub logs: u64,
}

/// `lastGcAt`에 적는 시각 문자열 (ISO, now_iso와 같은 형식)
pub fn stamp(now: SystemTime) -> String {
    iso_at(now.duration_since(UNIX_EPOCH).unwrap_or_default())
}

/// 마지막 GC 시각(`lastGcAt`)으로 지금 GC를 돌 때인가 (없으면 true)
pub fn due(last: Option<&str>, now: SystemTime) -> bool {
    let since = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .saturating_sub(GC_GAP);
    last.is_none_or(|t| t <= iso_at(since).as_str())
}

fn is_old(path: &Path, now: SystemTime) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| now.duration_since(t).ok())
        .is_some_and(|age| age > GRACE)
}

/// 이름이 유효한 하위 폴더 (심볼릭 링크는 제외)
fn id_dirs(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            is_valid_id(&name).then(|| (name, e.path()))
        })
        .collect()
}

/// 일반 파일 목록 (심볼릭 링크는 제외)
fn files(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
        .collect()
}

/// 지운다. 없는 파일과 그 밖의 실패는 무시한다 (다른 기기가 먼저 지웠을 수 있다)
fn remove(path: &Path) -> bool {
    fs::remove_file(path).is_ok()
}

/// rev 파일 하나의 자산 sha 목록 (`envelope.assets`의 값들)
fn assets_of(ws_dir: &Path, page: &str, rev: &str) -> Vec<String> {
    match remote::read_rev(ws_dir, page, rev) {
        Ok(Some(env)) => env
            .get("assets")
            .and_then(Value::as_object)
            .map(|m| {
                m.values()
                    .filter_map(Value::as_str)
                    .filter_map(|s| s.split('.').next().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn load_cache(path: &Path) -> BTreeMap<String, Vec<String>> {
    let Ok(Some(v)) = crate::storage::read_json_opt(path) else {
        return BTreeMap::new();
    };
    v.get("revs")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| {
                    let shas = v
                        .as_array()?
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    Some((k.clone(), shas))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn save_cache(root: &Path, cache: &BTreeMap<String, Vec<String>>) {
    let revs: Map<String, Value> = cache
        .iter()
        .map(|(k, v)| (k.clone(), Value::from(v.clone())))
        .collect();
    let dir = root.join(SYNC_DIR);
    if fs::create_dir_all(&dir).is_ok() {
        let _ = crate::storage::write_json(
            &dir.join(GC_CACHE_FILE),
            &serde_json::json!({ "revs": revs }),
        );
    }
}

/// 원격 워크스페이스 폴더 `ws_dir`를 정리한다. `root`는 이 기기의 워크스페이스 (자산 캐시 `.sync/gc.json`).
/// `now`는 mtime 유예 계산에 쓴다 (테스트는 고정 시각을 넣는다)
pub fn run(root: &Path, ws_dir: &Path, now: SystemTime) -> Result<GcResult> {
    // 1. 목록: rev 파일, 자산 파일, 일지 조각, 체크포인트
    let mut revs_disk: Vec<(String, String, PathBuf)> = Vec::new();
    for (page, dir) in id_dirs(&ws_dir.join("revs")) {
        for (name, path) in files(&dir) {
            if let Some(rev) = name.strip_suffix(".json.gz")
                && remote::is_valid_rev(rev)
            {
                revs_disk.push((page.clone(), rev.to_owned(), path));
            }
        }
    }
    let mut frags: Vec<(String, u64, PathBuf)> = Vec::new();
    let mut cps: Vec<(String, u64, PathBuf)> = Vec::new();
    for (dev, dir) in id_dirs(&ws_dir.join("log")) {
        for (name, path) in files(&dir) {
            if remote::is_valid_seq_name(&name) {
                if let Ok(seq) = name[..12].parse::<u64>() {
                    frags.push((dev.clone(), seq, path));
                }
            } else if checkpoint::is_valid_name(&name)
                && let Ok(seq) = name[11..23].parse::<u64>()
            {
                cps.push((dev.clone(), seq, path));
            }
        }
    }

    // 2. 아는 것: 남은 일지 조각과 체크포인트의 (페이지, rev) → parents
    let mut known: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    for (dev, seq, _) in &frags {
        let Ok(Some(Value::Array(items))) = remote::read_log_fragment(ws_dir, dev, *seq) else {
            continue;
        };
        for item in &items {
            if item.get("kind").and_then(Value::as_str) != Some("page") {
                continue;
            }
            let page = item
                .get("pageId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let rev = item.get("rev").and_then(Value::as_str).unwrap_or_default();
            let parents = parents_of(item.get("parents"));
            if is_valid_id(page) && remote::is_valid_rev(rev) {
                known.insert((page.to_owned(), rev.to_owned()), parents);
            }
        }
    }
    for (dev, seq, path) in &cps {
        let Ok(Some(v)) = remote::read_remote_json(path, CHECKPOINT_CAP) else {
            continue;
        };
        if let Ok((pages, _)) = checkpoint::entries(dev, *seq, &v) {
            for e in pages {
                known.insert((e.page_id, e.rev), e.parents);
            }
        }
    }

    // 3. 조상으로 증명된 rev: 알려진 어떤 rev의 (진) 조상. parents를 거슬러 올라가며 모은다
    let mut superseded: BTreeSet<(String, String)> = BTreeSet::new();
    let mut stack: Vec<(String, String)> = Vec::new();
    for ((page, _), parents) in &known {
        stack.extend(parents.iter().map(|p| (page.clone(), p.clone())));
    }
    while let Some(node) = stack.pop() {
        if superseded.insert(node.clone())
            && let Some(parents) = known.get(&node)
        {
            stack.extend(parents.iter().map(|p| (node.0.clone(), p.clone())));
        }
    }

    // 4. 지워지지 않는 rev가 참조하는 자산은 보호한다. 캐시는 그런 rev에만 쓴다
    let mut cache = load_cache(&root.join(SYNC_DIR).join(GC_CACHE_FILE));
    let mut live_shas: BTreeSet<String> = BTreeSet::new();
    for (page, rev, _) in &revs_disk {
        if superseded.contains(&(page.clone(), rev.clone())) {
            continue;
        }
        let key = format!("{page}/{rev}");
        let shas = match cache.get(&key) {
            Some(v) => v.clone(),
            None => {
                let v = assets_of(ws_dir, page, rev);
                cache.insert(key, v.clone());
                v
            }
        };
        live_shas.extend(shas);
    }

    let mut out = GcResult::default();

    // 5. 지우기: rev → 자산 → 일지 조각 → 체크포인트 (목록은 위에서 이미 정했다)
    let mut kept_keys: BTreeSet<String> = BTreeSet::new();
    for (page, rev, path) in &revs_disk {
        let victim = superseded.contains(&(page.clone(), rev.clone())) && is_old(path, now);
        if victim && remove(path) {
            out.revs += 1;
            cache.remove(&format!("{page}/{rev}"));
        } else {
            kept_keys.insert(format!("{page}/{rev}"));
        }
    }
    for (name, path) in files(&ws_dir.join(ASSETS_DIR)) {
        let Some((sha, _)) = name.split_once('.') else {
            continue;
        };
        if remote::is_valid_asset_name(&name)
            && !live_shas.contains(sha)
            && is_old(&path, now)
            && remove(&path)
        {
            out.assets += 1;
        }
    }
    // 기기별 최신 체크포인트 seq
    let mut newest: BTreeMap<&str, u64> = BTreeMap::new();
    for (dev, seq, _) in &cps {
        let n = newest.entry(dev.as_str()).or_insert(0);
        *n = (*n).max(*seq);
    }
    for (dev, seq, path) in &frags {
        let fresh_enough = newest.get(dev.as_str()).is_some_and(|n| seq <= n);
        if fresh_enough && is_old(path, now) && remove(path) {
            out.logs += 1;
        }
    }
    for (dev, seq, path) in &cps {
        let is_latest = newest.get(dev.as_str()) == Some(seq);
        if !is_latest && is_old(path, now) && remove(path) {
            out.logs += 1;
        }
    }

    // 6. 자산 캐시: 남은 rev만 남긴다 (지우기 실패는 다음 번에 다시 본다)
    cache.retain(|k, _| kept_keys.contains(k));
    save_cache(root, &cache);
    Ok(out)
}

fn parents_of(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter(|p| remote::is_valid_rev(p))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}
