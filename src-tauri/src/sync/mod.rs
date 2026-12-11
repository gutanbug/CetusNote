//! 폴더 동기화 설정 커맨드 (SYNC-01, docs/product/sync.md §9·§13): 원격 폴더 연결·기기 이름·기기 목록.
//! 처음 맞추기는 `first.rs`(SYNC-02), 페이지 받기·올리기는 `cycle.rs`(SYNC-03)가 한다.

pub mod assets;
pub mod checkpoint;
pub mod conflict;
#[cfg(test)]
mod conflict_tests;
#[cfg(test)]
mod converge_tests;
pub mod convert;
#[cfg(test)]
mod convert_tests;
pub mod crypt;
pub mod cycle;
pub mod first;
pub mod gc;
#[cfg(test)]
mod gc_tests;
pub mod merge;
pub mod meta;
pub mod pages;
pub mod remote;
pub mod state;

use crate::commands::{self, AppState};
use crate::i18n::{self, Text};
use crate::mcp::tools::now_iso;
use crate::storage::{Result, StorageError, is_valid_id};
use remote::{Problem, SyncDevice, SyncRemoteWorkspace};
use serde::Serialize;
use serde_json::json;
use state::LocalState;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// 설정 화면이 읽는 동기화 상태 (SyncStatus)
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub connected: bool,
    pub remote_path: Option<String>,
    pub workspace_id: Option<String>,
    pub device_id: Option<String>,
    pub device_name: String,
    /// 연결돼 있고 원격 워크스페이스 폴더를 지금 읽을 수 있는가
    pub reachable: bool,
    /// 처음 맞추기(SYNC-02)를 끝냈는가
    pub initialized: bool,
    /// 마지막으로 동기화를 끝낸 시각 (SYNC-03)
    pub last_sync_at: Option<String>,
    pub devices: Vec<SyncDevice>,
    /// 보류 중인 페이지 id (§6.5): 이 앱보다 새 스키마 rev가 있어 받지도 올리지도 않은 페이지. 연결하지 않았으면 []
    pub blocked: Vec<String>,
    /// 충돌이 남은 페이지 id (SYNC-07). 연결하지 않았으면 []
    pub conflicts: Vec<String>,
    /// 페이지별 남은 충돌 수 (배너의 「N곳」). 연결하지 않았으면 {}
    pub conflict_counts: HashMap<String, usize>,
    /// 원격 암호화 상태 (SYNC-09). 연결하지 않았거나 원격을 읽지 못하면 off
    pub encryption: EncryptionStatus,
}

/// 원격 암호화 상태 (SYNC-09). state는 "off" · "on" · "disabling"
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionStatus {
    pub state: &'static str,
    /// 이 실행에서 키를 등록했는가 (암호를 물어보지 않아도 된다)
    pub unlocked: bool,
    /// 아직 바뀌지 않은 파일 수 (이 기기가 바꿀 수 있는 것)
    pub convert_left: u64,
    /// 키를 OS 키체인에 저장했는가. false면 실행마다 암호를 다시 묻는다
    pub keychain_saved: bool,
}

impl EncryptionStatus {
    fn off() -> Self {
        EncryptionStatus {
            state: "off",
            unlocked: false,
            convert_left: 0,
            keychain_saved: false,
        }
    }
}

/// 고른 폴더 검사 결과 (SyncProbe)
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncProbe {
    pub path: String,
    pub ok: bool,
    pub problem: Option<Problem>,
    /// 고른 폴더 안의 워크스페이스 (ok일 때만)
    pub workspaces: Vec<SyncRemoteWorkspace>,
}

fn not_connected() -> StorageError {
    StorageError::new("sync_not_connected", "동기화가 연결되어 있지 않아요")
}

fn new_id() -> Result<String> {
    crate::mcp::tools::new_page_id().map_err(|e| StorageError::new("io", e))
}

