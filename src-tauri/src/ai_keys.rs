//! AI 제공자 API 키 (SET-09, ADR-029). 저장만 한다(AI 기능 없음).
//! 메타데이터(제공자·표시 이름·기본 주소·끝 4자리·마지막 확인)는 앱 설정 폴더의 `ai-keys.json`에,
//! 키는 OS 키체인(계정 = `ai:<id>`)에만 둔다. 키는 저장 요청 때만 프론트엔드에서 들어오고,
//! 화면으로는 다시 나가지 않는다. 연결 확인도 Rust에서 하며 키는 제공자 호스트로만 보낸다.
//! 오류는 사유 분류만 돌려주고 원문(키가 섞일 수 있는 문자열)은 버린다.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::connections::{token_delete, token_get, token_set};
use crate::storage::{Result, StorageError, atomic_write};

const LIST_FILE: &str = "ai-keys.json";
/// 연결 확인 시간 한도 (전체 요청)
const TIMEOUT: Duration = Duration::from_secs(8);
/// 표시 이름 최대 글자 수
const LABEL_MAX: usize = 40;
/// 이 길이보다 짧은 키는 끝 4자리를 저장하지 않는다(짧은 키는 거의 전부가 드러난다)
const LAST4_MIN_LEN: usize = 8;
const ANTHROPIC_MODELS: &str = "https://api.anthropic.com/v1/models";
const OPENAI_MODELS: &str = "https://api.openai.com/v1/models";
/// 목록 읽기·쓰기와 키체인 변경을 한 번에 하나씩 한다
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    Anthropic,
    OpenAi,
    /// OpenAI 호환 서버 (Ollama · LM Studio 등). 기본 주소가 필요하고 키는 선택이다
    Compatible,
}

/// 실패 사유. 원문 대신 분류만 담는다 (프론트엔드 문구는 사유로 고른다)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Invalid,
    NotFound,
    NoKey,
    Unauthorized,
    Network,
    Unexpected,
}

/// 마지막 연결 확인 결과 (시각과 사유만, 키 없음)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastTest {
    pub ok: bool,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
}

/// 목록의 한 줄 (키 제외). 프론트엔드 `AiProvider`와 같은 모양
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProvider {
    pub id: String,
    pub provider: ProviderKind,
    pub label: String,
    /// 호환 서버의 기본 주소(`https://host[:port][/경로]`). 두 상용 제공자는 없다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    /// 키가 키체인에 있는지. 목록 조회에서 키체인을 읽지 않으려고 저장 시점에 기록한다
    #[serde(default)]
    pub has_key: bool,
    /// 키 끝 4자리 (키가 짧으면 빈 문자열)
    #[serde(default)]
    pub last4: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_tested: Option<LastTest>,
}

