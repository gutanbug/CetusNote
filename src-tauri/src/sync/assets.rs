//! 자산(그림·첨부) 동기화 (SYNC-02, docs/product/sync.md §4·§10).
//! 로컬 키는 `assets/<pageId>/<이름>`, 원격 파일은 `assets/<sha256>.<확장자>`(불변, 내용 주소).
//! 링크·이상한 이름·크기 초과는 건너뛰고, 원격에서 받은 것은 해시를 확인한 뒤에만 쓴다.

use super::remote::{self, Problem};
use crate::storage::attachments::MEDIA_MAX_BYTES;
use crate::storage::{self, ASSETS_DIR, Result, StorageError, parse_asset_path};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

/// 원격 자산 한 개의 상한: 로컬 첨부 상한(200MB)과 같다 (사용자 결정 2026-12-10 — 첨부를 빠짐없이 맞춘다)
const REMOTE_ASSET_CAP: u64 = MEDIA_MAX_BYTES;

fn hex_sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// 64자 소문자 16진수인가
fn is_sha(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 페이지 폴더의 자산 키 목록 (`assets/<id>/<이름>`). 링크·폴더·이름 형식이 틀린 것·상한 초과는 뺀다
pub fn local_assets(root: &Path, page_id: &str) -> Vec<String> {
    let dir = root.join(ASSETS_DIR).join(page_id);
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let key = format!("{ASSETS_DIR}/{page_id}/{}", e.file_name().to_string_lossy());
            let meta = fs::symlink_metadata(e.path()).ok()?;
            let ok =
                meta.is_file() && meta.len() <= REMOTE_ASSET_CAP && parse_asset_path(&key).is_ok();
            ok.then_some(key)
        })
        .collect();
    out.sort();
    out
}

/// 원격 파일 이름: 원본 이름의 확장자를 소문자로 쓴다. 맞지 않으면 `bin`
fn remote_file_name(key: &str, sha: &str) -> String {
    let name = key.rsplit('/').next().unwrap_or("");
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .filter(|e| {
            (1..=10).contains(&e.len())
                && e.bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        })
        .unwrap_or_else(|| "bin".to_owned());
    format!("{sha}.{ext}")
}

fn remote_path(ws_dir: &Path, key: &str, sha: &str) -> std::path::PathBuf {
    ws_dir.join(ASSETS_DIR).join(remote_file_name(key, sha))
}

/// 로컬 자산 하나를 원격에 올린다. 이미 같은 내용이 있으면 그대로 둔다.
/// 반환: (sha256, 새로 올렸는가)
pub fn upload(ws_dir: &Path, root: &Path, key: &str) -> Result<(String, bool)> {
    let bytes = fs::read(root.join(key))?;
    let sha = hex_sha(&bytes);
    remote::ensure_real_dir(&ws_dir.join(ASSETS_DIR))?;
    let path = remote_path(ws_dir, key, &sha);
    let existed = fs::symlink_metadata(&path).is_ok();
    remote::write_immutable(&path, &bytes)?;
    Ok((sha, !existed))
}

/// 원격 자산 하나를 받는다. 해시가 맞아야 쓴다. 이미 로컬에 있으면 건드리지 않는다.
/// 반환: 새로 썼는가. 형식이 틀리거나 원격에 없거나 해시가 다르면 오류
pub fn download(ws_dir: &Path, root: &Path, key: &str, sha: &str) -> Result<bool> {
    let (id, _) = parse_asset_path(key)?;
    if !is_sha(sha) {
        return Err(Problem::BadRemote.error());
    }
    let assets_dir = root.join(ASSETS_DIR).join(id);
    if fs::symlink_metadata(&assets_dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(StorageError::new("symlink", "링크 폴더에는 쓰지 않아요"));
    }
    let dest = root.join(key);
    if fs::symlink_metadata(&dest).is_ok() {
        return Ok(false);
    }
    let bytes = remote::read_capped(&remote_path(ws_dir, key, sha), REMOTE_ASSET_CAP)?
        .ok_or_else(|| Problem::BadRemote.error())?;
    if hex_sha(&bytes) != sha {
        return Err(Problem::BadRemote.error());
    }
    fs::create_dir_all(&assets_dir)?;
    storage::atomic_write(&dest, &bytes)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "01JD0000000000000000000001";

    #[test]
    fn remote_name_uses_lowercase_extension_or_bin() {
        let sha = "a".repeat(64);
        assert_eq!(
            remote_file_name(&format!("assets/{ID}/img-1.PNG"), &sha),
            format!("{sha}.png")
        );
        assert_eq!(
            remote_file_name(&format!("assets/{ID}/noext"), &sha),
            format!("{sha}.bin")
        );
        assert_eq!(
            remote_file_name(&format!("assets/{ID}/x.toolongextension"), &sha),
            format!("{sha}.bin")
        );
    }

    #[test]
    fn local_assets_list_only_plain_valid_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("assets").join(ID);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("img-1.png"), b"a").unwrap();
        fs::write(dir.join(".hidden.tmp"), b"b").unwrap();
        fs::write(dir.join("bad name!.png"), b"c").unwrap();
        assert_eq!(
            local_assets(tmp.path(), ID),
            vec![format!("assets/{ID}/img-1.png")]
        );
        assert!(local_assets(tmp.path(), "01JD0000000000000000000009").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn local_assets_skip_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("secret.txt");
        fs::write(&outside, b"s").unwrap();
        let dir = tmp.path().join("assets").join(ID);
        fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("link.txt")).unwrap();
        assert!(local_assets(tmp.path(), ID).is_empty());
    }

    #[test]
    fn download_checks_hash_and_names_and_skips_existing() {
        let tmp = tempfile::tempdir().unwrap();
        let ws_dir = tmp.path().join("remote");
        let root = tmp.path().join("ws");
        fs::create_dir_all(ws_dir.join(ASSETS_DIR)).unwrap();
        fs::create_dir_all(root.join(ASSETS_DIR)).unwrap();
        let bytes = b"hello image".to_vec();
        let sha = hex_sha(&bytes);
        let key = format!("assets/{ID}/a.png");
        fs::write(ws_dir.join(ASSETS_DIR).join(format!("{sha}.png")), &bytes).unwrap();

        // 해시가 다른 내용이면 쓰지 않는다
        let wrong = "b".repeat(64);
        fs::write(ws_dir.join(ASSETS_DIR).join(format!("{wrong}.png")), &bytes).unwrap();
        assert!(download(&ws_dir, &root, &key, &wrong).is_err());
        assert!(!root.join(&key).exists());

        // 경로 조각이 든 키는 거절한다
        assert!(download(&ws_dir, &root, &format!("assets/{ID}/../x.png"), &sha).is_err());

        assert!(download(&ws_dir, &root, &key, &sha).unwrap());
        assert_eq!(fs::read(root.join(&key)).unwrap(), bytes);
        // 이미 있으면 다시 쓰지 않는다
        assert!(!download(&ws_dir, &root, &key, &sha).unwrap());
    }
}
