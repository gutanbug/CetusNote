//! 외부 서비스 연결 (SET-08, ADR-032 2단계). 연결 목록은 앱 설정 폴더의 `connections.json`(토큰 없음),
//! 토큰은 OS 키체인(`keyring`, 서비스 = 앱 식별자, 계정 = 연결 id)에만 둔다.
//! 워크스페이스나 페이지 파일에는 아무것도 들어가지 않는다.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::links::{Failure, Reason, atlassian_auth, get_json};
use crate::storage::{Result, StorageError, atomic_write};

const LIST_FILE: &str = "connections.json";
/// 목록 읽기·쓰기와 키체인 변경을 한 번에 하나씩 한다
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionKind {
    Atlassian,
    GitHub,
}

/// 연결 목록의 한 줄 (토큰 제외). 프론트엔드 `Connection`과 같은 모양
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub id: String,
    pub kind: ConnectionKind,
    /// Atlassian 사이트 (`https://host[:port]`). GitHub는 없다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<String>,
}

/// 프론트엔드가 보내는 입력. 토큰이 비어 있으면 같은 id의 저장된 토큰을 쓴다(사이트가 같을 때만)
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInput {
    #[serde(default)]
    pub id: Option<String>,
    pub kind: ConnectionKind,
    #[serde(default)]
    pub site: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub token: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct ListFile {
    #[serde(default)]
    connections: Vec<Connection>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection: Option<Connection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
}

// ---------------------------------------------------------------------------
// 목록 파일
// ---------------------------------------------------------------------------

fn list_path(app: &AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| StorageError::new("io", e.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(LIST_FILE))
}

pub fn read_list_from(path: &Path) -> Result<Vec<Connection>> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let file: ListFile = serde_json::from_slice(&bytes)
                .map_err(|e| StorageError::new("io", format!("연결 목록을 읽지 못했어요: {e}")))?;
            Ok(file.connections)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn write_list_to(path: &Path, list: &[Connection]) -> Result<()> {
    let file = ListFile {
        connections: list.to_vec(),
    };
    let bytes =
        serde_json::to_vec_pretty(&file).map_err(|e| StorageError::new("io", e.to_string()))?;
    atomic_write(path, &bytes)?;
    Ok(())
}

pub(crate) fn read_list(app: &AppHandle) -> Result<Vec<Connection>> {
    read_list_from(&list_path(app)?)
}

// ---------------------------------------------------------------------------
// 키체인 (서비스 = 앱 식별자 · 개발 빌드는 .dev가 붙는다, 계정 = 연결 id)
// ---------------------------------------------------------------------------

fn keychain_error(_: keyring::Error) -> StorageError {
    // 원문에 토큰이 섞이지 않도록 사유만 담는다
    StorageError::new("keychain", "키체인에 접근하지 못했어요")
}

fn entry(app: &AppHandle, id: &str) -> Result<keyring::Entry> {
    let service = app.config().identifier.clone();
    keyring::Entry::new(&service, id).map_err(keychain_error)
}

/// 저장된 토큰. 없으면 `None`
pub(crate) fn token_get(app: &AppHandle, id: &str) -> Result<Option<String>> {
    match entry(app, id)?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(keychain_error(e)),
    }
}

pub(crate) fn token_set(app: &AppHandle, id: &str, token: &str) -> Result<()> {
    entry(app, id)?.set_password(token).map_err(keychain_error)
}

pub(crate) fn token_delete(app: &AppHandle, id: &str) -> Result<()> {
    match entry(app, id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(keychain_error(e)),
    }
}

// ---------------------------------------------------------------------------
// 사이트 · 호스트 규칙 (순수 함수, 테스트 대상)
// ---------------------------------------------------------------------------

/// Atlassian 사이트 주소를 `https://host[:port]`로 정리한다. https만, 사용자 정보·경로·질의 없음
pub fn normalize_site(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    Some(match url.port() {
        Some(port) => format!("https://{host}:{port}"),
        None => format!("https://{host}"),
    })
}

