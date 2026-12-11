//! 원격 폴더 형식과 검사 (docs/product/sync.md §4, §10).
//!
//! 원격 파일은 모두 믿지 않는다: 심볼릭 링크 거부, 크기 상한, 이름 형식 검사, 파싱 실패는 건너뛰기.
//! 파일 I/O는 이 모듈과 `sync/mod.rs`에서만 한다.

use crate::mcp::tools::now_iso;
use crate::storage::{self, Result, StorageError, is_valid_id};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 사용자가 고른 폴더 아래에 만드는 동기화 폴더 이름
use super::crypt;

pub const REMOTE_DIR: &str = "CetusNote-sync";
/// 원격 형식 버전 (major.minor). major가 다르면 읽지 않는다
pub const FORMAT: &str = "1.0";
/// sync.json · 기기 파일 상한
pub const SMALL_JSON_CAP: u64 = 64 * 1024;
/// 일지 조각 상한 (§10)
pub const LOG_CAP: u64 = 1024 * 1024;
/// 리비전: 페이지 원문과 gzip 각각의 상한 (기존 페이지 읽기 상한)
pub const REV_CAP: u64 = 16 * 1024 * 1024;
/// 기기 이름 최대 글자 수
pub const DEVICE_NAME_MAX: usize = 60;
/// 자산 확장자 최대 길이. 첨부(EDIT-31)는 종류를 가리지 않으므로 목록 대신 모양만 본다
const ASSET_EXT_MAX: usize = 10;

/// 원격 폴더를 쓸 수 없는 이유. 이름은 프런트엔드 `SyncProbeProblem`과 같다
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Problem {
    NotDir,
    Symlink,
    NotWritable,
    InsideWorkspace,
    BadRemote,
}

impl Problem {
    pub fn code(self) -> &'static str {
        match self {
            Self::NotDir => "sync_not_dir",
            Self::Symlink => "sync_symlink",
            Self::NotWritable => "sync_not_writable",
            Self::InsideWorkspace => "sync_inside_workspace",
            Self::BadRemote => "sync_bad_remote",
        }
    }

    pub fn error(self) -> StorageError {
        let message = match self {
            Self::NotDir => "선택한 곳이 폴더가 아니거나 없어요",
            Self::Symlink => "바로가기(심볼릭 링크) 폴더는 쓸 수 없어요",
            Self::NotWritable => "이 폴더에 쓸 수 없어요. 쓰기 권한을 확인해 주세요",
            Self::InsideWorkspace => "워크스페이스와 겹치는 폴더는 쓸 수 없어요",
            Self::BadRemote => "동기화 폴더의 정보를 읽을 수 없거나 이 워크스페이스와 맞지 않아요",
        };
        StorageError::new(self.code(), message)
    }
}

/// 원격 폴더의 기기 하나 (`devices/<deviceId>.json`에서 읽는다)
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncDevice {
    pub device_id: String,
    pub name: String,
    pub last_seen_at: Option<String>,
    pub current: bool,
    /// 편집 중 힌트 (§6.3): 이 기기가 지금 편집 중인 페이지 id와 그 시각. 없으면 null
    pub editing: Option<String>,
    pub editing_at: Option<String>,
}

fn too_large() -> StorageError {
    StorageError::new("too_large", "파일이 너무 커서 읽지 않았어요")
}

fn nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn major(format: &str) -> Option<u64> {
    format.split('.').next()?.parse().ok()
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

// ---------------------------------------------------------------------------
// 원격 폴더 검사 (연결 전 · 설정 화면)
// ---------------------------------------------------------------------------

/// 고른 폴더를 동기화 대상으로 쓸 수 있는지 본다. 문제가 없으면 None.
/// 통과하면 쓰기·rename 시험 파일을 지운다.
pub fn probe(remote: &Path, workspace: &Path) -> Option<Problem> {
    let Ok(meta) = fs::symlink_metadata(remote) else {
        return Some(Problem::NotDir);
    };
    if meta.file_type().is_symlink() {
        return Some(Problem::Symlink);
    }
    if !meta.is_dir() {
        return Some(Problem::NotDir);
    }
    if overlaps(remote, workspace) {
        return Some(Problem::InsideWorkspace);
    }
    // 동기화 폴더 이름이 다른 종류(파일·링크)로 있으면 우리 폴더가 아니다
    let existing = fs::symlink_metadata(remote.join(REMOTE_DIR));
    if existing.is_ok_and(|m| !m.is_dir() || m.file_type().is_symlink()) {
        return Some(Problem::BadRemote);
    }
    if !write_probe(remote) {
        return Some(Problem::NotWritable);
    }
    None
}

/// 두 경로가 같거나 한쪽이 다른 쪽 안에 있는가
fn overlaps(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a.starts_with(&b) || b.starts_with(&a),
        _ => false,
    }
}

/// 임시 파일을 쓰고 이름을 바꾼 뒤 지운다 (원자적 쓰기와 같은 경로)
fn write_probe(dir: &Path) -> bool {
    let stamp = nanos();
    let tmp = dir.join(format!(".cetusnote-probe-{stamp}.tmp"));
    let done = dir.join(format!(".cetusnote-probe-{stamp}.ok"));
    let ok = (|| -> io::Result<()> {
        let mut f = File::create_new(&tmp)?;
        f.write_all(b"ok")?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, &done)
    })()
    .is_ok();
    let _ = fs::remove_file(&tmp);
    let _ = fs::remove_file(&done);
    ok
}

// ---------------------------------------------------------------------------
// 읽기·쓰기 기본 (심볼릭 링크 거부 · 상한 · 불변 쓰기)
// ---------------------------------------------------------------------------

/// 원격 파일 하나를 읽는 시간 상한 (§6.4·§10: 파일 온디맨드·느린 NAS). 넘으면 `sync_timeout`
pub const READ_TIMEOUT: Duration = Duration::from_secs(10);