/// 프론트엔드가 보내는 입력. `api_key`는 저장할 때만 쓰며, 비면 기존 키를 그대로 둔다
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderInput {
    #[serde(default)]
    pub id: Option<String>,
    pub provider: ProviderKind,
    pub label: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSaveResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<AiProvider>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
    /// 사유가 `unexpected`일 때만 HTTP 상태 코드
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub tested_at: String,
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct ListFile {
    #[serde(default)]
    providers: Vec<AiProvider>,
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

pub fn read_list_from(path: &Path) -> Result<Vec<AiProvider>> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let file: ListFile = serde_json::from_slice(&bytes).map_err(|e| {
                StorageError::new("io", format!("AI 제공자 목록을 읽지 못했어요: {e}"))
            })?;
            Ok(file.providers)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn write_list_to(path: &Path, list: &[AiProvider]) -> Result<()> {
    let file = ListFile {
        providers: list.to_vec(),
    };
    let bytes =
        serde_json::to_vec_pretty(&file).map_err(|e| StorageError::new("io", e.to_string()))?;
    atomic_write(path, &bytes)?;
    Ok(())
}

fn read_list(app: &AppHandle) -> Result<Vec<AiProvider>> {
    read_list_from(&list_path(app)?)
}

/// 키체인 계정 이름. 연결(SET-08)의 계정과 겹치지 않는다
fn account(id: &str) -> String {
    format!("ai:{id}")
}

// ---------------------------------------------------------------------------
// 순수 함수 (테스트 대상)
// ---------------------------------------------------------------------------

/// 호환 서버 기본 주소를 정리한다. `https`는 어디든, `http`는 `localhost`·`127.0.0.1`·`[::1]`일 때만 허용한다
/// (로컬 Ollama · LM Studio). 사용자 정보·질의·조각은 허용하지 않고, 끝의 `/`는 뗀다.
pub fn validate_base_url(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let local = matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return None,
    }
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    let path = url.path().trim_end_matches('/');
    Some(format!("{}://{host}{port}{path}", url.scheme()))
}

/// 키 끝 4자리. 너무 짧은 키는 빈 문자열
pub fn last4(key: &str) -> String {
    let chars: Vec<char> = key.trim().chars().collect();
    if chars.len() < LAST4_MIN_LEN {
        return String::new();
    }
    chars[chars.len() - 4..].iter().collect()
}

/// 제공자별 모델 목록 주소. 호환 서버는 검증된 기본 주소에 `/models`를 붙인다
pub fn models_url(kind: ProviderKind, base_url: Option<&str>) -> Option<String> {
    match kind {
        ProviderKind::Anthropic => Some(ANTHROPIC_MODELS.to_string()),
        ProviderKind::OpenAi => Some(OPENAI_MODELS.to_string()),
        ProviderKind::Compatible => base_url.map(|b| format!("{b}/models")),
    }
}

// ---------------------------------------------------------------------------
// 연결 확인 (HTTP)
// ---------------------------------------------------------------------------

/// 모델 목록을 `GET`한다. 본문은 읽지 않는다(상태 코드만 본다). 성공은 2xx
fn probe(url: &str, headers: &[(&str, &str)]) -> std::result::Result<(), (Reason, Option<u16>)> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .build()
        .into();
    let mut req = agent.get(url).header("User-Agent", "CetusNote");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    // 전송 오류 원문은 버린다 (주소·사유에 키가 섞이지 않게)
    let res = req.call().map_err(|_| (Reason::Network, None))?;
    let status = res.status().as_u16();
    match status {
        200..=299 => Ok(()),
        401 | 403 => Err((Reason::Unauthorized, Some(status))),
        _ => Err((Reason::Unexpected, Some(status))),
    }
}

fn now_iso() -> String {
    crate::mcp::tools::now_iso()
}

fn new_id() -> Result<String> {
    crate::mcp::tools::new_page_id().map_err(|e| StorageError::new("io", e))
}

// ---------------------------------------------------------------------------
// 저장 · 확인 · 삭제
// ---------------------------------------------------------------------------