fn site_host(site: &str) -> Option<String> {
    url::Url::parse(site)
        .ok()?
        .host_str()
        .map(str::to_ascii_lowercase)
}

/// 링크의 호스트가 연결 사이트의 호스트와 정확히 같을 때만 그 연결을 쓴다.
/// 부분 일치나 `user@host` 같은 꾸밈으로는 다른 호스트의 토큰을 고르지 않는다
pub fn find_for_host<'a>(
    list: &'a [Connection],
    kind: ConnectionKind,
    host: &str,
) -> Option<&'a Connection> {
    let host = host.to_ascii_lowercase();
    list.iter().find(|c| {
        c.kind == kind
            && c.site
                .as_deref()
                .and_then(site_host)
                .is_some_and(|h| h == host)
    })
}

// ---------------------------------------------------------------------------
// 확인 · 저장 · 삭제
// ---------------------------------------------------------------------------

/// 확인에 쓸 값. 토큰이 있으면 요청에 쓰고, 없으면 `None`
struct Prepared {
    kind: ConnectionKind,
    site: Option<String>,
    email: Option<String>,
    token: Option<String>,
}

/// 입력을 정리하고 쓸 토큰을 고른다. 저장된 토큰은 같은 id · 같은 종류 · 같은 사이트일 때만 쓴다
fn prepare(
    app: &AppHandle,
    input: &ConnectionInput,
    list: &[Connection],
) -> std::result::Result<Prepared, Reason> {
    let site = match input.kind {
        ConnectionKind::Atlassian => Some(
            input
                .site
                .as_deref()
                .and_then(normalize_site)
                .ok_or(Reason::Invalid)?,
        ),
        ConnectionKind::GitHub => None,
    };
    let email = input
        .email
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty() && input.kind == ConnectionKind::Atlassian)
        .map(str::to_string);
    let typed = input
        .token
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string);
    let token = match typed {
        Some(t) => Some(t),
        None => input
            .id
            .as_deref()
            .and_then(|id| list.iter().find(|c| c.id == id))
            .filter(|c| c.kind == input.kind && c.site == site)
            // 키체인을 읽지 못하면 토큰이 없는 것과 같다
            .and_then(|c| token_get(app, &c.id).ok().flatten()),
    };
    Ok(Prepared {
        kind: input.kind,
        site,
        email,
        token,
    })
}

/// 서비스에 "나는 누구인가"를 묻는다. 성공하면 표시할 계정 이름
fn check_account(p: &Prepared) -> std::result::Result<String, Reason> {
    let token = p.token.as_deref().ok_or(Reason::Unauthorized)?;
    match p.kind {
        ConnectionKind::Atlassian => {
            let site = p.site.as_deref().ok_or(Reason::Invalid)?;
            // 이메일이 있으면 Cloud(v3, Basic), 없으면 Data Center 개인 토큰(v2, Bearer)
            let (path, auth) = match p.email.as_deref() {
                Some(email) => ("/rest/api/3/myself", atlassian_auth(Some(email), token)),
                None => ("/rest/api/2/myself", atlassian_auth(None, token)),
            };
            let v = get_json(
                &format!("{site}{path}"),
                &[
                    ("Authorization", auth.as_str()),
                    ("Accept", "application/json"),
                ],
            )
            .map_err(|f| f.reason)?;
            v["displayName"]
                .as_str()
                .or_else(|| v["emailAddress"].as_str())
                .or(p.email.as_deref())
                .map(str::to_string)
                .ok_or(Reason::Invalid)
        }
        ConnectionKind::GitHub => {
            let auth = format!("Bearer {token}");
            let v = get_json(
                "https://api.github.com/user",
                &[
                    ("Authorization", auth.as_str()),
                    ("Accept", "application/vnd.github+json"),
                    ("X-GitHub-Api-Version", "2022-11-28"),
                ],
            )
            .map_err(|f: Failure| f.reason)?;
            v["login"]
                .as_str()
                .map(str::to_string)
                .ok_or(Reason::Invalid)
        }
    }
}

