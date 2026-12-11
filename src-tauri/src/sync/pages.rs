//! 페이지별 동기화 기준 `.sync/pages.json`과 기준본 `.sync/base/<pageId>.json` (SYNC-02, docs/product/sync.md §5·§6.1).
//! 원격에 올라간 내용과 같은지 판단하는 데 쓴다. 기준본은 3-way 병합(SYNC-03)에서 쓴다.

use super::merge::Conflict;
use super::state::SYNC_DIR;
use crate::storage::{self, PAGES_DIR, Result, StorageError, is_valid_id};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const PAGES_FILE: &str = "pages.json";
const BASE_DIR: &str = "base";

/// 페이지 하나의 기준 (pages.json 항목)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSync {
    /// 마지막으로 맞춘 원격 rev. 아직 올리거나 받은 적이 없으면 없다
    pub base_rev: Option<String>,
    /// 기준 내용의 정규화 해시
    pub base_hash: String,
    /// 기준을 쓸 때 페이지 파일의 수정 시각(ms)과 크기 — 바뀌었는지 빠르게 보는 데 쓴다
    pub file_mtime: u64,
    pub file_size: u64,
    /// 보류(§6.5) 때의 원격 후보 rev들 — 이 앱보다 새 스키마가 섞여 받지 못했다.
    /// 있으면 그 페이지는 받지도 올리지도 않고, 동기화할 때마다 다시 읽어 본다
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocked: Vec<String>,
    /// 받지 못한 그림·첨부가 있는 원격 rev — 동기화할 때마다 이 rev의 대응표로 빠진 것만 다시 받는다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assets_from: Option<String>,
    /// 마지막 자동 병합에서 남은 충돌 (이 기기 값을 남겼다). 다음에 깨끗이 맞으면 지운다 (SYNC-07이 읽는다)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conflicts: Vec<Conflict>,
    /// 충돌 사본을 만든 원격 rev (사본 id = copy_id(페이지, 이 rev))
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_rev: Option<String>,
}

/// 정규화 내용 해시 (§6.1): `updatedAt`을 뺀 페이지를 키 순서가 정해진 JSON으로 직렬화해 sha256을 구한다.
pub fn content_hash(page: &Value) -> String {
    let mut v = page.clone();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("updatedAt");
    }
    let bytes = serde_json::to_vec(&canonical(&v)).unwrap_or_default();
    format!("sha256:{:x}", Sha256::digest(bytes))
}

/// 객체 키를 정렬해 다시 만든다 (serde_json이 `preserve_order`여도 같은 결과가 나오게)
fn canonical(v: &Value) -> Value {
    match v {
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort();
            let mut out = Map::new();
            for k in keys {
                out.insert(k.clone(), canonical(&m[k]));
            }
            Value::Object(out)
        }
        Value::Array(a) => Value::Array(a.iter().map(canonical).collect()),
        other => other.clone(),
    }
}

/// 파일 상태 (수정 시각 ms, 크기). 없으면 0
fn file_stat(path: &Path) -> (u64, u64) {
    match fs::metadata(path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            (mtime, m.len())
        }
        Err(_) => (0, 0),
    }
}

/// 워크스페이스의 동기화 기준 묶음. `save`를 부르기 전까지 pages.json은 바뀌지 않는다
pub struct LocalPages {
    root: PathBuf,
    entries: BTreeMap<String, PageSync>,
}

impl LocalPages {
    /// 읽기. 파일이 없으면 빈 기준
    pub fn load(root: &Path) -> Result<Self> {
        let path = root.join(SYNC_DIR).join(PAGES_FILE);
        let entries = match storage::read_json_opt(&path)? {
            Some(v) => serde_json::from_value(v).map_err(|_| {
                StorageError::new("invalid_json", "동기화 기준 파일을 읽을 수 없어요")
            })?,
            None => BTreeMap::new(),
        };
        Ok(Self {
            root: root.to_path_buf(),
            entries,
        })
    }

    pub fn get(&self, id: &str) -> Option<&PageSync> {
        self.entries.get(id)
    }

    /// 기준을 기록한다. 기준본 사본을 쓰고, 지금의 페이지 파일 상태를 함께 적는다
    pub fn set_base(
        &mut self,
        id: &str,
        rev: Option<&str>,
        hash: &str,
        page: &Value,
    ) -> Result<()> {
        check_id(id)?;
        let dir = self.root.join(SYNC_DIR).join(BASE_DIR);
        fs::create_dir_all(&dir)?;
        storage::write_json(&dir.join(format!("{id}.json")), page)?;
        let (file_mtime, file_size) = file_stat(&self.page_file(id));
        self.entries.insert(
            id.to_owned(),
            PageSync {
                base_rev: rev.map(str::to_owned),
                base_hash: hash.to_owned(),
                file_mtime,
                file_size,
                blocked: Vec::new(),
                assets_from: None,
                conflicts: Vec::new(),
                conflict_rev: None,
            },
        );
        Ok(())
    }

    /// 기준이 있는 페이지 id 전부
    pub fn ids(&self) -> Vec<String> {
        self.entries.keys().cloned().collect()
    }

    /// 기준본 사본을 읽는다. 없거나 읽지 못하면 None
    pub fn base_page(&self, id: &str) -> Option<Value> {
        check_id(id).ok()?;
        storage::read_json_opt(
            &self
                .root
                .join(SYNC_DIR)
                .join(BASE_DIR)
                .join(format!("{id}.json")),
        )
        .ok()
        .flatten()
    }

    /// 페이지 파일의 크기·수정 시각이 기준을 쓸 때와 같은가 (같으면 해시를 다시 구하지 않는다, §5)
    pub fn file_unchanged(&self, id: &str) -> bool {
        let Some(entry) = self.entries.get(id) else {
            return false;
        };
        let (mtime, size) = file_stat(&self.page_file(id));
        size > 0 && entry.file_mtime == mtime && entry.file_size == size
    }