/// 일을 다른 스레드에서 돌리고 `limit`까지만 기다린다. 넘으면 `sync_timeout`을 돌려주고
/// 그 스레드는 끝날 때까지 혼자 돌게 둔다(멈춘 파일 시스템 호출은 중간에 끊을 수 없다)
pub fn with_timeout<T: Send + 'static>(
    limit: Duration,
    job: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("sync-read".to_owned())
        .spawn(move || {
            let _ = tx.send(job());
        })
        .map_err(StorageError::from)?;
    match rx.recv_timeout(limit) {
        Ok(r) => r,
        Err(_) => Err(StorageError::new(
            "sync_timeout",
            "원격 파일을 읽는 데 너무 오래 걸려요",
        )),
    }
}

/// 원격 파일 읽기. 없으면 None. 심볼릭 링크와 상한 초과는 오류로 돌려준다. 10초 넘게 걸리면 `sync_timeout`
pub fn read_capped(path: &Path, cap: u64) -> Result<Option<Vec<u8>>> {
    // 상한은 평문 기준. 암호문은 머리글·태그만큼 더 클 수 있다
    let owned = path.to_path_buf();
    let raw_cap = cap + crypt::OVERHEAD as u64;
    let Some(raw) = with_timeout(READ_TIMEOUT, move || read_capped_now(&owned, raw_cap))? else {
        return Ok(None);
    };
    let plain = crypt::open_for(path, raw)?;
    if plain.len() as u64 > cap {
        return Err(too_large());
    }
    Ok(Some(plain))
}

fn read_capped_now(path: &Path, cap: u64) -> Result<Option<Vec<u8>>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    if meta.file_type().is_symlink() {
        return Err(Problem::Symlink.error());
    }
    if !meta.is_file() {
        return Err(Problem::BadRemote.error());
    }
    if meta.len() > cap {
        return Err(too_large());
    }
    let mut buf = Vec::new();
    File::open(path)?.take(cap + 1).read_to_end(&mut buf)?;
    if buf.len() as u64 > cap {
        return Err(too_large());
    }
    Ok(Some(buf))
}

/// 원격 JSON 파일 읽기. 파싱 실패는 `sync_bad_remote`
pub fn read_remote_json(path: &Path, cap: u64) -> Result<Option<Value>> {
    match read_capped(path, cap)? {
        Some(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| Problem::BadRemote.error()),
        None => Ok(None),
    }
}

/// 이미 있으면 같은 바이트인지만 본다. 다르면 `sync_exists`
fn check_same(path: &Path, bytes: &[u8]) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Err(Problem::Symlink.error());
    }
    // 암호화 파일은 풀어서 평문끼리 비교한다 (봉투는 쓸 때마다 nonce가 달라 바이트가 다르다)
    if crypt::open_for(path, fs::read(path)?)? == bytes {
        return Ok(());
    }
    Err(StorageError::new(
        "sync_exists",
        "같은 이름의 다른 내용이 이미 있어요",
    ))
}

/// 불변 파일 쓰기 (§4 원칙: 공유 파일은 한 번 쓰면 바꾸지 않는다).
/// 같은 내용이 이미 있으면 그대로 두고, 다른 내용이 있으면 `sync_exists`로 거절한다.
/// 임시 파일을 하드 링크로 게시해 있는 파일을 덮어쓰지 않는다.
pub fn write_immutable(path: &Path, bytes: &[u8]) -> Result<()> {
    if fs::symlink_metadata(path).is_ok() {
        return check_same(path, bytes);
    }
    let on_disk = crypt::seal_for(path, bytes)?;
    let dir = path
        .parent()
        .ok_or_else(|| StorageError::new("io", "상위 폴더 없음"))?;
    let name = path
        .file_name()
        .ok_or_else(|| StorageError::new("io", "파일 이름 없음"))?
        .to_string_lossy()
        .into_owned();
    let tmp = dir.join(format!(".{name}.{}.tmp", nanos()));
    let written = (|| -> io::Result<()> {
        let mut f = File::create_new(&tmp)?;
        f.write_all(&on_disk)?;
        f.sync_all()
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    let published: Result<()> = match fs::hard_link(&tmp, path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => check_same(path, bytes),
        // 하드 링크를 지원하지 않는 폴더(일부 네트워크·클라우드 드라이브): 없을 때만 이름을 바꾼다
        Err(_) if fs::symlink_metadata(path).is_ok() => check_same(path, bytes),
        Err(_) => fs::rename(&tmp, path).map_err(StorageError::from),
    };
    let _ = fs::remove_file(&tmp);
    published
}

/// 바뀌는 JSON(기기 파일)을 원자적으로 쓴다. 암호화 쓰기가 켜졌으면 봉한다.
pub fn write_mutable_json(path: &Path, value: &Value) -> Result<()> {
    let mut plain = serde_json::to_vec_pretty(value)?;
    plain.push(b'\n');
    let on_disk = crypt::seal_for(path, &plain)?;
    storage::atomic_write(path, &on_disk)?;
    Ok(())
}

/// `sync.json`의 형식 판: 1.0은 평문 원격, 2.0은 암호화 원격 (encryption 항목이 있을 때만)
fn sync_format_ok(v: &Value) -> bool {
    let encrypted = v.get("encryption").is_some_and(|e| !e.is_null());
    match v.get("format").and_then(Value::as_str).and_then(major) {
        Some(1) => !encrypted,
        Some(2) => encrypted,
        _ => false,
    }
}

/// 실제 폴더를 확인하고 없으면 만든다. 심볼릭 링크·파일이면 거부한다
pub fn ensure_real_dir(p: &Path) -> Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.file_type().is_symlink() => Err(Problem::Symlink.error()),
        Ok(m) if m.is_dir() => Ok(()),
        Ok(_) => Err(Problem::BadRemote.error()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fs::create_dir(p)?;
            Ok(())
        }
        Err(e) => Err(e.into()),
    }
}