/// 저장하지 않고 확인만 한다
fn verify(app: &AppHandle, input: &ConnectionInput) -> Result<std::result::Result<String, Reason>> {
    let list = read_list(app)?;
    Ok(prepare(app, input, &list).and_then(|p| check_account(&p)))
}

/// 확인 뒤 저장한다 (목록 + 키체인). 토큰이 비어 있으면 기존 토큰을 그대로 둔다
fn save(
    app: &AppHandle,
    input: &ConnectionInput,
) -> Result<std::result::Result<Connection, Reason>> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = list_path(app)?;
    let mut list = read_list_from(&path)?;
    let existing = input
        .id
        .as_deref()
        .and_then(|id| list.iter().position(|c| c.id == id));
    if let Some(i) = existing {
        if list[i].kind != input.kind {
            return Ok(Err(Reason::Invalid));
        }
    } else if input.kind == ConnectionKind::GitHub
        && list.iter().any(|c| c.kind == ConnectionKind::GitHub)
    {
        // GitHub 연결은 하나만 둔다
        return Ok(Err(Reason::Invalid));
    }

    let prepared = match prepare(app, input, &list) {
        Ok(p) => p,
        Err(reason) => return Ok(Err(reason)),
    };
    let account = match check_account(&prepared) {
        Ok(a) => a,
        Err(reason) => return Ok(Err(reason)),
    };

    let id = match existing {
        Some(i) => list[i].id.clone(),
        None => crate::mcp::tools::new_page_id().map_err(|e| StorageError::new("io", e))?,
    };
    if let Some(token) = prepared.token.as_deref() {
        // 새 토큰이 입력됐을 때만 키체인을 바꾼다
        if input.token.as_deref().is_some_and(|t| !t.trim().is_empty()) {
            token_set(app, &id, token)?;
        }
    }
    let conn = Connection {
        id,
        kind: prepared.kind,
        site: prepared.site,
        email: prepared.email,
        account: Some(account),
        verified_at: Some(crate::mcp::tools::now_iso()),
    };
    match existing {
        Some(i) => list[i] = conn.clone(),
        None => list.push(conn.clone()),
    }
    write_list_to(&path, &list)?;
    Ok(Ok(conn))
}

fn remove(app: &AppHandle, id: &str) -> Result<()> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = list_path(app)?;
    let mut list = read_list_from(&path)?;
    // 토큰을 먼저 지운다. 목록만 남으면 다시 연결하라고 안내할 수 있지만, 토큰만 남으면 보이지 않는다
    token_delete(app, id)?;
    list.retain(|c| c.id != id);
    write_list_to(&path, &list)
}

#[tauri::command]
pub fn connections_list(app: AppHandle) -> Result<Vec<Connection>> {
    read_list(&app)
}

#[tauri::command]
pub async fn connection_verify(app: AppHandle, input: ConnectionInput) -> Result<VerifyResult> {
    let outcome = tauri::async_runtime::spawn_blocking(move || verify(&app, &input))
        .await
        .map_err(|e| StorageError::new("io", e.to_string()))??;
    Ok(match outcome {
        Ok(account) => VerifyResult {
            ok: true,
            account: Some(account),
            reason: None,
        },
        Err(reason) => VerifyResult {
            ok: false,
            account: None,
            reason: Some(reason),
        },
    })
}

#[tauri::command]
pub async fn connection_save(app: AppHandle, input: ConnectionInput) -> Result<SaveResult> {
    let outcome = tauri::async_runtime::spawn_blocking(move || save(&app, &input))
        .await
        .map_err(|e| StorageError::new("io", e.to_string()))??;
    Ok(match outcome {
        Ok(connection) => SaveResult {
            ok: true,
            connection: Some(connection),
            reason: None,
        },
        Err(reason) => SaveResult {
            ok: false,
            connection: None,
            reason: Some(reason),
        },
    })
}