fn save(
    app: &AppHandle,
    input: &AiProviderInput,
) -> Result<std::result::Result<AiProvider, Reason>> {
    let label = input.label.trim();
    if label.is_empty() || label.chars().count() > LABEL_MAX {
        return Ok(Err(Reason::Invalid));
    }
    let base_url = match input.provider {
        ProviderKind::Compatible => match input.base_url.as_deref().and_then(validate_base_url) {
            Some(url) => Some(url),
            None => return Ok(Err(Reason::Invalid)),
        },
        _ => None,
    };
    let typed = input
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty());

    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = list_path(app)?;
    let mut list = read_list_from(&path)?;
    let index = match input.id.as_deref() {
        Some(id) => match list.iter().position(|p| p.id == id) {
            Some(i) => Some(i),
            None => return Ok(Err(Reason::NotFound)),
        },
        None => None,
    };
    if let Some(i) = index {
        if list[i].provider != input.provider {
            return Ok(Err(Reason::Invalid));
        }
    }
    // 상용 제공자는 처음 등록할 때 키가 있어야 한다. 호환 서버는 키가 없어도 된다
    if index.is_none() && input.provider != ProviderKind::Compatible && typed.is_none() {
        return Ok(Err(Reason::Invalid));
    }

    let id = match index {
        Some(i) => list[i].id.clone(),
        None => new_id()?,
    };
    let previous = index.map(|i| list[i].clone());
    // 키체인을 바꾸기 전 값. 목록 쓰기가 실패하면 이 값으로 되돌린다
    let account_name = account(&id);
    let prev_key = match typed {
        Some(_) => token_get(app, &account_name)?,
        None => None,
    };
    let (has_key, last4_value, last_tested) = match typed {
        // 새 키가 들어왔을 때만 키체인을 바꾸고(아래), 끝 4자리와 확인 기록을 새로 쓴다
        Some(key) => (true, last4(key), None),
        None => match &previous {
            Some(p) => (p.has_key, p.last4.clone(), p.last_tested.clone()),
            None => (false, String::new(), None),
        },
    };
    let provider = AiProvider {
        id,
        provider: input.provider,
        label: label.to_string(),
        base_url,
        has_key,
        last4: last4_value,
        last_tested,
    };
    match index {
        Some(i) => list[i] = provider.clone(),
        None => list.push(provider.clone()),
    }
    match typed {
        Some(key) => keychain_then_list(
            prev_key,
            Some(key),
            |v| keychain_set(app, &account_name, v),
            || write_list_to(&path, &list),
        )?,
        None => write_list_to(&path, &list)?,
    }
    Ok(Ok(provider))
}

/// 저장된 키로 모델 목록을 요청하고 결과를 메타데이터에 남긴다. 키는 요청 헤더로만 쓴다
fn test(app: &AppHandle, id: &str) -> Result<std::result::Result<AiTestResult, Reason>> {
    // 1단계: 목록과 키를 읽는다 (잠금은 네트워크 전에 푼다)
    let provider = {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        match read_list(app)?.into_iter().find(|p| p.id == id) {
            Some(p) => p,
            None => return Ok(Err(Reason::NotFound)),
        }
    };
    let key = token_get(app, &account(id))?;
    let tested_at = now_iso();
    let outcome = match (provider.provider, key.as_deref()) {
        (ProviderKind::Compatible, _) | (_, Some(_)) => {
            let url = models_url(provider.provider, provider.base_url.as_deref());
            match url {
                None => Err((Reason::Invalid, None)),
                Some(url) => {
                    let bearer = key.as_deref().map(|k| format!("Bearer {k}"));
                    let mut headers: Vec<(&str, &str)> = Vec::new();
                    match provider.provider {
                        ProviderKind::Anthropic => {
                            if let Some(k) = key.as_deref() {
                                headers.push(("x-api-key", k));
                            }
                            headers.push(("anthropic-version", "2023-06-01"));
                        }
                        _ => {
                            if let Some(b) = bearer.as_deref() {
                                headers.push(("Authorization", b));
                            }
                        }
                    }
                    probe(&url, &headers)
                }
            }
        }
        _ => Err((Reason::NoKey, None)),
    };

    // 2단계: 결과를 기록한다
    let (ok, reason, status) = match outcome {
        Ok(()) => (true, None, None),
        Err((reason, status)) => (false, Some(reason), status),
    };
    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let path = list_path(app)?;
        let mut list = read_list_from(&path)?;
        // 확인하는 사이 삭제되었을 수 있다. 그때는 기록하지 않는다
        if let Some(p) = list.iter_mut().find(|p| p.id == id) {
            p.last_tested = Some(LastTest {
                ok,
                at: tested_at.clone(),
                reason,
            });
            write_list_to(&path, &list)?;
        }
    }
    Ok(Ok(AiTestResult {
        ok,
        reason,
        status,
        tested_at,
    }))
}

