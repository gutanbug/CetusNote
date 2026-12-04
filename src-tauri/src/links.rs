//! 외부 링크 미리보기 가져오기 (EDIT-39·40, ADR-032 2단계). `link_fetch` 커맨드.
//! URL 해석은 `src/lib/links/parse-url.ts`와 같은 규칙이다. 연결 목록·토큰은 `connections.rs`.
//! 토큰은 연결의 사이트 호스트(GitHub는 api.github.com)로만 보낸다. 리다이렉트를 따르지 않는다
//! (웹 링크만 한 단계씩 따라가며 매번 공개 주소인지 검사한다).

use std::io::Read;
use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::connections::{self, Connection, ConnectionKind};
use crate::storage::{Result, StorageError};

const TIMEOUT: Duration = Duration::from_secs(10);
const JSON_MAX: u64 = 1024 * 1024;
const HTML_MAX: u64 = 256 * 1024;
const MAX_REDIRECTS: u32 = 5;
const TITLE_MAX: usize = 300;
const TEXT_MAX: usize = 300;
const EXCERPT_MAX: usize = 160;
const USER_AGENT: &str = "CetusNote";
const JIRA_FIELDS: &str = "summary,status,issuetype,assignee,priority,project,updated";

/// 실패 사유 (ADR-032 · 명세 §6). 프론트엔드 `LinkFailReason`과 같은 문자열이다
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Unauthorized,
    Forbidden,
    NotFound,
    Network,
    RateLimited,
    Unsupported,
    Invalid,
}

/// 실패 사유와 (429일 때) `Retry-After` 초
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Failure {
    pub reason: Reason,
    pub retry_after: Option<u64>,
}

impl From<Reason> for Failure {
    fn from(reason: Reason) -> Self {
        Failure {
            reason,
            retry_after: None,
        }
    }
}

/// URL에서 읽어 낸 대상 (네트워크 없음)
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Jira {
        host: String,
        key: String,
    },
    Confluence {
        host: String,
        page_id: String,
        space: Option<String>,
        title_hint: Option<String>,
    },
    GitHub {
        owner: String,
        repo: String,
        number: u64,
        pull: bool,
    },
    Web {
        url: url::Url,
        domain: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraStatus {
    pub name: String,
    /// todo · inProgress · done
    pub category: &'static str,
}

/// 칩·카드가 그리는 스냅숏 (`src/lib/links/types.ts`의 `LinkSnapshot`과 같은 모양).
/// 없는 선택 필드는 키째로 뺀다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "provider",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LinkSnapshot {
    Jira {
        key: String,
        summary: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        issue_type: Option<&'static str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status: Option<JiraStatus>,
        #[serde(skip_serializing_if = "Option::is_none")]
        assignee: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        priority: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        project: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        updated: Option<String>,
    },
    Confluence {
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        space: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        updated: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        excerpt: Option<String>,
    },
    #[serde(rename = "github")]
    GitHub {
        /// issue · pull
        kind: &'static str,
        repo: String,
        number: u64,
        title: String,
        /// open · closed · merged · draft
        state: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        author: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        updated: Option<String>,
    },
    Web {
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        site_name: Option<String>,
        domain: String,
    },
}

/// `link_fetch` 결과. 실패도 오류가 아니라 `ok: false`와 사유로 돌려준다
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkFetchResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<LinkSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
}

impl LinkFetchResult {
    fn ok(snapshot: LinkSnapshot) -> Self {
        Self {
            ok: true,
            snapshot: Some(snapshot),
            reason: None,
            retry_after: None,
        }
    }

    fn fail(f: Failure) -> Self {
        Self {
            ok: false,
            snapshot: None,
            reason: Some(f.reason),
            retry_after: f.retry_after,
        }
    }
}

// ---------------------------------------------------------------------------
// URL 해석 (parse-url.ts와 같은 규칙)
// ---------------------------------------------------------------------------