// ---------------------------------------------------------------------------
// 이름 검사 (원격에서 읽는 이름은 모두 여기서 거른다)
// ---------------------------------------------------------------------------

/// 기기 이름: 앞뒤 공백을 뗀 뒤 1~60자, 조절 문자(줄바꿈 등) 없음
pub fn validate_device_name(name: &str) -> Result<String> {
    let t = name.trim();
    if t.is_empty() || t.chars().count() > DEVICE_NAME_MAX || t.chars().any(|c| c.is_control()) {
        return Err(StorageError::new(
            "sync_bad_name",
            "기기 이름은 1~60자로, 줄바꿈 없이 써 주세요",
        ));
    }
    Ok(t.to_owned())
}

/// 기본 기기 이름 (§9): macOS는 「컴퓨터 이름」(시스템 설정 › 일반 › 정보), 그 밖은 호스트 이름에서 `.local`을 뗀 것
pub fn default_device_name() -> String {
    if let Some(name) = computer_name() {
        return display_name(&name);
    }
    display_name(&gethostname::gethostname().to_string_lossy())
}

#[cfg(target_os = "macos")]
fn computer_name() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/scutil")
        .args(["--get", "ComputerName"])
        .output()
        .ok()?;
    let name = String::from_utf8(out.stdout).ok()?;
    let name = name.trim();
    (out.status.success() && !name.is_empty()).then(|| name.to_owned())
}

#[cfg(not(target_os = "macos"))]
fn computer_name() -> Option<String> {
    None
}

fn display_name(host: &str) -> String {
    let name = host.strip_suffix(".local").unwrap_or(host).trim();
    validate_device_name(name).unwrap_or_else(|_| "이 기기".to_owned())
}

/// 리비전 이름 `<ULID>-<기기 앞 6자>`: 소문자·숫자 6자 (§4)
pub fn is_valid_rev(rev: &str) -> bool {
    rev.len() == 33
        && rev.get(..26).is_some_and(is_valid_id)
        && rev.get(26..27) == Some("-")
        && rev.get(27..).is_some_and(|s| {
            s.bytes()
                .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        })
}

/// 자산 이름 `<sha256 hex 64자>.<확장자>` (§4, §10). 확장자는 소문자·숫자 1~10자 —
/// 로컬 첨부와 같이 종류는 막지 않는다(실행형 파일은 열 때 로컬 확인을 거친다)
#[allow(dead_code)] // SYNC-03(자산 받기)에서 쓴다
pub fn is_valid_asset_name(name: &str) -> bool {
    let Some((stem, ext)) = name.split_once('.') else {
        return false;
    };
    stem.len() == 64
        && stem
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && (1..=ASSET_EXT_MAX).contains(&ext.len())
        && ext
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
}

/// 일지 조각 이름 `<seq 12자리>.json`
#[allow(dead_code)] // SYNC-03(일지 읽기·쓰기)에서 쓴다
pub fn is_valid_seq_name(name: &str) -> bool {
    name.strip_suffix(".json")
        .is_some_and(|s| s.len() == 12 && s.bytes().all(|b| b.is_ascii_digit()))
}

// ---------------------------------------------------------------------------
// 워크스페이스 폴더 · sync.json · 기기 파일
// ---------------------------------------------------------------------------

/// `<원격>/CetusNote-sync/<workspaceId>`
pub fn workspace_dir(remote: &Path, workspace_id: &str) -> PathBuf {
    remote.join(REMOTE_DIR).join(workspace_id)
}

/// 워크스페이스 폴더를 읽을 수 있는가 (실제 폴더이고 목록을 읽을 수 있다)
pub fn is_readable_dir(dir: &Path) -> bool {
    fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) && fs::read_dir(dir).is_ok()
}

fn check_sync_json(v: &Value, workspace_id: &str) -> Result<()> {
    let format_ok = sync_format_ok(v);
    let id_ok = v.get("workspaceId").and_then(Value::as_str) == Some(workspace_id);
    if format_ok && id_ok {
        Ok(())
    } else {
        Err(Problem::BadRemote.error())
    }
}

/// 원격 워크스페이스 폴더를 준비한다: `sync.json`(없으면 만든다), `devices/`, `log/`.
/// 이미 있으면 `sync.json`의 형식 major와 workspaceId가 맞아야 한다.
pub fn create_workspace(
    remote: &Path,
    workspace_id: &str,
    created_at: &str,
    name: &str,
) -> Result<PathBuf> {
    if !is_valid_id(workspace_id) {
        return Err(StorageError::new("invalid_id", "잘못된 워크스페이스 id"));
    }
    let base = remote.join(REMOTE_DIR);
    let dir = base.join(workspace_id);
    ensure_real_dir(&base)?;
    ensure_real_dir(&dir)?;
    let sync_json = dir.join("sync.json");
    match read_remote_json(&sync_json, SMALL_JSON_CAP)? {
        Some(v) => check_sync_json(&v, workspace_id)?,
        None => {
            let body = json!({
                "format": FORMAT,
                "workspaceId": workspace_id,
                "createdAt": created_at,
                "name": name,
                "encryption": null,
            });
            write_immutable(&sync_json, &to_bytes(&body)?)?;
        }
    }
    ensure_real_dir(&dir.join("devices"))?;
    ensure_real_dir(&dir.join("log"))?;
    Ok(dir)
}