fn disconnected_status() -> SyncStatus {
    SyncStatus {
        connected: false,
        remote_path: None,
        workspace_id: None,
        device_id: None,
        device_name: remote::default_device_name(),
        reachable: false,
        initialized: false,
        last_sync_at: None,
        devices: Vec::new(),
        blocked: Vec::new(),
        conflicts: Vec::new(),
        conflict_counts: HashMap::new(),
        encryption: EncryptionStatus::off(),
    }
}

/// 현재 상태. 연결돼 있으면 원격을 읽어 기기 목록을 채운다
pub fn status(root: &Path) -> Result<SyncStatus> {
    let Some(st) = state::read(root)? else {
        return Ok(disconnected_status());
    };
    let remote_path = Path::new(&st.remote_path);
    let ws_dir = remote::workspace_dir(remote_path, &st.workspace_id);
    let reachable = remote::is_readable_dir(&ws_dir);
    let devices = if reachable {
        remote::list_devices(&ws_dir, &st.device_id)
    } else {
        Vec::new()
    };
    // 기준 파일을 읽지 못해도 상태 화면은 열려야 한다 — 보류 목록만 비운다
    let blocked = pages::LocalPages::load(root)
        .map(|p| p.blocked_ids())
        .unwrap_or_default();
    let (conflicts, conflict_counts) = pages::LocalPages::load(root)
        .map(|p| (p.conflicted_ids(), p.conflict_counts()))
        .unwrap_or_default();
    let encryption = encryption_status(&ws_dir, reachable)?;
    Ok(SyncStatus {
        connected: true,
        remote_path: Some(st.remote_path),
        workspace_id: Some(st.workspace_id),
        device_id: Some(st.device_id),
        device_name: st.device_name,
        reachable,
        initialized: st.initialized,
        last_sync_at: st.last_sync_at,
        devices,
        blocked,
        conflicts,
        conflict_counts,
        encryption,
    })
}

/// 원격 암호화 상태. 읽기 오류(`sync_encryption_tampered` 등)는 그대로 돌려줘서 화면이 상태를 멈추고 오류 코드를 보이게 한다
fn encryption_status(ws_dir: &Path, reachable: bool) -> Result<EncryptionStatus> {
    if !reachable {
        return Ok(EncryptionStatus::off());
    }
    Ok(match convert::status_of(ws_dir)? {
        Some((state, left)) => EncryptionStatus {
            state: match state {
                crypt::State::Off => "off",
                crypt::State::On => "on",
                crypt::State::Disabling => "disabling",
            },
            unlocked: crypt::get(ws_dir).is_some(),
            convert_left: left,
            keychain_saved: crypt::keychain_saved(ws_dir),
        },
        None => EncryptionStatus::off(),
    })
}

/// 원격 폴더를 연결한다. 새 워크스페이스 id와 기기 id를 만들고 원격 구조를 준비한다.
/// 이미 연결돼 있으면 거절한다(끊고 다시 연결).
#[cfg_attr(not(test), allow(dead_code))]
pub fn connect(root: &Path, remote_path: &Path, device_name: &str) -> Result<SyncStatus> {
    connect_with(root, remote_path, device_name, None)
}

/// 원격 폴더를 연결한다. `workspace_id`가 있으면 그 워크스페이스에 붙고(`sync_bad_remote`: 없거나 맞지 않음), 없으면 새로 만든다.
pub fn connect_with(
    root: &Path,
    remote_path: &Path,
    device_name: &str,
    workspace_id: Option<&str>,
) -> Result<SyncStatus> {
    connect_with_key(root, remote_path, device_name, workspace_id, None)
}