pub fn parse_link_url(input: &str) -> Option<Target> {
    let url = url::Url::parse(input.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let parts: Vec<String> = url
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    let part = |i: usize| parts.get(i).map(String::as_str);
    let query = |k: &str| {
        url.query_pairs()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.into_owned())
    };

    if host == "github.com" && parts.len() >= 4 {
        if let Ok(number) = parts[3].parse::<u64>() {
            let section = parts[2].as_str();
            if number > 0 && (section == "issues" || section == "pull") {
                return Some(Target::GitHub {
                    owner: parts[0].clone(),
                    repo: parts[1].clone(),
                    number,
                    pull: section == "pull",
                });
            }
        }
    }

    if part(0) == Some("browse") {
        if let Some(key) = part(1).filter(|k| is_issue_key(k)) {
            return Some(Target::Jira {
                host,
                key: key.to_string(),
            });
        }
    }
    if part(0) == Some("jira") {
        if let Some(key) = query("selectedIssue").filter(|k| is_issue_key(k)) {
            return Some(Target::Jira { host, key });
        }
    }

    if part(0) == Some("wiki") {
        if let Some(id) = query("pageId").filter(|p| all_digits(p)) {
            return Some(Target::Confluence {
                host,
                page_id: id,
                space: None,
                title_hint: None,
            });
        }
        // /wiki/spaces/KEY/pages/12345/Title
        if part(1) == Some("spaces") && part(3) == Some("pages") {
            if let Some(id) = part(4).filter(|p| all_digits(p)) {
                let title_hint = part(5)
                    .map(|t| pct_decode(t).replace('+', " "))
                    .filter(|t| !t.is_empty());
                return Some(Target::Confluence {
                    host,
                    page_id: id.to_string(),
                    space: part(2).map(str::to_string),
                    title_hint,
                });
            }
        }
    }

    let domain = host.strip_prefix("www.").unwrap_or(&host).to_string();
    Some(Target::Web { url, domain })
}

/// `^[A-Z][A-Z0-9_]+-\d+$`
fn is_issue_key(s: &str) -> bool {
    let Some((prefix, num)) = s.split_once('-') else {
        return false;
    };
    let mut chars = prefix.chars();
    prefix.len() >= 2
        && chars.next().is_some_and(|c| c.is_ascii_uppercase())
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && all_digits(num)
}