/// 이미 있는 워크스페이스 폴더에 붙는다 (처음 연결 · 기존 워크스페이스 고르기).
/// `sync.json`이 있어야 하고 형식 major와 workspaceId가 맞아야 한다. 아니면 `sync_bad_remote`.
pub fn join_workspace(remote: &Path, workspace_id: &str) -> Result<PathBuf> {
    if !is_valid_id(workspace_id) {
        return Err(Problem::BadRemote.error());
    }
    let dir = remote.join(REMOTE_DIR).join(workspace_id);
    match fs::symlink_metadata(&dir) {
        Ok(m) if m.file_type().is_symlink() => return Err(Problem::Symlink.error()),
        Ok(m) if m.is_dir() => {}
        _ => return Err(Problem::BadRemote.error()),
    }
    let v = read_remote_json(&dir.join("sync.json"), SMALL_JSON_CAP)?
        .ok_or_else(|| Problem::BadRemote.error())?;
    check_sync_json(&v, workspace_id)?;
    ensure_real_dir(&dir.join("devices"))?;
    ensure_real_dir(&dir.join("log"))?;
    Ok(dir)
}

/// 원격 폴더 안의 워크스페이스 한 개 (연결 전 고르기 화면용, 읽기 전용)
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRemoteWorkspace {
    pub workspace_id: String,
    pub name: Option<String>,
    pub created_at: Option<String>,
    /// 기기 이름 목록
    pub devices: Vec<String>,
}

/// 표시할 워크스페이스 이름. 암호화된 원격은 키가 있을 때만 푼다. 키가 없으면 None(화면은 「암호화된 워크스페이스」).
fn workspace_name(dir: &Path, id: &str, v: &Value) -> Option<String> {
    let name = match crypt::parse_sync_encryption(v).ok().flatten() {
        Some(enc) => {
            let sealed = enc.name?;
            let key = crypt::get(dir)
                .map(|e| e.key)
                .filter(|k| k.key_id_hex() == enc.params.key_id)
                .or_else(|| {
                    crypt::load_key(crypt::KEYCHAIN_SERVICE, id, &enc.params.key_id)
                        .ok()
                        .flatten()
                })?;
            crypt::open_name(&key, &sealed).ok()?
        }
        None => v.get("name").and_then(Value::as_str)?.to_owned(),
    };
    Some(name).filter(|n| !n.trim().is_empty())
}

/// 원격 폴더의 워크스페이스 목록. `sync.json`이 맞는 것만 본다. 링크·깨진 것은 건너뛴다
pub fn list_workspaces(remote: &Path) -> Vec<SyncRemoteWorkspace> {
    let Ok(entries) = fs::read_dir(remote.join(REMOTE_DIR)) else {
        return Vec::new();
    };
    let mut out: Vec<SyncRemoteWorkspace> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            let dir = e.path();
            if !is_valid_id(&id) || !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
                return None;
            }
            let v = read_remote_json(&dir.join("sync.json"), SMALL_JSON_CAP).ok()??;
            check_sync_json(&v, &id).ok()?;
            Some(SyncRemoteWorkspace {
                name: workspace_name(&dir, &id, &v),
                created_at: v
                    .get("createdAt")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                devices: list_devices(&dir, "").into_iter().map(|d| d.name).collect(),
                workspace_id: id,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then(a.workspace_id.cmp(&b.workspace_id))
    });
    out
}

/// 기기의 일지 폴더 `log/<deviceId>/`를 만든다
pub fn create_log_dir(ws_dir: &Path, device_id: &str) -> Result<()> {
    check_id(device_id)?;
    ensure_real_dir(&ws_dir.join("log").join(device_id))
}

fn check_id(id: &str) -> Result<()> {
    if is_valid_id(id) {
        Ok(())
    } else {
        Err(StorageError::new("invalid_id", "잘못된 기기 id"))
    }
}

fn to_bytes(v: &Value) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec_pretty(v)?;
    bytes.push(b'\n');
    Ok(bytes)
}

/// 기기 파일 모양 (§4 `devices/<deviceId>.json`)
pub fn device_file(
    device_id: &str,
    name: &str,
    last_seq: u64,
    clock: u64,
    last_seen_at: Option<&str>,
) -> Value {
    json!({
        "format": FORMAT,
        "deviceId": device_id,
        "name": name,
        "lastSeq": last_seq,
        "clock": clock,
        "editing": null,
        "lastSeenAt": last_seen_at,
    })
}

fn device_path(ws_dir: &Path, device_id: &str) -> Result<PathBuf> {
    check_id(device_id)?;
    Ok(ws_dir.join("devices").join(format!("{device_id}.json")))
}

/// 자기 기기 파일을 새로 쓴다 (원자적 쓰기). 이 기기만 쓴다.
/// 새 값에 `removed`가 없으면 파일에 있던 제거 기록(SYNC-08)을 이어 쓴다
pub fn write_device(ws_dir: &Path, device_id: &str, value: &Value) -> Result<()> {
    let path = device_path(ws_dir, device_id)?;
    let mut value = value.clone();
    if value.get("removed").is_none()
        && let Some(prev) = read_remote_json(&path, SMALL_JSON_CAP).ok().flatten()
        && let (Some(removed), Some(obj)) = (prev.get("removed").cloned(), value.as_object_mut())
    {
        obj.insert("removed".to_owned(), removed);
    }
    write_mutable_json(&path, &value)
}

/// 모든 기기 파일의 `removed` 합집합 (제거된 기기 id 목록). 잘못된 항목은 버린다
pub fn removed_ids(ws_dir: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let Ok(entries) = fs::read_dir(ws_dir.join("devices")) else {
        return out;
    };
    for e in entries.flatten() {
        let Some(id) = e
            .file_name()
            .to_string_lossy()
            .strip_suffix(".json")
            .map(str::to_owned)
        else {
            continue;
        };
        if !is_valid_id(&id) {
            continue;
        }
        let Ok(Some(v)) = read_remote_json(&e.path(), SMALL_JSON_CAP) else {
            continue;
        };
        if let Some(obj) = v.get("removed").and_then(Value::as_object) {
            out.extend(obj.keys().filter(|k| is_valid_id(k)).cloned());
        }
    }
    out
}