#[tauri::command]
pub async fn connection_remove(app: AppHandle, id: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || remove(&app, &id))
        .await
        .map_err(|e| StorageError::new("io", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn(id: &str, kind: ConnectionKind, site: Option<&str>) -> Connection {
        Connection {
            id: id.into(),
            kind,
            site: site.map(str::to_string),
            email: None,
            account: None,
            verified_at: None,
        }
    }

    #[test]
    fn normalizes_site_and_rejects_tricks() {
        assert_eq!(
            normalize_site("https://Acme.atlassian.net/"),
            Some("https://acme.atlassian.net".into())
        );
        assert_eq!(
            normalize_site(" https://acme.atlassian.net:8443 "),
            Some("https://acme.atlassian.net:8443".into())
        );
        assert_eq!(normalize_site("http://acme.atlassian.net"), None);
        assert_eq!(normalize_site("https://acme.atlassian.net@evil.com"), None);
        assert_eq!(normalize_site("https://user:pw@acme.atlassian.net"), None);
        assert_eq!(normalize_site("https://acme.atlassian.net/wiki"), None);
        assert_eq!(normalize_site("https://acme.atlassian.net?x=1"), None);
        assert_eq!(normalize_site("acme.atlassian.net"), None);
    }

    #[test]
    fn token_host_must_match_exactly() {
        let list = vec![
            conn(
                "a",
                ConnectionKind::Atlassian,
                Some("https://acme.atlassian.net"),
            ),
            conn("g", ConnectionKind::GitHub, None),
        ];
        let jira = ConnectionKind::Atlassian;
        assert_eq!(
            find_for_host(&list, jira, "acme.atlassian.net").map(|c| c.id.as_str()),
            Some("a")
        );
        assert_eq!(
            find_for_host(&list, jira, "ACME.atlassian.net").map(|c| c.id.as_str()),
            Some("a")
        );
        // 부분 일치와 상위 도메인 꾸밈은 다른 호스트다
        assert!(find_for_host(&list, jira, "acme.atlassian.net.evil.com").is_none());
        assert!(find_for_host(&list, jira, "evil-acme.atlassian.net").is_none());
        assert!(find_for_host(&list, jira, "atlassian.net").is_none());
        // userinfo 꾸밈: 파싱된 호스트는 evil.com이다
        let parsed = url::Url::parse("https://acme.atlassian.net@evil.com/browse/PROJ-1").unwrap();
        assert!(find_for_host(&list, jira, parsed.host_str().unwrap()).is_none());
        // GitHub 연결은 Atlassian 호스트 조회에 쓰이지 않는다
        assert!(find_for_host(&list, ConnectionKind::GitHub, "acme.atlassian.net").is_none());
    }

    #[test]
    fn list_file_round_trips_without_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LIST_FILE);
        assert!(read_list_from(&path).unwrap().is_empty());
        let mut c = conn(
            "01ABC",
            ConnectionKind::Atlassian,
            Some("https://acme.atlassian.net"),
        );
        c.email = Some("a@b.c".into());
        c.account = Some("김철수".into());
        c.verified_at = Some("2026-12-04T00:00:00.000Z".into());
        write_list_to(&path, std::slice::from_ref(&c)).unwrap();
        assert_eq!(read_list_from(&path).unwrap(), vec![c]);
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"verifiedAt\""));
        assert!(!raw.to_ascii_lowercase().contains("token"));
        assert!(!dir.path().join(format!("{LIST_FILE}.tmp")).exists());
    }

    #[test]
    fn github_entry_omits_site() {
        let s = serde_json::to_value(conn("g", ConnectionKind::GitHub, None)).unwrap();
        assert_eq!(s, serde_json::json!({"id": "g", "kind": "github"}));
    }
}