fn remove(app: &AppHandle, id: &str) -> Result<()> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = list_path(app)?;
    let mut list = read_list_from(&path)?;
    let account_name = account(id);
    let prev_key = token_get(app, &account_name)?;
    list.retain(|p| p.id != id);
    // 키를 먼저 지운다. 목록 쓰기가 실패하면 키를 되돌린다
    keychain_then_list(
        prev_key,
        None,
        |v| keychain_set(app, &account_name, v),
        || write_list_to(&path, &list),
    )
}

/// 키체인 값 하나를 쓴다. `None`이면 지운다
fn keychain_set(app: &AppHandle, account_name: &str, key: Option<&str>) -> Result<()> {
    match key {
        Some(k) => token_set(app, account_name, k),
        None => token_delete(app, account_name),
    }
}

/// 키체인을 `next`로 바꾸고 목록을 쓴다. 목록 쓰기가 실패하면 키체인을 `prev`로 되돌려
/// 목록과 키체인이 어긋나지 않게 한다. 되돌리기가 실패해도 처음 오류를 알린다.
fn keychain_then_list<S, W>(
    prev: Option<String>,
    next: Option<&str>,
    mut set_key: S,
    write_list: W,
) -> Result<()>
where
    S: FnMut(Option<&str>) -> Result<()>,
    W: FnOnce() -> Result<()>,
{
    set_key(next)?;
    if let Err(e) = write_list() {
        let _ = set_key(prev.as_deref());
        return Err(e);
    }
    Ok(())
}

#[tauri::command]
pub fn ai_providers_list(app: AppHandle) -> Result<Vec<AiProvider>> {
    read_list(&app)
}

#[tauri::command]
pub async fn ai_provider_save(app: AppHandle, input: AiProviderInput) -> Result<AiSaveResult> {
    let outcome = tauri::async_runtime::spawn_blocking(move || save(&app, &input))
        .await
        .map_err(|e| StorageError::new("io", e.to_string()))??;
    Ok(match outcome {
        Ok(provider) => AiSaveResult {
            ok: true,
            provider: Some(provider),
            reason: None,
        },
        Err(reason) => AiSaveResult {
            ok: false,
            provider: None,
            reason: Some(reason),
        },
    })
}

#[tauri::command]
pub async fn ai_provider_test(app: AppHandle, id: String) -> Result<AiTestResult> {
    let outcome = tauri::async_runtime::spawn_blocking(move || test(&app, &id))
        .await
        .map_err(|e| StorageError::new("io", e.to_string()))??;
    Ok(match outcome {
        Ok(result) => result,
        Err(reason) => AiTestResult {
            ok: false,
            reason: Some(reason),
            status: None,
            tested_at: now_iso(),
        },
    })
}