fn all_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn valid_github_name(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

fn pct_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(b) = hex {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---------------------------------------------------------------------------
// 응답 → 사유 · 스냅숏 (순수 함수, 테스트 대상)
// ---------------------------------------------------------------------------

/// HTTP 상태 → 실패 사유. `None`이면 성공
pub fn status_reason(status: u16) -> Option<Reason> {
    match status {
        200..=299 => None,
        401 => Some(Reason::Unauthorized),
        403 => Some(Reason::Forbidden),
        404 | 410 => Some(Reason::NotFound),
        429 => Some(Reason::RateLimited),
        500..=599 => Some(Reason::Network),
        _ => Some(Reason::Invalid),
    }
}

/// `Retry-After`는 초 단위 숫자만 읽는다 (날짜 형식은 무시)
pub fn parse_retry_after(v: Option<&str>) -> Option<u64> {
    v?.trim().parse().ok()
}

fn clip(s: &str, max: usize) -> String {
    collapse_ws(s).chars().take(max).collect()
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn str_field(v: &Value, max: usize) -> Option<String> {
    v.as_str().map(|s| clip(s, max)).filter(|s| !s.is_empty())
}

fn jira_issue_type(t: &Value) -> Option<&'static str> {
    if t["subtask"].as_bool() == Some(true) || t["hierarchyLevel"].as_i64() == Some(-1) {
        return Some("subtask");
    }
    match t["name"].as_str()?.trim().to_ascii_lowercase().as_str() {
        "task" => Some("task"),
        "bug" => Some("bug"),
        "story" => Some("story"),
        "epic" => Some("epic"),
        _ => None,
    }
}

fn jira_status(s: &Value) -> Option<JiraStatus> {
    let name = str_field(&s["name"], TITLE_MAX)?;
    let category = match s["statusCategory"]["key"].as_str()? {
        "new" => "todo",
        "indeterminate" => "inProgress",
        "done" => "done",
        _ => return None,
    };
    Some(JiraStatus { name, category })
}

/// Jira `GET /rest/api/{3|2}/issue/{key}` 응답 → 스냅숏
pub fn jira_snapshot(key: &str, v: &Value) -> LinkSnapshot {
    let f = &v["fields"];
    LinkSnapshot::Jira {
        key: key.to_string(),
        summary: str_field(&f["summary"], TITLE_MAX).unwrap_or_else(|| key.to_string()),
        issue_type: jira_issue_type(&f["issuetype"]),
        status: jira_status(&f["status"]),
        assignee: str_field(&f["assignee"]["displayName"], TITLE_MAX),
        priority: str_field(&f["priority"]["name"], TITLE_MAX),
        project: str_field(&f["project"]["name"], TITLE_MAX),
        updated: str_field(&f["updated"], 64),
    }
}

/// Confluence v2 `GET /wiki/api/v2/pages/{id}?body-format=storage` 응답 → 스냅숏.
/// 작성자 이름·스페이스 이름은 추가 요청이라 생략한다 (스페이스는 URL의 키를 쓴다)
pub fn confluence_snapshot(space: Option<&str>, v: &Value) -> Option<LinkSnapshot> {
    let title = str_field(&v["title"], TITLE_MAX)?;
    let excerpt = v["body"]["storage"]["value"]
        .as_str()
        .map(|h| clip(&strip_tags(h), EXCERPT_MAX))
        .filter(|s| !s.is_empty());
    Some(LinkSnapshot::Confluence {
        title,
        space: space.map(str::to_string),
        updated: str_field(&v["version"]["createdAt"], 64),
        excerpt,
    })
}

/// GitHub `GET /repos/{o}/{r}/issues/{n}` 응답 → 스냅숏.
/// PR은 `pull_request` 객체로 구분한다. 병합은 `pull_request.merged_at`, 초안은 `draft`
pub fn github_snapshot(owner: &str, repo: &str, number: u64, v: &Value) -> Option<LinkSnapshot> {
    let title = str_field(&v["title"], TITLE_MAX)?;
    let pr = !v["pull_request"].is_null();
    let state = if pr && !v["pull_request"]["merged_at"].is_null() {
        "merged"
    } else if v["state"].as_str() == Some("closed") {
        "closed"
    } else if v["draft"].as_bool() == Some(true) {
        "draft"
    } else {
        "open"
    };
    Some(LinkSnapshot::GitHub {
        kind: if pr { "pull" } else { "issue" },
        repo: format!("{owner}/{repo}"),
        number,
        title,
        state,
        author: str_field(&v["user"]["login"], 80),
        updated: str_field(&v["updated_at"], 64),
    })
}

/// 웹 페이지의 `<head>`에서 읽은 값 (정리 전)
#[derive(Debug, Default, PartialEq, Eq)]
pub struct HeadMeta {
    pub title: Option<String>,
    pub og_title: Option<String>,
    pub og_description: Option<String>,
    pub og_site_name: Option<String>,
    pub description: Option<String>,
}

fn first(slot: &mut Option<String>, v: String) {
    if slot.is_none() && !v.trim().is_empty() {
        *slot = Some(v);
    }
}

/// 느슨한 `<head>` 스캐너. `</head>` 앞부분만 보고, 스크립트는 실행하지 않는다.
/// `og:title` · `og:description` · `og:site_name` · `<title>` · `<meta name="description">`만 읽는다
pub fn scan_head(html: &str) -> HeadMeta {
    // ASCII 소문자화는 바이트 위치를 바꾸지 않으므로 같은 위치로 원문을 자를 수 있다
    let lower = html.to_ascii_lowercase();
    let end = lower.find("</head>").unwrap_or(lower.len());
    let (html, lower) = (&html[..end], &lower[..end]);
    let mut meta = HeadMeta::default();

    if let Some(start) = lower.find("<title") {
        if let Some(gt) = lower[start..].find('>').map(|r| start + r + 1) {
            let close = lower[gt..].find("</title").map_or(lower.len(), |e| gt + e);
            first(&mut meta.title, decode_entities(html[gt..close].trim()));
        }
    }

    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<meta") {
        let start = pos + rel;
        let close = lower[start..].find('>').map_or(lower.len(), |r| start + r);
        let attrs = parse_attrs(&html[start + 5..close]);
        let attr = |name: &str| {
            attrs
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.as_str())
        };
        let key = attr("property")
            .or_else(|| attr("name"))
            .map(|k| k.to_ascii_lowercase());
        if let (Some(key), Some(content)) = (key, attr("content")) {
            let content = decode_entities(content.trim());
            match key.as_str() {
                "og:title" => first(&mut meta.og_title, content),
                "og:description" => first(&mut meta.og_description, content),
                "og:site_name" => first(&mut meta.og_site_name, content),
                "description" => first(&mut meta.description, content),
                _ => {}
            }
        }
        pos = close + 1;
        if pos >= lower.len() {
            break;
        }
    }
    meta
}

