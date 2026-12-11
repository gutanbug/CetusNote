//! 일지 체크포인트 (SYNC-08, docs/product/sync.md §4·§12).
//! `log/<기기>/checkpoint-<seq 12자리>.json` = `{ seq, pages: { <id>: {rev, parents} }, meta: { <key>: {value, clock} } }`.
//! 그 기기 자신의 일지를 `seq`까지 요약한 것이다. 조각이 GC로 지워진 뒤에도 따라잡을 수 있게 한다.
//! 불변 파일이고 상한(20 MiB)을 넘으면 쓰지 않는다.

use super::first::{self, LogEntry};
use super::meta::MetaItem;
use super::remote;
use crate::storage::{Result, StorageError, is_valid_id};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// 이 기기의 일지 조각이 이 수만큼 넘어갈 때마다 체크포인트를 쓴다
pub const CHECKPOINT_EVERY: u64 = 500;
/// 체크포인트 파일 상한
pub const CHECKPOINT_CAP: u64 = 20 * 1024 * 1024;

const PREFIX: &str = "checkpoint-";
const SUFFIX: &str = ".json";

/// 체크포인트 이름 `checkpoint-<seq 12자리>.json`
pub fn is_valid_name(name: &str) -> bool {
    seq_of(name).is_some()
}

fn seq_of(name: &str) -> Option<u64> {
    let digits = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
    if digits.len() != 12 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn log_dir(ws_dir: &Path, dev: &str) -> PathBuf {
    ws_dir.join("log").join(dev)
}

/// 기기의 체크포인트 목록 (seq 오름차순). 이름이 맞지 않는 것은 무시한다
pub fn list(ws_dir: &Path, dev: &str) -> Vec<(u64, PathBuf)> {
    let Ok(entries) = fs::read_dir(log_dir(ws_dir, dev)) else {
        return Vec::new();
    };
    let mut out: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            seq_of(&name).map(|s| (s, e.path()))
        })
        .collect();
    out.sort_by_key(|(s, _)| *s);
    out
}

/// 가장 최신 체크포인트 (seq, 내용). 없으면 None. 깨졌으면 Err
pub fn latest(ws_dir: &Path, dev: &str) -> Result<Option<(u64, Value)>> {
    let Some((seq, path)) = list(ws_dir, dev).pop() else {
        return Ok(None);
    };
    Ok(remote::read_remote_json(&path, CHECKPOINT_CAP)?.map(|v| (seq, v)))
}

/// 체크포인트 내용을 일지 항목(페이지 head·메타)으로 바꾼다. 모양이 틀리면 Err
pub(super) fn entries(
    dev: &str,
    seq: u64,
    v: &Value,
) -> std::result::Result<(Vec<LogEntry>, Vec<MetaItem>), ()> {
    if v.get("seq").and_then(Value::as_u64) != Some(seq) {
        return Err(());
    }
    let mut pages_out = Vec::new();
    for (page_id, p) in v.get("pages").and_then(Value::as_object).ok_or(())? {
        let rev = p.get("rev").and_then(Value::as_str).ok_or(())?;
        let parents: Vec<String> = p
            .get("parents")
            .and_then(Value::as_array)
            .ok_or(())?
            .iter()
            .map(|x| {
                x.as_str()
                    .filter(|s| remote::is_valid_rev(s))
                    .map(str::to_owned)
                    .ok_or(())
            })
            .collect::<std::result::Result<_, _>>()?;
        if !is_valid_id(page_id) || !remote::is_valid_rev(rev) || parents.len() > 2 {
            return Err(());
        }
        pages_out.push(LogEntry {
            device: dev.to_owned(),
            seq,
            page_id: page_id.clone(),
            rev: rev.to_owned(),
            parents,
        });
    }
    let mut meta_out = Vec::new();
    for (key, m) in v.get("meta").and_then(Value::as_object).ok_or(())? {
        let item = json!({
            "key": key,
            "value": m.get("value").ok_or(())?,
            "clock": m.get("clock").ok_or(())?,
        });
        meta_out.push(first::parse_meta(&item, dev)?);
    }
    Ok((pages_out, meta_out))
}

/// 요약 중간 상태 (페이지 → {rev, parents}, 키 → {value, clock})
#[derive(Default)]
struct Summary {
    pages: Map<String, Value>,
    meta: Map<String, Value>,
}

fn summary_of(v: &Value) -> Result<Summary> {
    let bad = || StorageError::new("invalid_json", "체크포인트를 읽을 수 없어요");
    Ok(Summary {
        pages: v
            .get("pages")
            .and_then(Value::as_object)
            .cloned()
            .ok_or_else(bad)?,
        meta: v
            .get("meta")
            .and_then(Value::as_object)
            .cloned()
            .ok_or_else(bad)?,
    })
}

/// 일지 조각 하나를 요약에 접는다. 페이지는 마지막 rev, 메타는 clock이 큰 값
fn fold(sum: &mut Summary, fragment: &Value) -> std::result::Result<(), ()> {
    for item in fragment.as_array().ok_or(())? {
        match item.get("kind").and_then(Value::as_str) {
            Some("page") => {
                let page_id = item.get("pageId").and_then(Value::as_str).ok_or(())?;
                let rev = item.get("rev").and_then(Value::as_str).ok_or(())?;
                let parents = item.get("parents").cloned().ok_or(())?;
                sum.pages
                    .insert(page_id.to_owned(), json!({"rev": rev, "parents": parents}));
            }
            Some("meta") => {
                let key = item.get("key").and_then(Value::as_str).ok_or(())?;
                let value = item.get("value").cloned().ok_or(())?;
                let clock = item.get("clock").and_then(Value::as_u64).ok_or(())?;
                let newer = sum
                    .meta
                    .get(key)
                    .and_then(|m| m.get("clock"))
                    .and_then(Value::as_u64)
                    .is_none_or(|old| old <= clock);
                if newer {
                    sum.meta
                        .insert(key.to_owned(), json!({"value": value, "clock": clock}));
                }
            }
            _ => return Err(()),
        }
    }
    Ok(())
}