/// 자기 기기 파일의 `removed`에 `removed_id`를 적는다 (SYNC-08 기기 제거). 파일이 없으면 만든다.
/// 깨졌으면 건드리지 않고 거절한다
pub fn set_removed(
    ws_dir: &Path,
    own_id: &str,
    name: &str,
    removed_id: &str,
    at: &str,
) -> Result<()> {
    let path = device_path(ws_dir, own_id)?;
    let mut value = match read_remote_json(&path, SMALL_JSON_CAP)? {
        Some(v) => {
            if v.get("deviceId").and_then(Value::as_str) != Some(own_id) {
                return Err(Problem::BadRemote.error());
            }
            v
        }
        None => device_file(own_id, name, 0, 0, Some(at)),
    };
    let obj = value
        .as_object_mut()
        .ok_or_else(|| Problem::BadRemote.error())?;
    let removed = obj
        .entry("removed")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| Problem::BadRemote.error())?;
    removed.insert(removed_id.to_owned(), json!(at));
    write_mutable_json(&path, &value)
}

/// 자기 기기 파일의 이름만 바꾼다. 없으면 새로 만들고, 깨졌으면 건드리지 않고 거절한다
pub fn rename_device(ws_dir: &Path, device_id: &str, name: &str) -> Result<()> {
    let path = device_path(ws_dir, device_id)?;
    let value = match read_remote_json(&path, SMALL_JSON_CAP)? {
        Some(mut v) => {
            let obj = v
                .as_object_mut()
                .ok_or_else(|| Problem::BadRemote.error())?;
            if obj.get("deviceId").and_then(Value::as_str) != Some(device_id) {
                return Err(Problem::BadRemote.error());
            }
            obj.insert("name".to_owned(), json!(name));
            v
        }
        None => device_file(device_id, name, 0, 0, Some(&now_iso())),
    };
    write_mutable_json(&path, &value)
}

/// 자기 기기 파일의 편집 중 힌트만 고친다 (§6.3). `None`이면 지운다.
/// 파일이 없으면 지우는 것은 할 일이 없고, 적는 것은 기본 기기 파일을 만든다. 깨졌으면 건드리지 않고 거절한다
pub fn set_editing(
    ws_dir: &Path,
    device_id: &str,
    name: &str,
    editing: Option<Value>,
) -> Result<()> {
    let path = device_path(ws_dir, device_id)?;
    let value = match read_remote_json(&path, SMALL_JSON_CAP)? {
        Some(mut v) => {
            let obj = v
                .as_object_mut()
                .ok_or_else(|| Problem::BadRemote.error())?;
            if obj.get("deviceId").and_then(Value::as_str) != Some(device_id) {
                return Err(Problem::BadRemote.error());
            }
            obj.insert("editing".to_owned(), editing.unwrap_or(Value::Null));
            v
        }
        None if editing.is_none() => return Ok(()),
        None => {
            let mut v = device_file(device_id, name, 0, 0, Some(&now_iso()));
            v["editing"] = editing.unwrap_or(Value::Null);
            v
        }
    };
    write_mutable_json(&path, &value)
}

/// 기기 파일 하나를 읽는다. 이름·형식·id가 맞지 않으면 오류
fn read_device(path: &Path, id: &str) -> Result<SyncDevice> {
    let bad = || Problem::BadRemote.error();
    let v = read_remote_json(path, SMALL_JSON_CAP)?.ok_or_else(bad)?;
    // 기기 파일은 평문·암호화 원격 모두 1 또는 2 판을 받는다 (내용은 파일마다 복호화로 가린다)
    let format_ok = v
        .get("format")
        .and_then(Value::as_str)
        .is_some_and(|f| matches!(major(f), Some(1 | 2)));
    if !format_ok || v.get("deviceId").and_then(Value::as_str) != Some(id) {
        return Err(bad());
    }
    let name = validate_device_name(v.get("name").and_then(Value::as_str).ok_or_else(bad)?)?;
    // editing은 선택 항목이다. 없거나 모양이 틀리면 힌트만 없는 것으로 본다 (기기 목록은 그대로)
    let hint = v.get("editing").and_then(|e| {
        let page = e
            .get("pageId")
            .and_then(Value::as_str)
            .filter(|p| is_valid_id(p))?;
        let at = e.get("at").and_then(Value::as_str)?;
        Some((page.to_owned(), at.to_owned()))
    });
    Ok(SyncDevice {
        device_id: id.to_owned(),
        name,
        last_seen_at: v
            .get("lastSeenAt")
            .and_then(Value::as_str)
            .map(str::to_owned),
        current: false,
        editing: hint.as_ref().map(|(p, _)| p.clone()),
        editing_at: hint.map(|(_, at)| at),
    })
}

/// 원격의 기기 목록. 잘못된 파일·상한을 넘는 파일·심볼릭 링크는 건너뛴다.
/// `current`는 이 기기의 id와 같은 항목에만 켠다. 이름순으로 정렬한다.
pub fn list_devices(ws_dir: &Path, current: &str) -> Vec<SyncDevice> {
    let Ok(entries) = fs::read_dir(ws_dir.join("devices")) else {
        return Vec::new();
    };
    // 제거된 기기는 목록에서 뺀다 (SYNC-08)
    let removed = removed_ids(ws_dir);
    let mut out: Vec<SyncDevice> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let file = e.file_name().to_string_lossy().into_owned();
            let id = file.strip_suffix(".json")?;
            if !is_valid_id(id) || removed.contains(id) {
                return None;
            }
            match read_device(&e.path(), id) {
                Ok(d) => Some(d),
                Err(err) => {
                    eprintln!("기기 파일을 건너뛰었어요: {file} ({})", err.code);
                    None
                }
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name).then(a.device_id.cmp(&b.device_id)));
    for d in &mut out {
        d.current = d.device_id == current;
    }
    out
}