/// `<meta` 뒤의 속성들 (이름은 소문자, 값은 원문). 따옴표와 따옴표 없는 값을 본다
fn parse_attrs(src: &str) -> Vec<(String, String)> {
    let b = src.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        if i >= b.len() {
            break;
        }
        let ns = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'=' && b[i] != b'/' {
            i += 1;
        }
        let name = src[ns..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                let q = b[i];
                let vs = i + 1;
                let ve = b[vs..]
                    .iter()
                    .position(|&c| c == q)
                    .map_or(b.len(), |p| vs + p);
                value = src[vs..ve].to_string();
                i = (ve + 1).min(b.len());
            } else {
                let vs = i;
                while i < b.len() && !b[i].is_ascii_whitespace() {
                    i += 1;
                }
                value = src[vs..i].to_string();
            }
        }
        if !name.is_empty() {
            out.push((name, value));
        }
    }
    out
}

/// 숫자·이름 엔티티 일부만 푼다
pub fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let decoded = after
            .find(';')
            .filter(|&e| e <= 10)
            .and_then(|e| entity(&after[..e]).map(|c| (c, e)));
        match decoded {
            Some((c, e)) => {
                out.push(c);
                rest = &after[e + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn entity(name: &str) -> Option<char> {
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => {
            let num = match name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => name.strip_prefix('#')?.parse::<u32>().ok()?,
            };
            char::from_u32(num)
        }
    }
}

/// 태그를 지우고 글자만 남긴다 (Confluence 저장 형식 본문용)
pub fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    collapse_ws(&decode_entities(&out))
}

fn web_snapshot(url: &url::Url, html: &str) -> LinkSnapshot {
    let domain = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let domain = domain.strip_prefix("www.").unwrap_or(&domain).to_string();
    let meta = scan_head(html);
    let title = meta
        .og_title
        .or(meta.title)
        .map(|t| clip(&t, TITLE_MAX))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| domain.clone());
    let description = meta
        .og_description
        .or(meta.description)
        .map(|t| clip(&t, TEXT_MAX))
        .filter(|t| !t.is_empty());
    let site_name = meta
        .og_site_name
        .map(|t| clip(&t, TITLE_MAX))
        .filter(|t| !t.is_empty());
    LinkSnapshot::Web {
        title,
        description,
        site_name,
        domain,
    }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/// 리다이렉트를 자동으로 따르지 않는 에이전트 (인증 요청과 웹 링크 모두)
fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .build()
        .into()
}

/// JSON `GET`. 헤더 값은 로그·오류에 남기지 않는다
pub(crate) fn get_json(url: &str, headers: &[(&str, &str)]) -> std::result::Result<Value, Failure> {
    let mut req = agent().get(url).header("User-Agent", USER_AGENT);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut res = req.call().map_err(|_| Failure::from(Reason::Network))?;
    let status = res.status().as_u16();
    if let Some(reason) = status_reason(status) {
        let retry = parse_retry_after(
            res.headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok()),
        );
        // GitHub은 속도 제한을 403 + remaining 0으로 알린다
        let limited = status == 403
            && res
                .headers()
                .get("x-ratelimit-remaining")
                .and_then(|v| v.to_str().ok())
                == Some("0");
        let reason = if limited { Reason::RateLimited } else { reason };
        return Err(Failure {
            reason,
            retry_after: if reason == Reason::RateLimited {
                retry
            } else {
                None
            },
        });
    }
    let body = res
        .body_mut()
        .with_config()
        .limit(JSON_MAX)
        .read_to_vec()
        .map_err(|_| Failure::from(Reason::Invalid))?;
    serde_json::from_slice(&body).map_err(|_| Failure::from(Reason::Invalid))
}

