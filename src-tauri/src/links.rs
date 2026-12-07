//! 외부 링크 미리보기 가져오기 (EDIT-39·40, ADR-032 2단계). `link_fetch` 커맨드.
//! URL 해석은 `src/lib/links/parse-url.ts`와 같은 규칙이다. 연결 목록·토큰은 `connections.rs`.
//! 토큰은 연결의 사이트 호스트(GitHub는 api.github.com)로만 보낸다. 리다이렉트를 따르지 않는다
//! (웹 링크만 한 단계씩 따라가며 매번 공개 주소인지 검사한다).

use std::io::Read;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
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

    if let Some(key) = jira_issue_key(&host, &parts, &query) {
        return Some(Target::Jira { host, key });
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
        // /wiki/spaces/KEY/pages/12345/Title · 편집 화면 /wiki/spaces/KEY/pages/edit-v2/12345
        if part(1) == Some("spaces") && part(3) == Some("pages") {
            let at = if matches!(part(4), Some("edit-v2" | "edit")) {
                5
            } else {
                4
            };
            if let Some(id) = part(at).filter(|p| all_digits(p)) {
                let title_hint = part(at + 1)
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

/// Jira 이슈 키를 URL에서 찾는다. 키는 대문자로 맞춘다. `src/lib/links/parse-url.ts`의 `jiraIssueKey`와 같은 규칙:
/// - 어느 호스트든 `/browse/KEY-1`
/// - Atlassian Cloud 호스트만 `?selectedIssue=` · `?issueKey=`, `…/issues/KEY-1`, 마지막 경로 조각이 키인 주소
fn jira_issue_key(
    host: &str,
    parts: &[String],
    query: &dyn Fn(&str) -> Option<String>,
) -> Option<String> {
    let as_key = |v: Option<&str>| v.map(str::to_ascii_uppercase).filter(|k| is_issue_key(k));
    let part = |i: usize| parts.get(i).map(String::as_str);
    if part(0) == Some("browse") {
        if let Some(k) = as_key(part(1)) {
            return Some(k);
        }
    }
    let cloud = ["atlassian.net", "jira.com"]
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")));
    let from_query = || {
        ["selectedIssue", "issueKey"]
            .iter()
            .find_map(|name| as_key(query(name).as_deref()))
    };
    if !cloud {
        // 자체 호스팅(Data Center): /jira/… · /secure/RapidBoard.jspa 의 쿼리만 본다
        return if matches!(part(0), Some("jira") | Some("secure")) {
            from_query()
        } else {
            None
        };
    }
    if part(0) == Some("wiki") {
        return None;
    }
    if let Some(k) = from_query() {
        return Some(k);
    }
    if let Some(i) = parts.iter().position(|p| p == "issues" || p == "issue") {
        if let Some(k) = as_key(part(i + 1)) {
            return Some(k);
        }
    }
    as_key(parts.last().map(String::as_str))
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
            // 본문은 발췌에만 쓴다. 본문이 커서 응답이 한도(1MB)를 넘으면 본문 없이 다시 받는다 (제목 · 수정 시각만)
            let v = match atlassian_get(
                app,
                conn,
                &format!("/wiki/api/v2/pages/{page_id}?body-format=storage"),
            ) {
                Err(f) if f.reason == Reason::Invalid => {
                    atlassian_get(app, conn, &format!("/wiki/api/v2/pages/{page_id}"))?
                }
                other => other?,
            };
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

// ---------------------------------------------------------------------------
// 검색 (EDIT-41, external-links.md §2.4 · §6). `link_search` 커맨드
// ---------------------------------------------------------------------------

/// 검색 결과 최대 개수
const SEARCH_MAX: usize = 10;
const JQL_EMPTY: &str =
    "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC";
/// 텍스트 검색어에서 따옴표·역슬래시와 함께 공백으로 바꾸는 JQL 예약 문자
const JQL_RESERVED: &[char] = &[
    '+', '-', '&', '|', '!', '(', ')', '{', '}', '[', ']', '^', '~', '*', '?', ':', '/',
];

/// 검색 대상 (`lib/storage`의 `LinkSearchSource`와 같은 값)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchSource {
    Jira,
    GitHub,
}

/// 검색 결과 한 줄 (`LinkSearchItem`)
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkSearchItem {
    pub url: String,
    pub snapshot: LinkSnapshot,
}

/// `link_search` 결과. 실패도 오류가 아니라 `ok: false`와 사유로 돌려준다
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkSearchResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<LinkSearchItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
}

impl LinkSearchResult {
    fn ok(items: Vec<LinkSearchItem>) -> Self {
        Self {
            ok: true,
            items: Some(items),
            reason: None,
            retry_after: None,
        }
    }

    fn fail(f: Failure) -> Self {
        Self {
            ok: false,
            items: None,
            reason: Some(f.reason),
            retry_after: f.retry_after,
        }
    }
}

/// 검색어가 JQL인가: 비교 연산자(`!=`도 `=`에 포함)가 있거나 `order by`로 시작·포함
fn is_jql(q: &str) -> bool {
    if ["=", "~", "<", ">"].iter().any(|op| q.contains(op)) {
        return true;
    }
    let lower = q.to_ascii_lowercase();
    lower.starts_with("order by") || lower.contains(" order by ")
}

/// 텍스트 검색어를 JQL에 안전한 글자로 바꾼다 (따옴표 · 역슬래시 · 예약 문자 → 공백, 공백 줄이기)
fn jql_text(q: &str) -> String {
    q.chars()
        .map(|c| {
            if c == '"' || c == '\\' || JQL_RESERVED.contains(&c) {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// 검색어 → JQL (순수 함수)
pub fn jql_for_query(query: &str) -> String {
    let q = query.trim();
    if q.is_empty() {
        return JQL_EMPTY.to_string();
    }
    if is_jql(q) {
        return q.to_string();
    }
    let t = jql_text(q);
    if t.is_empty() {
        return JQL_EMPTY.to_string();
    }
    format!(r#"(summary ~ "{t}*" OR text ~ "{t}") ORDER BY updated DESC"#)
}

/// 검색어가 이슈 키 모양이면 대문자 키 (`proj-12` → `PROJ-12`)
fn issue_key_of(query: &str) -> Option<String> {
    let up = query.trim().to_ascii_uppercase();
    is_issue_key(&up).then_some(up)
}

/// 쿼리 문자열 (`+`는 공백, 나머지는 퍼센트 인코딩)
fn query_string(params: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in params {
        s.append_pair(k, v);
    }
    s.finish()
}

/// Jira 검색 응답의 `issues[]` 한 건 → (키, 항목). 키가 없으면 건너뛴다
fn jira_item(site: &str, v: &Value) -> Option<(String, LinkSearchItem)> {
    let key = v["key"].as_str()?;
    let snapshot = jira_snapshot(key, v);
    Some((
        key.to_string(),
        LinkSearchItem {
            url: format!("{site}/browse/{key}"),
            snapshot,
        },
    ))
}

/// Jira 검색 응답 전체 → (키, 항목) 목록 (테스트 대상)
fn jira_hits(
    site: &str,
    body: &Value,
) -> std::result::Result<Vec<(String, LinkSearchItem)>, Failure> {
    let issues = body["issues"]
        .as_array()
        .ok_or(Failure::from(Reason::Invalid))?;
    Ok(issues.iter().filter_map(|v| jira_item(site, v)).collect())
}

/// 키 기준으로 중복을 거르고 최대 개수로 자른다 (앞에 온 것이 이긴다)
fn dedupe_hits(hits: Vec<(String, LinkSearchItem)>) -> Vec<LinkSearchItem> {
    let mut seen = std::collections::HashSet::new();
    hits.into_iter()
        .filter(|(key, _)| seen.insert(key.clone()))
        .map(|(_, item)| item)
        .take(SEARCH_MAX)
        .collect()
}

/// GitHub 검색 계획 (순수 함수 결과)
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GitHubPlan {
    /// `owner/repo#N`: 항목 하나를 직접 가져온다
    Direct {
        owner: String,
        repo: String,
        number: u64,
    },
    /// 검색 API의 `q`
    Search(String),
}

/// `owner/repo` 한 토큰을 나눈다 (이름 규칙 검사 포함)
fn split_repo(s: &str) -> Option<(&str, &str)> {
    let (owner, repo) = s.split_once('/')?;
    (valid_github_name(owner) && valid_github_name(repo)).then_some((owner, repo))
}

/// 한정자 모양 토큰이 있나: `word:` 뒤에 값이 붙은 것 (`repo:`, `is:`, `org:` …)
fn has_qualifier(q: &str) -> bool {
    q.split_whitespace().any(|tok| {
        tok.split_once(':').is_some_and(|(name, rest)| {
            !name.is_empty()
                && !rest.is_empty()
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
    })
}

/// GitHub 검색어 → 계획 (순수 함수)
pub fn github_plan(query: &str) -> GitHubPlan {
    let q = query.trim();
    if q.is_empty() {
        return GitHubPlan::Search("involves:@me".to_string());
    }
    if let Some((repo_part, num)) = q.split_once('#') {
        if let Some((owner, repo)) = split_repo(repo_part) {
            if all_digits(num) {
                if let Ok(number) = num.parse::<u64>() {
                    return GitHubPlan::Direct {
                        owner: owner.to_string(),
                        repo: repo.to_string(),
                        number,
                    };
                }
            }
        }
    }
    if let Some((first, rest)) = q.split_once(char::is_whitespace) {
        let rest = rest.trim();
        if !rest.is_empty() && split_repo(first).is_some() {
            return GitHubPlan::Search(format!("repo:{first} {rest}"));
        }
    }
    if has_qualifier(q) {
        return GitHubPlan::Search(q.to_string());
    }
    GitHubPlan::Search(format!("{q} involves:@me"))
}

/// GitHub 항목 하나 (저장소는 `repository_url`에서 읽는다). 모양이 어긋나면 `None` (테스트 대상)
fn github_item(v: &Value) -> Option<LinkSearchItem> {
    let (owner, repo) = v["repository_url"]
        .as_str()?
        .strip_prefix("https://api.github.com/repos/")?
        .split_once('/')?;
    let number = v["number"].as_u64()?;
    let url = v["html_url"]
        .as_str()
        .filter(|u| u.starts_with("https://"))?
        .to_string();
    let snapshot = github_snapshot(owner, repo, number, v)?;
    Some(LinkSearchItem { url, snapshot })
}

/// GitHub `GET` (토큰은 `api.github.com`으로만 보낸다)
fn github_get(url: &str, token: &str) -> std::result::Result<Value, Failure> {
    let auth = format!("Bearer {token}");
    get_json(
        url,
        &[
            ("Accept", "application/vnd.github+json"),
            ("X-GitHub-Api-Version", "2022-11-28"),
            ("Authorization", auth.as_str()),
        ],
    )
}

fn github_search(token: &str, query: &str) -> std::result::Result<Vec<LinkSearchItem>, Failure> {
    match github_plan(query) {
        GitHubPlan::Direct {
            owner,
            repo,
            number,
        } => {
            let url = format!("https://api.github.com/repos/{owner}/{repo}/issues/{number}");
            match github_get(&url, token) {
                Ok(v) => Ok(github_item(&v).into_iter().collect()),
                Err(f) if f.reason == Reason::NotFound => Ok(Vec::new()),
                Err(f) => Err(f),
            }
        }
        GitHubPlan::Search(q) => {
            let qs = query_string(&[
                ("q", q.as_str()),
                ("per_page", "10"),
                ("sort", "updated"),
                ("order", "desc"),
            ]);
            let v = github_get(&format!("https://api.github.com/search/issues?{qs}"), token)?;
            let items = v["items"]
                .as_array()
                .ok_or(Failure::from(Reason::Invalid))?;
            Ok(items
                .iter()
                .filter_map(github_item)
                .take(SEARCH_MAX)
                .collect())
        }
    }
}

fn jira_search(
    app: &AppHandle,
    conn: &Connection,
    query: &str,
) -> std::result::Result<Vec<LinkSearchItem>, Failure> {
    let site = conn.site.as_deref().ok_or(Reason::Invalid)?;
    // Cloud(이메일 있음)는 v3, Data Center(Bearer)는 v2
    let ver = if conn.email.is_some() { "3" } else { "2" };
    let mut hits = Vec::new();
    // 키 모양이면 그 항목을 맨 위에. 없으면 건너뛴다
    if let Some(key) = issue_key_of(query) {
        match atlassian_get(
            app,
            conn,
            &format!("/rest/api/{ver}/issue/{key}?fields={JIRA_FIELDS}"),
        ) {
            Ok(v) => hits.extend(jira_item(site, &v)),
            Err(f) if f.reason == Reason::NotFound => {}
            Err(f) => return Err(f),
        }
    }
    let jql = jql_for_query(query);
    let max = SEARCH_MAX.to_string();
    let qs = query_string(&[
        ("jql", jql.as_str()),
        ("fields", JIRA_FIELDS),
        ("maxResults", max.as_str()),
    ]);
    let body = if conn.email.is_some() {
        match atlassian_get(app, conn, &format!("/rest/api/3/search/jql?{qs}")) {
            Err(f) if f.reason == Reason::NotFound => {
                atlassian_get(app, conn, &format!("/rest/api/3/search?{qs}"))?
            }
            other => other?,
        }
    } else {
        atlassian_get(app, conn, &format!("/rest/api/2/search?{qs}"))?
    };
    hits.extend(jira_hits(site, &body)?);
    Ok(dedupe_hits(hits))
}

/// 연결을 고른 뒤 검색한다. 연결이 없으면 요청하지 않고 `unauthorized`
fn search(
    app: &AppHandle,
    source: SearchSource,
    query: &str,
) -> std::result::Result<Vec<LinkSearchItem>, Failure> {
    let list = connections::read_list(app).map_err(|_| Failure::from(Reason::Invalid))?;
    match source {
        SearchSource::Jira => {
            let conn = list
                .iter()
                .find(|c| c.kind == ConnectionKind::Atlassian)
                .ok_or(Reason::Unauthorized)?;
            jira_search(app, conn, query)
        }
        SearchSource::GitHub => {
            let conn = list
                .iter()
                .find(|c| c.kind == ConnectionKind::GitHub)
                .ok_or(Reason::Unauthorized)?;
            let token = connections::token_get(app, &conn.id)
                .ok()
                .flatten()
                .ok_or(Reason::Unauthorized)?;
            github_search(&token, query)
        }
    }
}

/// 외부 항목을 검색한다 (EDIT-41). 실패도 `ok: false`와 사유로 돌려준다
#[tauri::command]
pub async fn link_search(
    app: AppHandle,
    source: SearchSource,
    query: String,
) -> Result<LinkSearchResult> {
    tauri::async_runtime::spawn_blocking(move || match search(&app, source, &query) {
        Ok(items) => LinkSearchResult::ok(items),
        Err(f) => LinkSearchResult::fail(f),
    })
    .await
    .map_err(|e| StorageError::new("search_failed", e.to_string()))
}

#[cfg(test)]
mod search_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jql_empty_or_reserved_only_uses_default() {
        assert_eq!(jql_for_query(""), JQL_EMPTY);
        assert_eq!(jql_for_query("   "), JQL_EMPTY);
        assert_eq!(jql_for_query("+-()"), JQL_EMPTY);
    }

    #[test]
    fn jql_text_strips_quotes_and_reserved_chars() {
        assert_eq!(
            jql_for_query(r#"fix "login" (bug) C++ a/b"#),
            r#"(summary ~ "fix login bug C a b*" OR text ~ "fix login bug C a b") ORDER BY updated DESC"#
        );
        assert_eq!(
            jql_for_query(r"a\b"),
            r#"(summary ~ "a b*" OR text ~ "a b") ORDER BY updated DESC"#
        );
    }

    #[test]
    fn jql_operators_and_order_by_pass_through() {
        for q in [
            "assignee = currentUser()",
            "status != Done",
            "priority > High",
            "project = ABC ORDER BY created",
            "order by updated",
            "Order By key",
        ] {
            assert_eq!(jql_for_query(q), q);
        }
    }

    #[test]
    fn issue_key_detection() {
        assert_eq!(issue_key_of("  proj-12 ").as_deref(), Some("PROJ-12"));
        assert_eq!(issue_key_of("AB_C-1").as_deref(), Some("AB_C-1"));
        assert_eq!(issue_key_of("A-1"), None);
        assert_eq!(issue_key_of("login bug"), None);
        assert_eq!(issue_key_of("PROJ-12 bug"), None);
    }

    #[test]
    fn github_plan_covers_five_forms() {
        assert_eq!(github_plan(""), GitHubPlan::Search("involves:@me".into()));
        assert_eq!(
            github_plan(" acme/app#42 "),
            GitHubPlan::Direct {
                owner: "acme".into(),
                repo: "app".into(),
                number: 42
            }
        );
        assert_eq!(
            github_plan("acme/app login bug"),
            GitHubPlan::Search("repo:acme/app login bug".into())
        );
        assert_eq!(
            github_plan("repo:acme/app is:open"),
            GitHubPlan::Search("repo:acme/app is:open".into())
        );
        assert_eq!(
            github_plan("login bug"),
            GitHubPlan::Search("login bug involves:@me".into())
        );
    }

    #[test]
    fn jira_search_response_maps_to_items() {
        let body = json!({
            "issues": [
                {
                    "key": "ABC-7",
                    "fields": {
                        "summary": "로그인 버그",
                        "status": { "name": "In Progress" },
                        "issuetype": { "name": "Bug" },
                        "priority": { "name": "High" },
                        "project": { "key": "ABC" },
                        "updated": "2026-12-01T10:00:00.000+0900"
                    }
                },
                { "summary": "no key, skipped" }
            ]
        });
        let hits = jira_hits("https://acme.atlassian.net", &body).unwrap();
        assert_eq!(hits.len(), 1);
        let (key, item) = &hits[0];
        assert_eq!(key, "ABC-7");
        assert_eq!(item.url, "https://acme.atlassian.net/browse/ABC-7");
        let snap = serde_json::to_value(&item.snapshot).unwrap();
        assert_eq!(snap["provider"], "jira");
        assert_eq!(snap["key"], "ABC-7");
        assert_eq!(snap["summary"], "로그인 버그");
    }

    #[test]
    fn dedupe_keeps_first_occurrence() {
        let body = json!({ "issues": [
            { "key": "ABC-1", "fields": { "summary": "first" } },
            { "key": "ABC-1", "fields": { "summary": "second" } }
        ] });
        let items = dedupe_hits(jira_hits("https://x.atlassian.net", &body).unwrap());
        assert_eq!(items.len(), 1);
        let snap = serde_json::to_value(&items[0].snapshot).unwrap();
        assert_eq!(snap["summary"], "first");
    }

    #[test]
    fn github_search_response_maps_to_items() {
        let v = json!({
            "html_url": "https://github.com/acme/app/pull/9",
            "number": 9,
            "title": "Fix login",
            "state": "closed",
            "pull_request": { "merged_at": "2026-12-02T00:00:00Z" },
            "user": { "login": "hong" },
            "updated_at": "2026-12-02T00:00:00Z",
            "repository_url": "https://api.github.com/repos/acme/app"
        });
        let item = github_item(&v).unwrap();
        assert_eq!(item.url, "https://github.com/acme/app/pull/9");
        let snap = serde_json::to_value(&item.snapshot).unwrap();
        assert_eq!(snap["provider"], "github");
        assert_eq!(snap["repo"], "acme/app");
        assert_eq!(snap["kind"], "pull");
        assert_eq!(snap["state"], "merged");
        assert!(github_item(&json!({ "number": 1 })).is_none());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jira_data_center_reads_only_selected_issue_under_jira_or_secure() {
        let key = |u: &str| match parse_link_url(u) {
            Some(Target::Jira { key, .. }) => Some(key),
            _ => None,
        };
        let dc = "https://jira.example.com";
        assert_eq!(
            key(&format!(
                "{dc}/jira/software/projects/AB/boards/1?selectedIssue=AB-12"
            ))
            .as_deref(),
            Some("AB-12")
        );
        assert_eq!(
            key(&format!("{dc}/secure/RapidBoard.jspa?issueKey=ab-13")).as_deref(),
            Some("AB-13")
        );
        assert_eq!(key(&format!("{dc}/issues/AB-14")), None);
        assert_eq!(key(&format!("{dc}/other/page?selectedIssue=AB-15")), None);
    }

    fn jira_target(url: &str) -> Option<(String, String)> {
        match parse_link_url(url)? {
            Target::Jira { host, key } => Some((host, key)),
            _ => None,
        }
    }

    #[test]
    fn jira_keys_from_navigator_queue_and_lowercase_urls() {
        let key = |u: &str| match parse_link_url(u) {
            Some(Target::Jira { key, .. }) => Some(key),
            _ => None,
        };
        let at = |p: &str| key(&format!("https://acme.atlassian.net{p}"));
        assert_eq!(
            at("/jira/software/c/projects/NOTE/issues/NOTE-12?filter=allissues").as_deref(),
            Some("NOTE-12")
        );
        assert_eq!(at("/issues/NOTE-13?jql=x").as_deref(), Some("NOTE-13"));
        assert_eq!(
            at("/jira/servicedesk/projects/HELP/queues/custom/1/HELP-4").as_deref(),
            Some("HELP-4")
        );
        assert_eq!(
            at("/secure/RapidBoard.jspa?rapidView=3&selectedIssue=NOTE-14").as_deref(),
            Some("NOTE-14")
        );
        assert_eq!(at("/browse/note-15").as_deref(), Some("NOTE-15"));
        assert_eq!(at("/jira/software/projects/NOTE/boards/3"), None);
        assert_eq!(key("https://example.com/issues/AB-12"), None);
        // Data Center: /browse만
        assert_eq!(
            key("https://jira.example.com/browse/AB-12").as_deref(),
            Some("AB-12")
        );
    }

    #[test]
    fn confluence_edit_url_has_page_id() {
        assert!(matches!(
            parse_link_url("https://acme.atlassian.net/wiki/spaces/DOC/pages/edit-v2/98765"),
            Some(Target::Confluence { page_id, .. }) if page_id == "98765"
        ));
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
        // 소문자 키도 열리는 주소다 → 대문자로 맞춘다. 키 모양이 아니면 웹
        assert_eq!(
            jira_target("https://acme.atlassian.net/browse/proj-1"),
            Some(("acme.atlassian.net".into(), "PROJ-1".into()))
        );
        assert!(matches!(
            parse_link_url("https://acme.atlassian.net/browse/not_a_key"),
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