/// 연결 (SYNC-09 포함). 암호화된 원격이면 `passphrase`로 풀거나 키체인 키를 쓴다. 없으면 `sync_key_required`.
/// 새 워크스페이스에 `passphrase`를 주면 처음부터 암호화해서 올린다.
pub fn connect_with_key(
    root: &Path,
    remote_path: &Path,
    device_name: &str,
    workspace_id: Option<&str>,
    passphrase: Option<&str>,
) -> Result<SyncStatus> {
    let name = remote::validate_device_name(device_name)?;
    if state::read(root)?.is_some() {
        return Err(StorageError::new(
            "sync_already_connected",
            "이미 동기화가 연결되어 있어요",
        ));
    }
    if let Some(problem) = remote::probe(remote_path, root) {
        return Err(problem.error());
    }
    let device_id = new_id()?;
    let now = now_iso();
    let (workspace_id, ws_dir) = match workspace_id {
        Some(id) => (id.to_owned(), remote::join_workspace(remote_path, id)?),
        None => {
            let id = new_id()?;
            let title = commands::workspace_display_name(root);
            let dir = remote::create_workspace(remote_path, &id, &now, &title)?;
            if let Some(p) = passphrase {
                convert::enable(&dir, &id, p)?;
            }
            (id, dir)
        }
    };
    // 키를 확인한다(암호가 있으면 푼다). 키가 없으면 기기 파일을 쓰기 전에 멈춘다 (sync_key_required)
    let mut local = LocalState::new(
        remote_path.to_string_lossy().into_owned(),
        workspace_id.clone(),
        device_id.clone(),
        name.clone(),
    );
    convert::join_key(&ws_dir, &mut local, passphrase)?;
    remote::create_log_dir(&ws_dir, &device_id)?;
    remote::write_device(
        &ws_dir,
        &device_id,
        &remote::device_file(&device_id, &name, 0, 0, Some(&now)),
    )?;
    // 로컬 상태는 원격 준비가 끝난 뒤 마지막에 쓴다. 중간에 실패하면 연결된 것으로 남지 않는다
    state::write(root, &local)?;
    status(root)
}

/// 편집 중 힌트를 적거나(`Some(페이지 id)`) 지운다(`None`) (§6.3). 연결하지 않았거나 처음 맞추기 전이면 아무것도 하지 않는다.
pub fn set_editing(root: &Path, page_id: Option<&str>) -> Result<()> {
    let Some(st) = state::read(root)? else {
        return Ok(());
    };
    if !st.initialized {
        return Ok(());
    }
    let editing = match page_id {
        Some(id) if !is_valid_id(id) => {
            return Err(StorageError::new(
                "invalid_id",
                "페이지 id가 올바르지 않아요",
            ));
        }
        Some(id) => Some(json!({ "pageId": id, "at": now_iso() })),
        None => None,
    };
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    if !remote::is_readable_dir(&ws_dir) {
        return Err(StorageError::new(
            "sync_unreachable",
            "원격 폴더에 연결할 수 없어요",
        ));
    }
    remote::set_editing(&ws_dir, &st.device_id, &st.device_name, editing)
}

/// 이 기기 이름을 바꾼다. 원격 기기 파일을 먼저 고치고, 성공하면 로컬 상태를 고친다
pub fn rename_device(root: &Path, name: &str) -> Result<SyncStatus> {
    let name = remote::validate_device_name(name)?;
    let Some(mut st) = state::read(root)? else {
        return Err(not_connected());
    };
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    remote::rename_device(&ws_dir, &st.device_id, &name)?;
    st.device_name = name;
    state::write(root, &st)?;
    status(root)
}

/// 기기를 목록에서 뺀다 (SYNC-08). 이 기기 파일의 `removed`에 적는다. 이 기기는 뺄 수 없다
pub fn remove_device(root: &Path, device_id: &str) -> Result<SyncStatus> {
    let Some(st) = state::read(root)? else {
        return Err(not_connected());
    };
    if !is_valid_id(device_id) {
        return Err(StorageError::new("invalid_id", "잘못된 기기 id"));
    }
    if device_id == st.device_id {
        return Err(StorageError::new(
            "invalid_argument",
            "이 기기는 목록에서 뺄 수 없어요",
        ));
    }
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    remote::set_removed(
        &ws_dir,
        &st.device_id,
        &st.device_name,
        device_id,
        &now_iso(),
    )?;
    status(root)
}