    /// 파일 상태만 다시 적는다 (내용은 기준과 같은데 파일만 다시 쓰인 경우)
    pub fn touch(&mut self, id: &str) {
        let (mtime, size) = file_stat(&self.page_file(id));
        if let Some(entry) = self.entries.get_mut(id) {
            entry.file_mtime = mtime;
            entry.file_size = size;
        }
    }

    /// 보류할 원격 후보 rev들을 적거나(비어 있지 않음) 푼다(빈 목록). 기준이 없는 페이지면 빈 기준을 만든다
    pub fn set_blocked(&mut self, id: &str, revs: &[String]) -> Result<()> {
        check_id(id)?;
        match self.entries.get_mut(id) {
            Some(entry) => entry.blocked = revs.to_vec(),
            None if !revs.is_empty() => {
                self.entries.insert(
                    id.to_owned(),
                    PageSync {
                        base_rev: None,
                        base_hash: String::new(),
                        file_mtime: 0,
                        file_size: 0,
                        blocked: revs.to_vec(),
                        assets_from: None,
                        conflicts: Vec::new(),
                        conflict_rev: None,
                    },
                );
            }
            None => {}
        }
        Ok(())
    }

    /// 자산을 다 받지 못한 원격 rev를 적거나(Some) 지운다(None). 기준이 없는 페이지면 아무것도 하지 않는다
    /// 충돌이 남은 페이지 id들 (SYNC-07, id 순)
    pub fn conflicted_ids(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|(_, e)| !e.conflicts.is_empty())
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// 페이지별 남은 충돌 수 (충돌이 있는 페이지만)
    pub fn conflict_counts(&self) -> std::collections::HashMap<String, usize> {
        self.entries
            .iter()
            .filter(|(_, e)| !e.conflicts.is_empty())
            .map(|(id, e)| (id.clone(), e.conflicts.len()))
            .collect()
    }

    /// 보류 중인 페이지 id들 (blocked 항목이 있는 것, id 순)
    pub fn blocked_ids(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|(_, e)| !e.blocked.is_empty())
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// 자동 병합의 남은 충돌을 적는다 (기준을 쓴 뒤에 부른다). 빈 목록이면 지운다
    pub fn set_conflicts(&mut self, id: &str, conflicts: Vec<Conflict>, rev: Option<String>) {
        if let Some(entry) = self.entries.get_mut(id) {
            entry.conflicts = conflicts;
            entry.conflict_rev = rev;
        }
    }
    pub fn set_assets_from(&mut self, id: &str, rev: Option<&str>) {
        if let Some(entry) = self.entries.get_mut(id) {
            entry.assets_from = rev.map(str::to_owned);
        }
    }

    /// 자산을 다시 받아야 하는 페이지와 그 rev
    pub fn assets_pending(&self) -> Vec<(String, String)> {
        self.entries
            .iter()
            .filter_map(|(id, e)| Some((id.clone(), e.assets_from.clone()?)))
            .collect()
    }

    /// 기준을 지운다 (로컬에서 없앤 페이지)
    pub fn remove(&mut self, id: &str) -> Result<()> {
        check_id(id)?;
        self.entries.remove(id);
        match fs::remove_file(
            self.root
                .join(SYNC_DIR)
                .join(BASE_DIR)
                .join(format!("{id}.json")),
        ) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// 원자적 쓰기로 pages.json을 쓴다
    pub fn save(&self) -> Result<()> {
        let path = self.root.join(SYNC_DIR).join(PAGES_FILE);
        fs::create_dir_all(self.root.join(SYNC_DIR))?;
        storage::write_json(&path, &serde_json::to_value(&self.entries)?)
    }

    fn page_file(&self, id: &str) -> PathBuf {
        self.root.join(PAGES_DIR).join(format!("{id}.json"))
    }
}

fn check_id(id: &str) -> Result<()> {
    if is_valid_id(id) {
        Ok(())
    } else {
        Err(StorageError::new("invalid_id", "잘못된 페이지 id"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn content_hash_ignores_updated_at_and_key_order() {
        let a = json!({"id": "x", "title": "가", "updatedAt": "1", "content": {"b": 1, "a": 2}});
        let b = json!({"content": {"a": 2, "b": 1}, "title": "가", "updatedAt": "2", "id": "x"});
        assert_eq!(content_hash(&a), content_hash(&b));
        let c = json!({"id": "x", "title": "나", "updatedAt": "1", "content": {"a": 2, "b": 1}});
        assert_ne!(content_hash(&a), content_hash(&c));
    }

    #[test]
    fn base_round_trip_and_remove() {
        let tmp = tempfile::tempdir().unwrap();
        let id = "01JD0000000000000000000001";
        let mut pages = LocalPages::load(tmp.path()).unwrap();
        assert!(pages.get(id).is_none());
        pages
            .set_base(
                id,
                Some("01JD0000000000000000000002-abc123"),
                "sha256:x",
                &json!({"id": id}),
            )
            .unwrap();
        pages.save().unwrap();

        let again = LocalPages::load(tmp.path()).unwrap();
        let entry = again.get(id).unwrap();
        assert_eq!(entry.base_hash, "sha256:x");
        assert!(
            tmp.path()
                .join(".sync/base")
                .join(format!("{id}.json"))
                .is_file()
        );

        let mut again = again;
        again.remove(id).unwrap();
        again.save().unwrap();
        assert!(LocalPages::load(tmp.path()).unwrap().get(id).is_none());
        assert!(
            !tmp.path()
                .join(".sync/base")
                .join(format!("{id}.json"))
                .exists()
        );
    }
}