#[tauri::command]
pub async fn ai_provider_remove(app: AppHandle, id: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || remove(&app, &id))
        .await
        .map_err(|e| StorageError::new("io", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_allows_https_and_local_http_only() {
        assert_eq!(
            validate_base_url("https://API.example.com/v1/"),
            Some("https://api.example.com/v1".into())
        );
        assert_eq!(
            validate_base_url("http://localhost:11434/v1"),
            Some("http://localhost:11434/v1".into())
        );
        assert_eq!(
            validate_base_url("http://127.0.0.1:1234"),
            Some("http://127.0.0.1:1234".into())
        );
        assert_eq!(
            validate_base_url("http://[::1]:1234/v1"),
            Some("http://[::1]:1234/v1".into())
        );
        // 원격 http는 키가 평문으로 나가므로 거절한다
        assert_eq!(validate_base_url("http://example.com/v1"), None);
        assert_eq!(validate_base_url("http://localhost.evil.com"), None);
        assert_eq!(validate_base_url("ftp://localhost"), None);
        assert_eq!(validate_base_url("localhost:11434"), None);
        assert_eq!(validate_base_url("https://user:pw@example.com"), None);
        assert_eq!(validate_base_url("https://example.com/v1?k=1"), None);
        assert_eq!(validate_base_url("https://example.com/#x"), None);
    }

    #[test]
    fn last4_hides_short_keys() {
        assert_eq!(last4("sk-ant-api03-abcdef1234"), "1234");
        assert_eq!(last4("  sk-abcd9876  "), "9876");
        assert_eq!(last4("short"), "");
    }

    #[test]
    fn models_url_per_provider() {
        assert_eq!(
            models_url(ProviderKind::Anthropic, None).as_deref(),
            Some("https://api.anthropic.com/v1/models")
        );
        assert_eq!(
            models_url(ProviderKind::OpenAi, None).as_deref(),
            Some("https://api.openai.com/v1/models")
        );
        assert_eq!(
            models_url(ProviderKind::Compatible, Some("http://localhost:1234/v1")).as_deref(),
            Some("http://localhost:1234/v1/models")
        );
        assert_eq!(models_url(ProviderKind::Compatible, None), None);
    }

    #[test]
    fn ids_are_distinct() {
        let a = new_page_id_for_test();
        let b = new_page_id_for_test();
        assert!(!a.is_empty());
        assert_ne!(a, b);
    }

    fn new_page_id_for_test() -> String {
        crate::mcp::tools::new_page_id().expect("id")
    }

    #[test]
    fn list_file_round_trips_without_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LIST_FILE);
        assert!(read_list_from(&path).unwrap().is_empty());
        let p = AiProvider {
            id: "01ABC".into(),
            provider: ProviderKind::Compatible,
            label: "로컬 Ollama".into(),
            base_url: Some("http://localhost:11434/v1".into()),
            has_key: false,
            last4: String::new(),
            last_tested: Some(LastTest {
                ok: false,
                at: "2026-12-08T00:00:00.000Z".into(),
                reason: Some(Reason::Network),
            }),
        };
        write_list_to(&path, std::slice::from_ref(&p)).unwrap();
        assert_eq!(read_list_from(&path).unwrap(), vec![p]);
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"lastTested\""));
        assert!(raw.contains("\"baseUrl\""));
        assert!(!raw.contains("apiKey"));
        assert!(!raw.contains("sk-"));
        assert!(!dir.path().join(format!("{LIST_FILE}.tmp")).exists());
    }

    #[test]
    fn keychain_rolls_back_when_list_write_fails() {
        let mut calls: Vec<Option<String>> = Vec::new();
        let r = keychain_then_list(
            Some("old".into()),
            Some("new"),
            |v| {
                calls.push(v.map(str::to_owned));
                Ok(())
            },
            || Err(StorageError::new("io", "disk full")),
        );
        assert!(r.is_err());
        assert_eq!(calls, vec![Some("new".to_owned()), Some("old".to_owned())]);
    }

    #[test]
    fn keychain_removes_new_key_when_provider_was_new() {
        let mut calls: Vec<Option<String>> = Vec::new();
        let r = keychain_then_list(
            None,
            Some("new"),
            |v| {
                calls.push(v.map(str::to_owned));
                Ok(())
            },
            || Err(StorageError::new("io", "disk full")),
        );
        assert!(r.is_err());
        assert_eq!(calls, vec![Some("new".to_owned()), None]);
    }

    #[test]
    fn keychain_keeps_new_key_when_list_write_succeeds() {
        let mut calls: Vec<Option<String>> = Vec::new();
        let r = keychain_then_list(
            Some("old".into()),
            None,
            |v| {
                calls.push(v.map(str::to_owned));
                Ok(())
            },
            || Ok(()),
        );
        assert!(r.is_ok());
        assert_eq!(calls, vec![None]);
    }

    #[test]
    fn wire_names_are_stable() {
        assert_eq!(
            serde_json::to_value(ProviderKind::OpenAi).unwrap(),
            serde_json::json!("openai")
        );
        assert_eq!(
            serde_json::to_value(Reason::NoKey).unwrap(),
            serde_json::json!("noKey")
        );
        assert_eq!(
            serde_json::to_value(Reason::Unexpected).unwrap(),
            serde_json::json!("unexpected")
        );
    }
}
