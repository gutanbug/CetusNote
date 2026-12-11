//! 이 기기의 동기화 상태 `<워크스페이스>/.sync/state.json` (docs/product/sync.md §5).
//! 원격 폴더에는 올리지 않는다. `.sync/`는 백업 허용 목록(storage/backup.rs)에 없어서 백업에서 빠진다.

use crate::storage::{self, Result, StorageError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const SYNC_DIR: &str = ".sync";
const STATE_FILE: &str = "state.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalState {
    pub version: u32,
    /// 사용자가 고른 폴더 (`CetusNote-sync/<id>`는 포함하지 않는다)
    pub remote_path: String,
    pub workspace_id: String,
    pub device_id: String,
    pub device_name: String,
    pub auto_sync: bool,
    pub clock: u64,
    pub cursors: BTreeMap<String, u64>,
    pub last_sync_at: Option<String>,
    /// 처음 맞추기(SYNC-02)가 끝났는가. 없으면 false
    #[serde(default)]
    pub initialized: bool,
    /// 마지막으로 GC를 돌린 시각 (SYNC-08). 없으면 아직 안 돌렸다
    #[serde(default)]
    pub last_gc_at: Option<String>,
    /// 이 기기가 암호화된 원격이라고 알고 있는 키 (SYNC-09 §18). 끄기 기록 없이 평문으로 바뀌면 멈춘다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encryption: Option<LocalEncryption>,
}

/// 로컬 암호화 표시 (`encryption: { keyId, gen }`). `gen`은 이 기기가 마지막으로 인증해 본 세대 (되돌리기 방지, §18)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEncryption {
    pub key_id: String,
    /// 옛 상태 파일에는 없다 → 0 (아직 본 세대가 없다)
    #[serde(rename = "gen", default)]
    pub generation: u64,
}

impl LocalState {
    pub fn new(
        remote_path: String,
        workspace_id: String,
        device_id: String,
        device_name: String,
    ) -> Self {
        Self {
            version: 1,
            remote_path,
            workspace_id,
            device_id,
            device_name,
            auto_sync: true,
            clock: 0,
            cursors: BTreeMap::new(),
            last_sync_at: None,
            initialized: false,
            last_gc_at: None,
            encryption: None,
        }
    }
}

fn path(root: &Path) -> PathBuf {
    root.join(SYNC_DIR).join(STATE_FILE)
}

/// 상태 파일 읽기. 없으면 None (연결 안 됨)
pub fn read(root: &Path) -> Result<Option<LocalState>> {
    let Some(value) = storage::read_json_opt(&path(root))? else {
        return Ok(None);
    };
    let state: LocalState = serde_json::from_value(value)
        .map_err(|_| StorageError::new("invalid_json", "동기화 상태 파일을 읽을 수 없어요"))?;
    if state.version != 1 {
        return Err(StorageError::new(
            "invalid_json",
            "알 수 없는 동기화 상태 버전이에요",
        ));
    }
    Ok(Some(state))
}

/// 상태 파일 쓰기 (원자적)
pub fn write(root: &Path, state: &LocalState) -> Result<()> {
    fs::create_dir_all(root.join(SYNC_DIR))?;
    storage::write_json(&path(root), &serde_json::to_value(state)?)
}

/// 상태 파일만 지운다. 원격과 로컬 페이지는 건드리지 않는다
pub fn remove(root: &Path) -> Result<()> {
    match fs::remove_file(path(root)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_read_remove_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(read(root).unwrap(), None);

        let st = LocalState::new(
            "/tmp/remote".into(),
            "01JD0000000000000000000000".into(),
            "01JD0000000000000000000001".into(),
            "맥북".into(),
        );
        write(root, &st).unwrap();
        assert_eq!(read(root).unwrap(), Some(st.clone()));

        let raw: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(".sync/state.json")).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert_eq!(raw["remotePath"], "/tmp/remote");
        assert_eq!(raw["autoSync"], true);
        assert!(raw["lastSyncAt"].is_null());

        // 삭제는 state.json만 지운다
        fs::write(root.join("pages-marker.txt"), b"keep").unwrap();
        remove(root).unwrap();
        assert_eq!(read(root).unwrap(), None);
        assert!(root.join("pages-marker.txt").exists());
        assert!(root.join(".sync").is_dir());
        remove(root).unwrap(); // 두 번 지워도 오류가 아니다
    }

    #[test]
    fn unknown_version_is_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let mut st = LocalState::new("p".into(), "w".into(), "d".into(), "n".into());
        st.version = 2;
        write(tmp.path(), &st).unwrap();
        assert_eq!(read(tmp.path()).unwrap_err().code, "invalid_json");
    }
}