/// 원격 정리 (SYNC-08). `force`가 아니면 마지막 실행 뒤 하루가 지났을 때만 돈다. 아니면 빈 결과
pub fn gc_now(root: &Path, force: bool) -> Result<gc::GcResult> {
    let Some(mut st) = state::read(root)? else {
        return Err(not_connected());
    };
    let now = std::time::SystemTime::now();
    if !force && !gc::due(st.last_gc_at.as_deref(), now) {
        return Ok(gc::GcResult::default());
    }
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    // 암호화가 켜져 있으면 키가 있어야 읽고 정리할 수 있다. 남은 평문·암호문 변환도 이때 끝낸다
    convert::ensure_key(&ws_dir, &mut st)?;
    let result = gc::run(root, &ws_dir, now)?;
    convert::step(&ws_dir, &st.workspace_id, &st.device_id, usize::MAX)?;
    st.last_gc_at = Some(gc::stamp(now));
    state::write(root, &st)?;
    Ok(result)
}

/// 이 기기만 연결을 끊는다. 로컬 상태 파일만 지운다
pub fn disconnect(root: &Path) -> Result<SyncStatus> {
    if let Some(st) = state::read(root)? {
        let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
        // 키는 등록부와 키체인에서 지운다. 다시 연결하면 암호를 물어본다
        let key_id = crypt::get(&ws_dir).map(|e| e.key.key_id_hex()).or_else(|| {
            convert::encryption_of(&ws_dir)
                .ok()
                .flatten()
                .map(|e| e.params.key_id)
        });
        if let Some(key_id) = key_id {
            let _ = crypt::delete_key(crypt::KEYCHAIN_SERVICE, &st.workspace_id, &key_id);
        }
        crypt::clear(&ws_dir);
    }
    state::remove(root)?;
    status(root)
}

fn connected_dir(root: &Path) -> Result<(state::LocalState, PathBuf)> {
    let st = state::read(root)?.ok_or_else(not_connected)?;
    let ws_dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    Ok((st, ws_dir))
}

/// 암호 입력 (SYNC-09): 키를 풀어 등록하고 키체인에 저장한다. 틀리면 `sync_key_wrong`
pub fn unlock_root(root: &Path, passphrase: &str) -> Result<SyncStatus> {
    let (mut st, ws_dir) = connected_dir(root)?;
    convert::unlock(&ws_dir, &st.workspace_id, passphrase)?;
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    status(root)
}

/// 암호화 켜기 (SYNC-09). 파일 변환은 사이클마다 조금씩 끝난다
pub fn encryption_enable_root(root: &Path, passphrase: &str) -> Result<SyncStatus> {
    let (mut st, ws_dir) = connected_dir(root)?;
    convert::enable(&ws_dir, &st.workspace_id, passphrase)?;
    // 쓴 세대를 바로 로컬 표시에 남긴다 (되돌리기 방지)
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    status(root)
}

/// 암호화 끄기 (SYNC-09): 쓰기는 평문으로 바꾸고 변환은 사이클마다 끝낸다
pub fn encryption_disable_root(root: &Path) -> Result<SyncStatus> {
    let (mut st, ws_dir) = connected_dir(root)?;
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    convert::begin_disable(&ws_dir)?;
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    status(root)
}

/// 암호 바꾸기 (SYNC-09): 키가 있는 기기에서만 (키체인 또는 이 실행의 등록)
pub fn change_passphrase_root(root: &Path, passphrase: &str) -> Result<SyncStatus> {
    let (mut st, ws_dir) = connected_dir(root)?;
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    convert::change_passphrase(&ws_dir, passphrase)?;
    if convert::ensure_key(&ws_dir, &mut st)? {
        state::write(root, &st)?;
    }
    status(root)
}

fn probe_at(path: &Path, workspace: &Path) -> SyncProbe {
    let problem = remote::probe(path, workspace);
    let workspaces = if problem.is_none() {
        remote::list_workspaces(path)
    } else {
        Vec::new()
    };
    SyncProbe {
        path: path.to_string_lossy().into_owned(),
        ok: problem.is_none(),
        problem,
        workspaces,
    }
}

#[tauri::command]
pub fn sync_status(state: State<AppState>) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| status(&ws.root))
}