// ---------------------------------------------------------------------------
// 일지 조각 · 리비전 (SYNC-03에서 쓴다. 형식과 상한만 여기서 맞춘다)
// ---------------------------------------------------------------------------

/// 일지 조각 쓰기 (`log/<deviceId>/<seq 12자리>.json`, 불변, 1 MiB 이하)
pub fn write_log_fragment(
    ws_dir: &Path,
    device_id: &str,
    seq: u64,
    fragment: &Value,
) -> Result<()> {
    check_id(device_id)?;
    if seq >= 1_000_000_000_000 {
        return Err(StorageError::new("invalid_json", "일지 번호가 너무 커요"));
    }
    let bytes = serde_json::to_vec(fragment)?;
    if bytes.len() as u64 > LOG_CAP {
        return Err(too_large());
    }
    let path = ws_dir
        .join("log")
        .join(device_id)
        .join(format!("{seq:012}.json"));
    // 일지 폴더가 없으면 만든다 (연결 뒤 지워졌거나, 예전 앱이 새 기기 id만 남긴 경우)
    create_log_dir(ws_dir, device_id)?;
    write_immutable(&path, &bytes)
}

/// 일지 조각 읽기. 없으면 None
pub fn read_log_fragment(ws_dir: &Path, device_id: &str, seq: u64) -> Result<Option<Value>> {
    check_id(device_id)?;
    let path = ws_dir
        .join("log")
        .join(device_id)
        .join(format!("{seq:012}.json"));
    read_remote_json(&path, LOG_CAP)
}

/// 리비전 쓰기 (`revs/<pageId>/<rev>.json.gz`, 불변 gzip, §4 봉투).
/// `envelope`에 rev·parents·deviceId 등을 넣고, 여기서 `hash`(페이지 직렬화 바이트의 sha256)와 `page`를 채운다.
/// 반환값은 해시 문자열이다.
pub fn write_rev(
    ws_dir: &Path,
    page_id: &str,
    rev: &str,
    mut envelope: Map<String, Value>,
    page: &Value,
) -> Result<String> {
    check_id(page_id)?;
    if !is_valid_rev(rev) {
        return Err(StorageError::new("invalid_id", "잘못된 리비전 이름"));
    }
    let page_bytes = serde_json::to_vec(page)?;
    if page_bytes.len() as u64 > REV_CAP {
        return Err(too_large());
    }
    let hash = sha256_hex(&page_bytes);
    envelope.insert("rev".to_owned(), json!(rev));
    envelope.insert("hash".to_owned(), json!(hash));
    envelope.insert("page".to_owned(), page.clone());
    let json_bytes = serde_json::to_vec(&Value::Object(envelope))?;
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(&json_bytes)?;
    let gz = enc.finish()?;
    if gz.len() as u64 > REV_CAP {
        return Err(too_large());
    }
    let dir = ws_dir.join("revs").join(page_id);
    fs::create_dir_all(&dir)?;
    write_immutable(&dir.join(format!("{rev}.json.gz")), &gz)?;
    Ok(hash)
}

