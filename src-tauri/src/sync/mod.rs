//! 폴더 동기화 설정 커맨드 (SYNC-01, docs/product/sync.md §9·§13): 원격 폴더 연결·기기 이름·기기 목록.
//! 처음 맞추기는 `first.rs`(SYNC-02), 페이지 받기·올리기는 `cycle.rs`(SYNC-03)가 한다.

pub mod assets;
pub mod cycle;
pub mod first;
pub mod pages;
pub mod remote;
pub mod state;

use crate::commands::{self, AppState};
use crate::i18n::{self, Text};
use crate::mcp::tools::now_iso;
use crate::storage::{Result, StorageError};
use remote::{Problem, SyncDevice, SyncRemoteWorkspace};
use serde::Serialize;
use state::LocalState;
use std::path::Path;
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
            (id, dir)
        }
    };
    remote::create_log_dir(&ws_dir, &device_id)?;
    remote::write_device(
        &ws_dir,
        &device_id,
        &remote::device_file(&device_id, &name, 0, 0, Some(&now)),
    )?;
    // 로컬 상태는 원격 준비가 끝난 뒤 마지막에 쓴다. 중간에 실패하면 연결된 것으로 남지 않는다
    state::write(
        root,
        &LocalState::new(
            remote_path.to_string_lossy().into_owned(),
            workspace_id,
            device_id,
            name,
        ),
    )?;
    status(root)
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

/// 이 기기만 연결을 끊는다. 로컬 상태 파일만 지운다
pub fn disconnect(root: &Path) -> Result<SyncStatus> {
    state::remove(root)?;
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

#[tauri::command]
pub fn sync_connect(
    state: State<AppState>,
    remote_path: String,
    device_name: String,
    workspace_id: Option<String>,
) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| {
        connect_with(
            &ws.root,
            Path::new(&remote_path),
            &device_name,
            workspace_id.as_deref(),
        )
    })
}

#[tauri::command]
pub fn sync_rename_device(state: State<AppState>, name: String) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| rename_device(&ws.root, &name))
}

#[tauri::command]
pub fn sync_disconnect(state: State<AppState>) -> Result<SyncStatus> {
    commands::with_workspace(&state, |ws| disconnect(&ws.root))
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
