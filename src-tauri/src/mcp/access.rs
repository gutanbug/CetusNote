//! MCP 접근 허용 (DATA-12, 기본 꺼짐). 앱 설정 폴더의 `mcp-access.json`(`{"allowed": true|false}`)을 읽는다.
//! 앱(설정 화면)만 이 파일을 쓰고, `--mcp` 서버는 호출마다 다시 읽어 바뀐 값을 바로 따른다.
//! 파일이 없거나 깨졌으면 꺼진 것으로 본다 (fail closed). 설정 값은 비밀이 아니다.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::storage::{Result, StorageError, atomic_write};

pub const ACCESS_FILE: &str = "mcp-access.json";

/// 꺼져 있을 때 도구 호출·리소스 읽기가 돌려주는 안내 (설정 화면 위치를 알려 준다)
pub const DENIED_MESSAGE: &str = "CetusNote 설정 › 에이전트에서 연결을 허용해야 해요. \
(Allow agent access in CetusNote Settings › Agent / MCP.)";

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccessFile {
    #[serde(default)]
    allowed: bool,
}

/// 앱 설정 폴더(`app_config_dir`) 안의 접근 허용 파일 경로
pub fn access_path(config_dir: &Path) -> PathBuf {
    config_dir.join(ACCESS_FILE)
}

/// 파일이 없거나, 읽지 못하거나, 모양이 틀리면 `false`
pub fn is_allowed_at(path: &Path) -> bool {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<AccessFile>(&bytes).ok())
        .is_some_and(|file| file.allowed)
}

/// 접근 허용 값을 원자적으로 쓴다 (앱 설정 화면 전용)
pub fn write_allowed_to(path: &Path, allowed: bool) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(&AccessFile { allowed })
        .map_err(|e| StorageError::new("io", e.to_string()))?;
    atomic_write(path, &bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_file_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!is_allowed_at(&access_path(dir.path())));
    }

    #[test]
    fn written_value_is_read_back_and_can_be_closed_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = access_path(dir.path());
        write_allowed_to(&path, true).unwrap();
        assert!(is_allowed_at(&path));
        write_allowed_to(&path, false).unwrap();
        assert!(!is_allowed_at(&path));
    }

    #[test]
    fn broken_or_empty_content_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        let path = access_path(dir.path());
        for body in ["", "{not json", "[]", "{}", r#"{"allowed":"yes"}"#] {
            std::fs::write(&path, body).unwrap();
            assert!(!is_allowed_at(&path), "{body:?}는 꺼짐이어야 해요");
        }
    }

    #[test]
    fn denied_message_points_to_settings() {
        assert!(DENIED_MESSAGE.contains("CetusNote 설정 › 에이전트에서 연결을 허용해야 해요."));
    }
}