/// Atlassian 인증 헤더: 이메일이 있으면 Cloud Basic(이메일:토큰), 없으면 Data Center Bearer
pub(crate) fn atlassian_auth(email: Option<&str>, token: &str) -> String {
    match email {
        Some(email) => format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!("{email}:{token}"))
        ),
        None => format!("Bearer {token}"),
    }
}

/// 연결의 사이트로만 보내는 Atlassian GET. 사이트는 연결에 저장된 값(https, 호스트 검증 끝)이다
fn atlassian_get(
    app: &AppHandle,
    conn: &Connection,
    path: &str,
) -> std::result::Result<Value, Failure> {
    let site = conn.site.as_deref().ok_or(Reason::Invalid)?;
    let token = connections::token_get(app, &conn.id)
        .ok()
        .flatten()
        .ok_or(Reason::Unauthorized)?;
    let auth = atlassian_auth(conn.email.as_deref(), &token);
    get_json(
        &format!("{site}{path}"),
        &[
            ("Authorization", auth.as_str()),
            ("Accept", "application/json"),
        ],
    )
}

/// 웹 링크: https·http, 매 단계 공개 주소 검사, `text/html`만, 앞 256KB의 `<head>`만 읽는다
fn fetch_web(start: url::Url) -> std::result::Result<LinkSnapshot, Failure> {
    let agent = agent();
    let mut current = start;
    for _ in 0..=MAX_REDIRECTS {
        if !matches!(current.scheme(), "http" | "https") {
            return Err(Reason::Unsupported.into());
        }
        // 내부망 주소(루프백·사설 등)는 가져오지 않는다. asset_fetch의 publicOnly와 같은 검사
        if crate::commands::check_public(&current).is_err() {
            return Err(Reason::Unsupported.into());
        }
        let mut res = agent
            .get(current.as_str())
            .header("User-Agent", USER_AGENT)
            .header("Accept", "text/html,application/xhtml+xml;q=0.9")
            .call()
            .map_err(|_| Failure::from(Reason::Network))?;
        let status = res.status().as_u16();
        if (300..400).contains(&status) {
            let location = res
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or(Failure::from(Reason::Invalid))?;
            current = current
                .join(location)
                .map_err(|_| Failure::from(Reason::Invalid))?;
            continue;
        }
        if let Some(reason) = status_reason(status) {
            return Err(reason.into());
        }
        let content_type = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !content_type.starts_with("text/html") {
            return Err(Reason::Unsupported.into());
        }
        let mut buf = Vec::new();
        res.body_mut()
            .as_reader()
            .take(HTML_MAX)
            .read_to_end(&mut buf)
            .map_err(|_| Failure::from(Reason::Network))?;
        return Ok(web_snapshot(&current, &String::from_utf8_lossy(&buf)));
    }
    Err(Reason::Network.into())
}