/// 편집 중 힌트를 적거나 지운다 (SYNC-05, §6.3). 원격 파일을 쓰므로 블로킹 스레드에서 돈다
#[tauri::command]
pub async fn sync_set_editing(state: State<'_, AppState>, page_id: Option<String>) -> Result<()> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || set_editing(&ws.root, page_id.as_deref())).await
}

/// 원격 폴더 고르기 (네이티브 대화상자). 취소하면 None
#[tauri::command]
pub async fn sync_pick_remote(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<SyncProbe>> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title(i18n::text(Text::PickSyncFolder));
    if let Ok(docs) = app.path().document_dir() {
        dialog = dialog.set_directory(docs);
    }
    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|e| StorageError::new("io", e.to_string()))?;
    commands::with_workspace(&state, |ws| Ok(Some(probe_at(&path, &ws.root))))
}

/// `passphrase`는 암호화된 원격을 여는 암호(또는 새 워크스페이스를 암호화해서 올릴 때의 암호)다.
/// 키가 없는데 암호화된 원격이면 `sync_key_required`를 돌려준다
#[tauri::command]
pub fn sync_connect(
    state: State<AppState>,
    remote_path: String,
    device_name: String,
    workspace_id: Option<String>,
    passphrase: Option<String>,
) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| {
        connect_with_key(
            &ws.root,
            Path::new(&remote_path),
            &device_name,
            workspace_id.as_deref(),
            passphrase.as_deref(),
        )
    })
}

#[tauri::command]
pub fn sync_unlock(state: State<AppState>, passphrase: String) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| unlock_root(&ws.root, &passphrase))
}

#[tauri::command]
pub fn sync_encryption_enable(state: State<AppState>, passphrase: String) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| encryption_enable_root(&ws.root, &passphrase))
}

#[tauri::command]
pub fn sync_encryption_disable(state: State<AppState>) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| encryption_disable_root(&ws.root))
}

#[tauri::command]
pub fn sync_change_passphrase(state: State<AppState>, passphrase: String) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| change_passphrase_root(&ws.root, &passphrase))
}

#[tauri::command]
pub fn sync_rename_device(state: State<AppState>, name: String) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| rename_device(&ws.root, &name))
}

#[tauri::command]
pub fn sync_disconnect(state: State<AppState>) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| disconnect(&ws.root))
}

/// 기기 목록에서 뺀다 (SYNC-08). 이 기기는 거절한다. 결과는 기기 목록을 다시 읽은 상태
#[tauri::command]
pub fn sync_remove_device(state: State<AppState>, device_id: String) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| remove_device(&ws.root, &device_id))
}

/// 원격 정리 (SYNC-08). `force`는 하루 1회 제한만 건너뛴다
#[tauri::command]
pub async fn sync_gc(state: State<'_, AppState>, force: bool) -> Result<gc::GcResult> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || gc_now(&ws.root, force)).await
}

/// 처음 맞추기 계획 (SYNC-02). 무거운 일은 백그라운드 스레드에서 한다
#[tauri::command]
pub async fn sync_first_plan(state: State<'_, AppState>) -> Result<first::FirstPlan> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || first::plan(&ws)).await
}

/// 처음 맞추기 실행 (SYNC-02). `max_schema`는 이 앱의 페이지 스키마, `conflict_suffix`는 `{device}` 자리가 있는 사본 표기
#[tauri::command]
pub async fn sync_first_run(
    state: State<'_, AppState>,
    max_schema: u64,
    conflict_suffix: String,
) -> Result<first::FirstResult> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || first::run(&ws, max_schema, &conflict_suffix)).await
}

/// 「지금 동기화」 (SYNC-03): 받기 → 중복 기본 템플릿 정리 → 올리기
#[tauri::command]
pub async fn sync_now(
    state: State<'_, AppState>,
    max_schema: u64,
    conflict_suffix: String,
) -> Result<cycle::CycleResult> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || cycle::run(&ws, max_schema, &conflict_suffix)).await
}