/// 리비전 읽기. gzip을 풀고 봉투의 `hash`가 `page`와 맞는지 확인한다. 없으면 None.
/// 맞지 않으면 `sync_bad_remote` (호출하는 쪽은 버리고 다음 주기에 다시 받는다, §10)
pub fn read_rev(ws_dir: &Path, page_id: &str, rev: &str) -> Result<Option<Value>> {
    check_id(page_id)?;
    if !is_valid_rev(rev) {
        return Err(StorageError::new("invalid_id", "잘못된 리비전 이름"));
    }
    let path = ws_dir
        .join("revs")
        .join(page_id)
        .join(format!("{rev}.json.gz"));
    let Some(gz) = read_capped(&path, REV_CAP)? else {
        return Ok(None);
    };
    let mut raw = Vec::new();
    GzDecoder::new(&gz[..])
        .take(REV_CAP + 1)
        .read_to_end(&mut raw)
        .map_err(|_| Problem::BadRemote.error())?;
    if raw.len() as u64 > REV_CAP {
        return Err(too_large());
    }
    let env: Value = serde_json::from_slice(&raw).map_err(|_| Problem::BadRemote.error())?;
    let page = env.get("page").ok_or_else(|| Problem::BadRemote.error())?;
    let expected = env.get("hash").and_then(Value::as_str);
    if expected != Some(sha256_hex(&serde_json::to_vec(page)?).as_str()) {
        return Err(Problem::BadRemote.error());
    }
    Ok(Some(env))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::tools::new_page_id;

    const WS: &str = "01JD0000000000000000000000";
    const DEV: &str = "01JD0000000000000000000001";
    const DEV2: &str = "01JD0000000000000000000002";
    const PAGE: &str = "01JD0000000000000000000003";

    fn id() -> String {
        new_page_id().unwrap()
    }

    fn dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let remote = tmp.path().join("remote");
        let ws = tmp.path().join("ws");
        fs::create_dir_all(&remote).unwrap();
        fs::create_dir_all(&ws).unwrap();
        (tmp, remote, ws)
    }

    #[test]
    fn probe_reports_each_problem() {
        let (tmp, remote, ws) = dirs();
        assert_eq!(probe(&remote, &ws), None);
        assert_eq!(probe(&tmp.path().join("nope"), &ws), Some(Problem::NotDir));

        let file = tmp.path().join("file.txt");
        fs::write(&file, b"x").unwrap();
        assert_eq!(probe(&file, &ws), Some(Problem::NotDir));

        // 워크스페이스 안이나 워크스페이스를 감싸는 폴더
        let inside = ws.join("sub");
        fs::create_dir_all(&inside).unwrap();
        assert_eq!(probe(&inside, &ws), Some(Problem::InsideWorkspace));
        assert_eq!(probe(tmp.path(), &ws), Some(Problem::InsideWorkspace));

        // CetusNote-sync 이름이 파일이면 우리 폴더가 아니다
        fs::write(remote.join(REMOTE_DIR), b"x").unwrap();
        assert_eq!(probe(&remote, &ws), Some(Problem::BadRemote));
    }

    #[cfg(unix)]
    #[test]
    fn probe_rejects_symlink_and_unwritable() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let (tmp, remote, ws) = dirs();
        let link = tmp.path().join("link");
        symlink(&remote, &link).unwrap();
        assert_eq!(probe(&link, &ws), Some(Problem::Symlink));

        let ro = tmp.path().join("ro");
        fs::create_dir_all(&ro).unwrap();
        fs::set_permissions(&ro, fs::Permissions::from_mode(0o555)).unwrap();
        let result = probe(&ro, &ws);
        fs::set_permissions(&ro, fs::Permissions::from_mode(0o755)).unwrap();
        // 권한을 무시하는 계정(root)에서는 쓰기가 성공하므로 결과에 따라 확인한다
        if result.is_some() {
            assert_eq!(result, Some(Problem::NotWritable));
        }
    }

    #[test]
    fn probe_leaves_no_test_files() {
        let (_tmp, remote, ws) = dirs();
        assert_eq!(probe(&remote, &ws), None);
        assert_eq!(fs::read_dir(&remote).unwrap().count(), 0);
    }

    #[test]
    fn create_workspace_makes_sync_json_devices_and_log() {
        let (_tmp, remote, _ws) = dirs();
        let dir = create_workspace(&remote, WS, "2026-12-10T00:00:00.000Z", "이름").unwrap();
        let sync: Value =
            serde_json::from_slice(&fs::read(dir.join("sync.json")).unwrap()).unwrap();
        assert_eq!(sync["format"], "1.0");
        assert_eq!(sync["workspaceId"], WS);
        assert!(sync["encryption"].is_null());
        assert!(dir.join("devices").is_dir());
        assert!(dir.join("log").is_dir());
        // 두 번째 연결은 같은 sync.json을 그대로 받는다
        create_workspace(&remote, WS, "2026-12-11T00:00:00.000Z", "이름").unwrap();
    }

    #[test]
    fn reconnect_rejects_mismatched_workspace_or_unknown_major() {
        let (_tmp, remote, _ws) = dirs();
        let dir = create_workspace(&remote, WS, "t", "이름").unwrap();
        let sync = dir.join("sync.json");

        fs::write(
            &sync,
            br#"{"format":"1.0","workspaceId":"01JD0000000000000000000009"}"#,
        )
        .unwrap();
        let e = create_workspace(&remote, WS, "t", "이름").unwrap_err();
        assert_eq!(e.code, "sync_bad_remote");

        fs::write(
            &sync,
            br#"{"format":"2.0","workspaceId":"01JD0000000000000000000000"}"#,
        )
        .unwrap();
        assert_eq!(
            create_workspace(&remote, WS, "t", "이름").unwrap_err().code,
            "sync_bad_remote"
        );

        fs::write(&sync, b"{ broken").unwrap();
        assert_eq!(
            create_workspace(&remote, WS, "t", "이름").unwrap_err().code,
            "sync_bad_remote"
        );
    }

    #[test]
    fn immutable_write_refuses_to_clobber() {
        let (_tmp, remote, _ws) = dirs();
        let path = remote.join("a.bin");
        write_immutable(&path, b"one").unwrap();
        write_immutable(&path, b"one").unwrap(); // 같은 내용은 통과
        let e = write_immutable(&path, b"two").unwrap_err();
        assert_eq!(e.code, "sync_exists");
        assert_eq!(fs::read(&path).unwrap(), b"one");
        // 임시 파일이 남지 않는다
        assert_eq!(fs::read_dir(&remote).unwrap().count(), 1);
    }

    #[test]
    fn rev_round_trip_and_hash_mismatch() {
        let (_tmp, _remote, ws) = dirs();
        let rev = format!("{PAGE}-a1b2c3");
        let page = json!({"id": PAGE, "title": "안녕", "blocks": [1, 2, 3]});
        let mut env = Map::new();
        env.insert("parents".into(), json!([]));
        env.insert("deviceId".into(), json!(DEV));
        let hash = write_rev(&ws, PAGE, &rev, env, &page).unwrap();
        assert!(hash.starts_with("sha256:"));

        let back = read_rev(&ws, PAGE, &rev).unwrap().unwrap();
        assert_eq!(back["page"], page);
        assert_eq!(back["hash"], hash.as_str());
        assert_eq!(
            read_rev(&ws, PAGE, &format!("{PAGE}-zzzzzz")).unwrap(),
            None
        );

        // 내용을 바꿔 gzip을 다시 쓰면 해시가 맞지 않아 거절한다
        let mut env2 = back.clone();
        env2["page"]["title"] = json!("바뀜");
        let raw = serde_json::to_vec(&env2).unwrap();
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&raw).unwrap();
        let path = ws.join("revs").join(PAGE).join(format!("{rev}.json.gz"));
        fs::write(&path, enc.finish().unwrap()).unwrap();
        assert_eq!(
            read_rev(&ws, PAGE, &rev).unwrap_err().code,
            "sync_bad_remote"
        );
    }

    #[test]
    fn slow_read_times_out() {
        let fast = with_timeout(Duration::from_millis(500), || Ok(7)).unwrap();
        assert_eq!(fast, 7);
        let slow = with_timeout(Duration::from_millis(20), || {
            std::thread::sleep(Duration::from_millis(300));
            Ok(1)
        });
        assert_eq!(slow.unwrap_err().code, "sync_timeout");
    }

    #[test]
    fn log_fragment_creates_missing_log_dir() {
        let (_tmp, _remote, ws) = dirs();
        fs::create_dir_all(ws.join("log")).unwrap();
        write_log_fragment(&ws, DEV, 1, &json!([])).unwrap();
        assert!(ws.join("log").join(DEV).join("000000000001.json").is_file());
    }

    #[test]
    fn log_fragment_cap() {
        let (_tmp, _remote, ws) = dirs();
        fs::create_dir_all(ws.join("log").join(DEV)).unwrap();
        write_log_fragment(&ws, DEV, 1, &json!({"kind": "page"})).unwrap();
        assert_eq!(
            read_log_fragment(&ws, DEV, 1).unwrap(),
            Some(json!({"kind": "page"}))
        );
        assert_eq!(read_log_fragment(&ws, DEV, 2).unwrap(), None);

        let big = json!({"text": "a".repeat(LOG_CAP as usize)});
        assert_eq!(
            write_log_fragment(&ws, DEV, 2, &big).unwrap_err().code,
            "too_large"
        );

        // 상한을 넘는 파일은 읽지 않는다
        let path = ws.join("log").join(DEV).join(format!("{:012}.json", 3));
        fs::write(&path, vec![b' '; LOG_CAP as usize + 1]).unwrap();
        assert_eq!(
            read_log_fragment(&ws, DEV, 3).unwrap_err().code,
            "too_large"
        );
    }

    #[test]
    fn name_validators() {
        assert!(is_valid_id(WS));
        assert!(!is_valid_id("../../etc/passwd"));

        let rev = format!("{PAGE}-a1b2c3");
        assert!(is_valid_rev(&rev));
        assert!(!is_valid_rev(&format!("{PAGE}-A1B2C3")));
        assert!(!is_valid_rev(&format!("{PAGE}_a1b2c3")));
        assert!(!is_valid_rev(&format!("{PAGE}-a1b2c")));

        let hex = "a".repeat(64);
        assert!(is_valid_asset_name(&format!("{hex}.png")));
        assert!(is_valid_asset_name(&format!("{hex}.mp4")));
        assert!(!is_valid_asset_name(&format!("{hex}.PNG")));
        assert!(!is_valid_asset_name(&format!("{hex}.tar.gz")));
        assert!(!is_valid_asset_name(&format!("{hex}.")));
        assert!(!is_valid_asset_name(&format!("{hex}.verylongext1")));
        assert!(!is_valid_asset_name(&format!("{}.png", "A".repeat(64))));
        assert!(!is_valid_asset_name(&format!("{}.png", "a".repeat(63))));

        assert!(is_valid_seq_name("000000000001.json"));
        assert!(!is_valid_seq_name("1.json"));
        assert!(!is_valid_seq_name("000000000001.json.tmp"));
    }

    #[test]
    fn device_name_rules() {
        assert_eq!(validate_device_name("  맥북  ").unwrap(), "맥북");
        assert_eq!(validate_device_name("").unwrap_err().code, "sync_bad_name");
        assert_eq!(
            validate_device_name("   ").unwrap_err().code,
            "sync_bad_name"
        );
        assert!(validate_device_name(&"가".repeat(60)).is_ok());
        assert_eq!(
            validate_device_name(&"가".repeat(61)).unwrap_err().code,
            "sync_bad_name"
        );
        assert_eq!(
            validate_device_name("a\nb").unwrap_err().code,
            "sync_bad_name"
        );
        assert_eq!(
            validate_device_name("a\u{0}").unwrap_err().code,
            "sync_bad_name"
        );
    }

    #[test]
    fn default_name_drops_local_suffix() {
        assert_eq!(display_name("Chas-MacBook.local"), "Chas-MacBook");
        assert_eq!(display_name("office-pc"), "office-pc");
        assert_eq!(display_name(".local"), "이 기기");
    }

    #[test]
    fn device_list_skips_bad_files() {
        let (_tmp, remote, _ws) = dirs();
        let dir = create_workspace(&remote, WS, "t", "이름").unwrap();
        let devices = dir.join("devices");
        write_device(
            &dir,
            DEV,
            &device_file(DEV, "맥북", 0, 0, Some("2026-12-10T00:00:00.000Z")),
        )
        .unwrap();
        // 깨진 JSON
        fs::write(devices.join(format!("{DEV2}.json")), b"{ nope").unwrap();
        // 파일 이름과 deviceId가 다름
        let other = id();
        fs::write(
            devices.join(format!("{other}.json")),
            serde_json::to_vec(&device_file(DEV2, "엉뚱", 0, 0, None)).unwrap(),
        )
        .unwrap();
        // 이름이 잘못됨(줄바꿈)
        let bad_name = id();
        fs::write(
            devices.join(format!("{bad_name}.json")),
            serde_json::to_vec(&device_file(&bad_name, "a\nb", 0, 0, None)).unwrap(),
        )
        .unwrap();
        // 상한 초과
        fs::write(
            devices.join("01JD0000000000000000000005.json"),
            vec![b' '; 70_000],
        )
        .unwrap();
        // 이름 형식이 아님
        fs::write(devices.join("notes.json"), b"{}").unwrap();
        #[cfg(unix)]
        {
            let target = devices.join(format!("{DEV}.json"));
            let link_id = "01JD0000000000000000000006";
            std::os::unix::fs::symlink(&target, devices.join(format!("{link_id}.json"))).unwrap();
        }

        let list = list_devices(&dir, DEV);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].device_id, DEV);
        assert_eq!(list[0].name, "맥북");
        assert!(list[0].current);
        assert_eq!(
            list[0].last_seen_at.as_deref(),
            Some("2026-12-10T00:00:00.000Z")
        );
        assert!(list_devices(&dir, DEV2).iter().all(|d| !d.current));
    }
}