/// URL 하나를 가져온다. 연결이 없으면 요청하지 않고 `unauthorized`
fn fetch(app: &AppHandle, url: &str) -> std::result::Result<LinkSnapshot, Failure> {
    let target = parse_link_url(url).ok_or(Reason::Invalid)?;
    let list = connections::read_list(app).map_err(|_| Failure::from(Reason::Invalid))?;
    match target {
        Target::Jira { host, key } => {
            let conn = connections::find_for_host(&list, ConnectionKind::Atlassian, &host)
                .ok_or(Reason::Unauthorized)?;
            // Cloud(이메일 있음)는 v3, Data Center(Bearer)는 v2
            let ver = if conn.email.is_some() { "3" } else { "2" };
            let v = atlassian_get(
                app,
                conn,
                &format!("/rest/api/{ver}/issue/{key}?fields={JIRA_FIELDS}"),
            )?;
            Ok(jira_snapshot(&key, &v))
        }
        Target::Confluence {
            host,
            page_id,
            space,
            ..
        } => {
            let conn = connections::find_for_host(&list, ConnectionKind::Atlassian, &host)
                .ok_or(Reason::Unauthorized)?;
            let v = atlassian_get(
                app,
                conn,
                &format!("/wiki/api/v2/pages/{page_id}?body-format=storage"),
            )?;
            confluence_snapshot(space.as_deref(), &v).ok_or(Failure::from(Reason::Invalid))
        }
        Target::GitHub {
            owner,
            repo,
            number,
            ..
        } => {
            if !valid_github_name(&owner) || !valid_github_name(&repo) {
                return Err(Reason::Invalid.into());
            }
            // 연결이 없으면 공개 저장소로 익명 요청한다. GitHub 연결은 하나뿐이다
            let conn = list.iter().find(|c| c.kind == ConnectionKind::GitHub);
            let token = match conn {
                Some(c) => Some(
                    connections::token_get(app, &c.id)
                        .ok()
                        .flatten()
                        .ok_or(Reason::Unauthorized)?,
                ),
                None => None,
            };
            let auth = token.map(|t| format!("Bearer {t}"));
            let mut headers = vec![
                ("Accept", "application/vnd.github+json"),
                ("X-GitHub-Api-Version", "2022-11-28"),
            ];
            if let Some(a) = auth.as_deref() {
                headers.push(("Authorization", a));
            }
            let v = get_json(
                &format!("https://api.github.com/repos/{owner}/{repo}/issues/{number}"),
                &headers,
            )
            .map_err(|f| {
                // 연결 없이 404면 비공개 저장소일 수 있다. 연결 없이 속도 제한이면(IP당 시간당 60회,
                // 사무실 공용 IP는 금방 찬다) 기다리게 하지 말고 연결을 권한다 — 토큰이 있으면 5,000회
                if conn.is_none() && matches!(f.reason, Reason::NotFound | Reason::RateLimited) {
                    Failure::from(Reason::Unauthorized)
                } else {
                    f
                }
            })?;
            github_snapshot(&owner, &repo, number, &v).ok_or(Failure::from(Reason::Invalid))
        }
        Target::Web { url, .. } => fetch_web(url),
    }
}