/// 충돌 해결 화면을 연다 (SYNC-07). 원격 최신을 따라잡아 다시 병합한다. 충돌이 없으면 null
#[tauri::command]
pub async fn sync_conflict_open(
    state: State<'_, AppState>,
    page_id: String,
) -> Result<Option<conflict::ConflictSession>> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || conflict::open(&ws, &page_id)).await
}

/// 고른 값을 저장한다 (SYNC-07). 화면을 닫았다 다시 열어도 경로로 이어진다
#[tauri::command]
pub async fn sync_conflict_save_picks(
    state: State<'_, AppState>,
    page_id: String,
    picks: std::collections::BTreeMap<String, conflict::Pick>,
) -> Result<()> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || conflict::save_picks(&ws, &page_id, picks)).await
}

/// 충돌 해결 저장 (SYNC-07). 결과를 올리고 기록을 지운다. 새 충돌이 남으면 그것만 돌려준다
#[tauri::command]
pub async fn sync_conflict_resolve(
    state: State<'_, AppState>,
    page_id: String,
    page: Option<serde_json::Value>,
    whole_page: Option<conflict::WholePage>,
) -> Result<conflict::ResolveResult> {
    let ws = commands::with_workspace(&state, |ws| Ok(ws.clone()))?;
    blocking(move || conflict::resolve(&ws, &page_id, page, whole_page)).await
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    match tauri::async_runtime::spawn_blocking(job).await {
        Ok(r) => r,
        Err(e) => Err(StorageError::new("io", e.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::fs;

    fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        let remote = tmp.path().join("remote");
        fs::create_dir_all(root.join("pages")).unwrap();
        fs::create_dir_all(&remote).unwrap();
        fs::write(root.join("pages").join("keep.json"), b"{}").unwrap();
        (tmp, root, remote)
    }

    #[test]
    fn connect_creates_remote_layout_and_state() {
        let (_tmp, root, remote) = setup();
        let st = connect(&root, &remote, "  맥북  ").unwrap();
        assert!(st.connected);
        assert!(st.reachable);
        assert_eq!(st.device_name, "맥북");
        assert_eq!(st.devices.len(), 1);
        assert!(st.devices[0].current);

        let ws_id = st.workspace_id.clone().unwrap();
        let dev_id = st.device_id.clone().unwrap();
        let ws_dir = remote.join("CetusNote-sync").join(&ws_id);
        assert!(ws_dir.join("sync.json").is_file());
        assert!(
            ws_dir
                .join("devices")
                .join(format!("{dev_id}.json"))
                .is_file()
        );
        assert!(ws_dir.join("log").join(&dev_id).is_dir());

        // 로컬 상태는 .sync/state.json에만 있다. workspace.json은 바뀌지 않는다
        assert!(root.join(".sync/state.json").is_file());
        assert!(!root.join("workspace.json").exists());

        // 두 번째 연결은 막는다
        assert_eq!(
            connect(&root, &remote, "맥북").unwrap_err().code,
            "sync_already_connected"
        );
    }

    #[test]
    fn connect_rejects_bad_remote_and_name() {
        let (tmp, root, remote) = setup();
        assert_eq!(
            connect(&root, &remote, "").unwrap_err().code,
            "sync_bad_name"
        );
        assert_eq!(
            connect(&root, &tmp.path().join("missing"), "맥북")
                .unwrap_err()
                .code,
            "sync_not_dir"
        );
        assert_eq!(
            connect(&root, &root.join("pages"), "맥북")
                .unwrap_err()
                .code,
            "sync_inside_workspace"
        );
        // 실패한 연결은 로컬 상태를 남기지 않는다
        assert!(!root.join(".sync/state.json").exists());
    }

    #[test]
    fn rename_updates_state_and_own_device_file() {
        let (_tmp, root, remote) = setup();
        let st = connect(&root, &remote, "맥북").unwrap();
        let dev_id = st.device_id.clone().unwrap();
        let ws_dir = remote.join("CetusNote-sync").join(st.workspace_id.unwrap());
        let dev_file = ws_dir.join("devices").join(format!("{dev_id}.json"));

        let renamed = rename_device(&root, "  회사 PC ").unwrap();
        assert_eq!(renamed.device_name, "회사 PC");
        assert_eq!(renamed.devices[0].name, "회사 PC");
        let raw: Value = serde_json::from_slice(&fs::read(&dev_file).unwrap()).unwrap();
        assert_eq!(raw["name"], "회사 PC");
        assert_eq!(raw["lastSeq"], 0);

        assert_eq!(
            rename_device(&root, "a\tb").unwrap_err().code,
            "sync_bad_name"
        );
    }

    const PAGE: &str = "01JD0000000000000000000000";
    const OTHER: &str = "01JE0000000000000000000001";

    fn set_initialized(root: &Path) {
        let mut st = state::read(root).unwrap().unwrap();
        st.initialized = true;
        state::write(root, &st).unwrap();
    }

    fn own_device_file(root: &Path, remote: &Path) -> Value {
        let st = state::read(root).unwrap().unwrap();
        let dir = remote.join("CetusNote-sync").join(&st.workspace_id);
        let bytes = fs::read(dir.join("devices").join(format!("{}.json", st.device_id))).unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn set_editing_writes_and_clears_own_hint() {
        let (_tmp, root, remote) = setup();
        connect(&root, &remote, "맥북").unwrap();
        set_initialized(&root);

        set_editing(&root, Some(PAGE)).unwrap();
        let raw = own_device_file(&root, &remote);
        assert_eq!(raw["editing"]["pageId"], PAGE);
        assert!(raw["editing"]["at"].as_str().is_some());
        // 기기 파일의 다른 값은 그대로 둔다
        assert_eq!(raw["lastSeq"], 0);
        assert_eq!(raw["name"], "맥북");

        set_editing(&root, None).unwrap();
        assert!(own_device_file(&root, &remote)["editing"].is_null());
    }

    #[test]
    fn set_editing_is_quiet_before_connect_or_initialize() {
        let (_tmp, root, remote) = setup();
        set_editing(&root, Some(PAGE)).unwrap();
        assert!(!root.join(".sync/state.json").exists());

        connect(&root, &remote, "맥북").unwrap();
        set_editing(&root, Some(PAGE)).unwrap();
        assert!(own_device_file(&root, &remote)["editing"].is_null());
    }

    #[test]
    fn set_editing_rejects_bad_id_and_unreachable_remote() {
        let (_tmp, root, remote) = setup();
        connect(&root, &remote, "맥북").unwrap();
        set_initialized(&root);
        assert_eq!(
            set_editing(&root, Some("../escape")).unwrap_err().code,
            "invalid_id"
        );
        fs::remove_dir_all(remote.join("CetusNote-sync")).unwrap();
        assert_eq!(
            set_editing(&root, Some(PAGE)).unwrap_err().code,
            "sync_unreachable"
        );
    }

    #[test]
    fn status_reads_other_devices_hint_and_held_pages() {
        let (_tmp, root, remote) = setup();
        let st = connect(&root, &remote, "맥북").unwrap();
        set_initialized(&root);
        let ws_dir = remote.join("CetusNote-sync").join(st.workspace_id.unwrap());
        let write_dev = |id: &str, name: &str, editing: Value| {
            let v = serde_json::json!({
                "format": "1.0", "deviceId": id, "name": name,
                "lastSeq": 0, "clock": 0, "editing": editing, "lastSeenAt": null
            });
            fs::write(
                ws_dir.join("devices").join(format!("{id}.json")),
                serde_json::to_vec(&v).unwrap(),
            )
            .unwrap();
        };
        write_dev(
            OTHER,
            "맥미니",
            serde_json::json!({ "pageId": PAGE, "at": "2026-12-11T01:00:00.000Z" }),
        );
        // 모양이 틀린 힌트는 없는 것으로 보고, 기기 목록은 그대로 둔다
        let bad = "01JF0000000000000000000002";
        write_dev(
            bad,
            "아이패드",
            serde_json::json!({ "pageId": "../x", "at": 3 }),
        );

        let s = status(&root).unwrap();
        let other = s.devices.iter().find(|d| d.device_id == OTHER).unwrap();
        assert_eq!(other.editing.as_deref(), Some(PAGE));
        assert_eq!(
            other.editing_at.as_deref(),
            Some("2026-12-11T01:00:00.000Z")
        );
        let broken = s.devices.iter().find(|d| d.device_id == bad).unwrap();
        assert_eq!(broken.editing, None);
        assert!(s.blocked.is_empty());

        let mut pages = pages::LocalPages::load(&root).unwrap();
        pages
            .set_blocked(PAGE, &["01JZ0000000000000000000000-abc123".to_owned()])
            .unwrap();
        pages.save().unwrap();
        assert_eq!(status(&root).unwrap().blocked, vec![PAGE.to_owned()]);
        assert!(disconnected_status().blocked.is_empty());
    }

    #[test]
    fn rename_without_connection_fails() {
        let (_tmp, root, _remote) = setup();
        assert_eq!(
            rename_device(&root, "이름").unwrap_err().code,
            "sync_not_connected"
        );
    }

    #[test]
    fn disconnect_removes_only_state_file() {
        let (_tmp, root, remote) = setup();
        let st = connect(&root, &remote, "맥북").unwrap();
        let ws_dir = remote.join("CetusNote-sync").join(st.workspace_id.unwrap());

        let after = disconnect(&root).unwrap();
        assert!(!after.connected);
        assert!(after.devices.is_empty());
        assert!(!root.join(".sync/state.json").exists());
        assert!(root.join("pages/keep.json").is_file());
        // 원격은 그대로 둔다
        assert!(ws_dir.join("sync.json").is_file());
        // 연결이 없을 때 다시 끊어도 오류가 아니다
        assert!(!disconnect(&root).unwrap().connected);
    }

    #[test]
    fn status_when_remote_is_gone() {
        let (_tmp, root, remote) = setup();
        let st = connect(&root, &remote, "맥북").unwrap();
        fs::remove_dir_all(remote.join("CetusNote-sync")).unwrap();
        let after = status(&root).unwrap();
        assert!(after.connected);
        assert!(!after.reachable);
        assert!(after.devices.is_empty());
        assert_eq!(after.device_id, st.device_id);
    }

    #[test]
    fn probe_result_shape() {
        let (tmp, root, remote) = setup();
        let ok = probe_at(&remote, &root);
        assert!(ok.ok && ok.problem.is_none());
        let bad = probe_at(&tmp.path().join("nope"), &root);
        assert!(!bad.ok);
        assert_eq!(bad.problem, Some(Problem::NotDir));
        let json = serde_json::to_value(&bad).unwrap();
        assert_eq!(json["problem"], "not_dir");
    }
}

#[cfg(test)]
mod first_connect_tests {
    use super::*;
    use std::fs;

    #[test]
    fn probe_lists_workspaces_with_name_and_devices() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        let remote = tmp.path().join("remote");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&remote).unwrap();
        let st = connect(&root, &remote, "맥북").unwrap();
        assert!(!st.initialized);

        let p = probe_at(&remote, &root);
        assert_eq!(p.workspaces.len(), 1);
        assert_eq!(p.workspaces[0].workspace_id, st.workspace_id.unwrap());
        assert_eq!(p.workspaces[0].name.as_deref(), Some("ws"));
        assert_eq!(p.workspaces[0].devices, vec!["맥북".to_owned()]);
        // 연결 불가 폴더는 목록을 채우지 않는다
        assert!(
            probe_at(&tmp.path().join("nope"), &root)
                .workspaces
                .is_empty()
        );
    }

    #[test]
    fn join_with_unknown_workspace_is_bad_remote() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        let remote = tmp.path().join("remote");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&remote).unwrap();
        let err =
            connect_with(&root, &remote, "맥북", Some("01JD0000000000000000000001")).unwrap_err();
        assert_eq!(err.code, "sync_bad_remote");
        assert!(!root.join(".sync/state.json").exists());
    }
}