/// 이 기기 일지가 `own_start`에서 `own_last`로 갈 때 `every`의 배수를 지났으면 체크포인트를 쓴다.
/// 이전 체크포인트(없으면 처음부터)와 그 뒤 조각으로 요약을 만든다. 썼으면 true.
/// 크기 상한을 넘으면 쓰지 않고 false를 돌려준다 (다음 번에 다시 본다)
pub fn write_if_due(
    ws_dir: &Path,
    dev: &str,
    own_start: u64,
    own_last: u64,
    every: u64,
) -> Result<bool> {
    if every == 0 || own_last / every == own_start / every {
        return Ok(false);
    }
    // 이전 체크포인트가 깨졌으면 없는 것으로 보고 처음부터 접는다 (조각이 남아 있어야 성공한다)
    let (base, mut sum) = match latest(ws_dir, dev).ok().flatten() {
        Some((s, _)) if s >= own_last => return Ok(false),
        Some((s, v)) => (s, summary_of(&v)?),
        None => (0, Summary::default()),
    };
    for seq in base + 1..=own_last {
        let fragment = remote::read_log_fragment(ws_dir, dev, seq)?
            .ok_or_else(|| StorageError::new("io", "체크포인트를 만들 일지 조각이 없어요"))?;
        fold(&mut sum, &fragment)
            .map_err(|_| StorageError::new("invalid_json", "일지 조각을 읽을 수 없어요"))?;
    }
    let body = json!({"seq": own_last, "pages": sum.pages, "meta": sum.meta});
    let bytes = serde_json::to_vec(&body)?;
    if bytes.len() as u64 > CHECKPOINT_CAP {
        return Ok(false);
    }
    let path = log_dir(ws_dir, dev).join(format!("{PREFIX}{own_last:012}{SUFFIX}"));
    remote::write_immutable(&path, &bytes)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEV: &str = "01JF0000000000000000000001";
    const PAGE: &str = "01JG0000000000000000000002";

    fn rev(n: u32) -> String {
        format!("{DEV}-{n:06}")
    }

    fn page_item(n: u32, parents: &[u32]) -> Value {
        let ps: Vec<String> = parents.iter().map(|p| rev(*p)).collect();
        json!({"kind": "page", "pageId": PAGE, "rev": rev(n), "parents": ps})
    }

    fn meta_item(value: &str, clock: u64) -> Value {
        json!({"kind": "meta", "key": "name", "value": value, "clock": clock})
    }

    /// 조각 `seq`를 쓴다 (기기 로그 폴더를 먼저 만든다)
    fn frag(ws: &Path, seq: u64, items: Vec<Value>) {
        fs::create_dir_all(log_dir(ws, DEV)).unwrap();
        remote::write_log_fragment(ws, DEV, seq, &Value::Array(items)).unwrap();
    }

    #[test]
    fn names_are_checked() {
        assert!(is_valid_name("checkpoint-000000000007.json"));
        assert!(!is_valid_name("checkpoint-7.json"));
        assert!(!is_valid_name("checkpoint-00000000000a.json"));
        assert!(!is_valid_name("000000000007.json"));
    }

    #[test]
    fn round_trip_builds_from_previous_checkpoint() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        frag(ws, 1, vec![page_item(1, &[]), meta_item("a", 1)]);
        frag(ws, 2, vec![page_item(2, &[1]), meta_item("b", 2)]);
        // 다음 번 (every=2): 3까지 쓰면 2를 지난다
        assert!(write_if_due(ws, DEV, 0, 2, 2).unwrap());
        assert!(!write_if_due(ws, DEV, 2, 2, 2).unwrap());
        frag(ws, 3, vec![page_item(3, &[2]), meta_item("c", 1)]);
        // 3은 2를 지나지 않았다
        assert!(!write_if_due(ws, DEV, 2, 3, 2).unwrap());
        frag(ws, 4, vec![meta_item("old", 0)]);
        assert!(write_if_due(ws, DEV, 3, 4, 2).unwrap());

        let (seq, v) = latest(ws, DEV).unwrap().unwrap();
        assert_eq!(seq, 4);
        let (pages, meta) = entries(DEV, seq, &v).unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].rev, rev(3));
        assert_eq!(pages[0].parents, vec![rev(2)]);
        // 메타: clock이 큰 쪽이 남는다 (name=b clock 2 > c clock 1 > old clock 0)
        let name = meta.iter().find(|m| m.key == "name").unwrap();
        assert_eq!(name.entry.value, json!("b"));
        assert_eq!(name.entry.clock, 2);
    }

    #[test]
    fn checkpoint_survives_gc_of_its_fragments() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        frag(ws, 1, vec![page_item(1, &[])]);
        assert!(write_if_due(ws, DEV, 0, 1, 1).unwrap());
        fs::remove_file(log_dir(ws, DEV).join("000000000001.json")).unwrap();
        // 조각이 없어도 기존 체크포인트 위에서 다음 것을 만들 수 있다
        frag(ws, 2, vec![page_item(2, &[1])]);
        assert!(write_if_due(ws, DEV, 1, 2, 1).unwrap());
        assert_eq!(list(ws, DEV).len(), 2);
    }
}