/// 붙여 넣은 링크 하나를 가져온다 (EDIT-39·40). 실패도 `ok: false`와 사유로 돌려준다
#[tauri::command]
pub async fn link_fetch(app: AppHandle, url: String) -> Result<LinkFetchResult> {
    tauri::async_runtime::spawn_blocking(move || match fetch(&app, &url) {
        Ok(snapshot) => LinkFetchResult::ok(snapshot),
        Err(f) => LinkFetchResult::fail(f),
    })
    .await
    .map_err(|e| StorageError::new("fetch_failed", e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn jira_target(url: &str) -> Option<(String, String)> {
        match parse_link_url(url)? {
            Target::Jira { host, key } => Some((host, key)),
            _ => None,
        }
    }

    #[test]
    fn parses_jira_browse_and_selected_issue() {
        assert_eq!(
            jira_target("https://acme.atlassian.net/browse/PROJ-123"),
            Some(("acme.atlassian.net".into(), "PROJ-123".into()))
        );
        assert_eq!(
            jira_target(
                "https://acme.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-7"
            ),
            Some(("acme.atlassian.net".into(), "PROJ-7".into()))
        );
        // 소문자 키는 Jira 키가 아니다 → 웹
        assert_eq!(
            jira_target("https://acme.atlassian.net/browse/proj-1"),
            None
        );
        assert!(matches!(
            parse_link_url("https://acme.atlassian.net/browse/proj-1"),
            Some(Target::Web { .. })
        ));
    }

    #[test]
    fn parses_confluence_pages() {
        assert_eq!(
            parse_link_url("https://acme.atlassian.net/wiki/spaces/ENG/pages/12345/Hello+World%21"),
            Some(Target::Confluence {
                host: "acme.atlassian.net".into(),
                page_id: "12345".into(),
                space: Some("ENG".into()),
                title_hint: Some("Hello World!".into()),
            })
        );
        assert_eq!(
            parse_link_url("https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=987"),
            Some(Target::Confluence {
                host: "acme.atlassian.net".into(),
                page_id: "987".into(),
                space: None,
                title_hint: None,
            })
        );
    }

    #[test]
    fn parses_github_issues_and_pulls() {
        assert_eq!(
            parse_link_url("https://github.com/owner/repo/issues/12"),
            Some(Target::GitHub {
                owner: "owner".into(),
                repo: "repo".into(),
                number: 12,
                pull: false,
            })
        );
        assert!(matches!(
            parse_link_url("https://github.com/owner/repo/pull/34"),
            Some(Target::GitHub {
                pull: true,
                number: 34,
                ..
            })
        ));
        // 번호가 없거나 0이면 웹 링크
        assert!(matches!(
            parse_link_url("https://github.com/owner/repo/issues/abc"),
            Some(Target::Web { .. })
        ));
    }

    #[test]
    fn parses_web_and_rejects_other_schemes() {
        assert_eq!(
            parse_link_url("  https://www.example.com/a/b  "),
            Some(Target::Web {
                url: url::Url::parse("https://www.example.com/a/b").unwrap(),
                domain: "example.com".into(),
            })
        );
        assert_eq!(parse_link_url("ftp://example.com/x"), None);
        assert_eq!(parse_link_url("not a url"), None);
    }

    #[test]
    fn status_maps_to_reason() {
        assert_eq!(status_reason(200), None);
        assert_eq!(status_reason(401), Some(Reason::Unauthorized));
        assert_eq!(status_reason(403), Some(Reason::Forbidden));
        assert_eq!(status_reason(404), Some(Reason::NotFound));
        assert_eq!(status_reason(410), Some(Reason::NotFound));
        assert_eq!(status_reason(429), Some(Reason::RateLimited));
        assert_eq!(status_reason(503), Some(Reason::Network));
        assert_eq!(status_reason(400), Some(Reason::Invalid));
        assert_eq!(parse_retry_after(Some(" 30 ")), Some(30));
        assert_eq!(
            parse_retry_after(Some("Wed, 21 Oct 2026 07:28:00 GMT")),
            None
        );
        assert_eq!(parse_retry_after(None), None);
    }

    #[test]
    fn jira_fixture_maps_to_snapshot() {
        let v = json!({
            "key": "PROJ-1",
            "fields": {
                "summary": "  로그인 실패  ",
                "issuetype": {"name": "Bug", "subtask": false, "hierarchyLevel": 0},
                "status": {"name": "진행 중", "statusCategory": {"key": "indeterminate"}},
                "assignee": {"displayName": "김철수"},
                "priority": {"name": "High"},
                "project": {"name": "프로젝트"},
                "updated": "2026-12-01T10:00:00.000+0900"
            }
        });
        let s = serde_json::to_value(jira_snapshot("PROJ-1", &v)).unwrap();
        assert_eq!(
            s,
            json!({
                "provider": "jira",
                "key": "PROJ-1",
                "summary": "로그인 실패",
                "issueType": "bug",
                "status": {"name": "진행 중", "category": "inProgress"},
                "assignee": "김철수",
                "priority": "High",
                "project": "프로젝트",
                "updated": "2026-12-01T10:00:00.000+0900"
            })
        );
    }

    #[test]
    fn jira_omits_unknown_fields_and_maps_subtask() {
        let v = json!({
            "fields": {
                "summary": "하위",
                "issuetype": {"name": "Improvement", "subtask": true},
                "status": {"name": "완료", "statusCategory": {"key": "done"}},
                "assignee": null
            }
        });
        let s = serde_json::to_value(jira_snapshot("PROJ-2", &v)).unwrap();
        assert_eq!(s["issueType"], "subtask");
        assert_eq!(s["status"]["category"], "done");
        assert!(s.get("assignee").is_none());
        assert!(s.get("priority").is_none());
        // 알 수 없는 이슈 유형이면 키를 뺀다
        let v2 = json!({"fields": {"issuetype": {"name": "Improvement"}}});
        let s2 = serde_json::to_value(jira_snapshot("PROJ-3", &v2)).unwrap();
        assert!(s2.get("issueType").is_none());
        assert_eq!(s2["summary"], "PROJ-3");
    }

    #[test]
    fn confluence_fixture_strips_tags_and_truncates() {
        let long = "<p>가 &amp; 나</p>".repeat(100);
        let v = json!({
            "id": "12345",
            "title": "온보딩 가이드",
            "version": {"createdAt": "2026-11-30T09:00:00.000Z", "number": 4},
            "body": {"storage": {"value": long}}
        });
        let s = confluence_snapshot(Some("ENG"), &v).unwrap();
        let out = serde_json::to_value(&s).unwrap();
        assert_eq!(out["provider"], "confluence");
        assert_eq!(out["space"], "ENG");
        assert_eq!(out["updated"], "2026-11-30T09:00:00.000Z");
        let excerpt = out["excerpt"].as_str().unwrap();
        assert!(excerpt.chars().count() <= EXCERPT_MAX);
        assert!(excerpt.starts_with("가 & 나"));
        assert!(!excerpt.contains('<'));
        assert!(out.get("author").is_none());
    }

    #[test]
    fn github_fixture_maps_states() {
        let merged = json!({"title": "Fix", "state": "closed", "draft": false,
            "pull_request": {"merged_at": "2026-11-01T00:00:00Z"}, "user": {"login": "amy"},
            "updated_at": "2026-11-02T00:00:00Z"});
        let s = serde_json::to_value(github_snapshot("o", "r", 3, &merged).unwrap()).unwrap();
        assert_eq!(s["provider"], "github");
        assert_eq!(s["kind"], "pull");
        assert_eq!(s["state"], "merged");
        assert_eq!(s["repo"], "o/r");
        assert_eq!(s["author"], "amy");

        let draft = json!({"title": "WIP", "state": "open", "draft": true,
            "pull_request": {"merged_at": null}});
        let s = serde_json::to_value(github_snapshot("o", "r", 4, &draft).unwrap()).unwrap();
        assert_eq!(s["state"], "draft");
        assert!(s.get("author").is_none());

        let closed = json!({"title": "Bug", "state": "closed"});
        let s = serde_json::to_value(github_snapshot("o", "r", 5, &closed).unwrap()).unwrap();
        assert_eq!(s["kind"], "issue");
        assert_eq!(s["state"], "closed");
    }

    #[test]
    fn head_scanner_reads_og_and_title() {
        let html = r#"<!doctype html><html><head>
            <meta charset="utf-8">
            <title>Fallback &amp; Title</title>
            <meta property='og:title' content="OG &quot;Title&quot;">
            <meta content="설명 &#x41;" name=description>
            <meta property="og:site_name" content="Site"/>
            <meta property="og:description" content="OG desc">
            </head><body><meta property="og:title" content="late"></body></html>"#;
        let m = scan_head(html);
        assert_eq!(m.og_title.as_deref(), Some("OG \"Title\""));
        assert_eq!(m.title.as_deref(), Some("Fallback & Title"));
        assert_eq!(m.description.as_deref(), Some("설명 A"));
        assert_eq!(m.og_site_name.as_deref(), Some("Site"));
        assert_eq!(m.og_description.as_deref(), Some("OG desc"));
    }

    #[test]
    fn web_snapshot_falls_back_to_domain_and_truncates() {
        let url = url::Url::parse("https://www.example.com/x").unwrap();
        let s = serde_json::to_value(web_snapshot(&url, "<html><head></head></html>")).unwrap();
        assert_eq!(
            s,
            json!({"provider": "web", "title": "example.com", "domain": "example.com"})
        );

        let big = format!("<title>{}</title>", "가".repeat(400));
        let s = serde_json::to_value(web_snapshot(&url, &big)).unwrap();
        assert_eq!(s["title"].as_str().unwrap().chars().count(), TITLE_MAX);
    }

    #[test]
    fn fetch_result_shape_omits_empty_fields() {
        let ok = serde_json::to_value(LinkFetchResult::ok(LinkSnapshot::Web {
            title: "t".into(),
            description: None,
            site_name: None,
            domain: "d".into(),
        }))
        .unwrap();
        assert_eq!(ok["ok"], true);
        assert!(ok.get("reason").is_none());
        let rl = serde_json::to_value(LinkFetchResult::fail(Failure {
            reason: Reason::RateLimited,
            retry_after: Some(12),
        }))
        .unwrap();
        assert_eq!(
            rl,
            json!({"ok": false, "reason": "rateLimited", "retryAfter": 12})
        );
    }

    #[test]
    fn atlassian_auth_uses_basic_only_with_email() {
        assert_eq!(
            atlassian_auth(Some("a@b.c"), "tok"),
            format!(
                "Basic {}",
                base64::engine::general_purpose::STANDARD.encode("a@b.c:tok")
            )
        );
        assert_eq!(atlassian_auth(None, "tok"), "Bearer tok");
    }
}
