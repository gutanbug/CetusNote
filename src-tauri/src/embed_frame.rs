//! YouTube 임베드 틀 (EDIT-46, ADR-033 · embeds.md §6). 메인 창의 `tauri://localhost`는 Referer를 보내지 않아
//! YouTube 플레이어가 「오류 153」을 낸다. 그래서 루프백 http 주소에서 아주 작은 틀 페이지를 내준다.
//! - 경로는 `GET /yt/{id}[?start=N]` 하나뿐이다. 그 밖의 요청은 404 · 405 · 403(Host 검사)로 끝난다.
//! - 응답 본문은 YouTube `iframe` 하나다. 요청 데이터는 검사를 통과한 id · start 숫자만 들어간다.
//! - 서버는 `embed_frame_origin` 커맨드가 처음 불릴 때 한 번 뜨고 앱이 끝날 때까지 유지한다.
//!   `--mcp` 모드는 창 없이 `run()`에서 빠져나가므로 이 모듈의 서버가 뜨지 않는다.

use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use crate::storage::{Result, StorageError};

/// 요청 머리(헤더) 상한. 넘으면 431
const MAX_HEAD_BYTES: usize = 8 * 1024;
/// 동시에 처리할 연결 수. 넘는 연결은 바로 닫는다
const MAX_HANDLERS: usize = 8;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const YOUTUBE_EMBED: &str = "https://www.youtube-nocookie.com/embed/";

/// 서버 시작 결과. 실패도 한 번만 시도하고 기억한다(루프백 바인딩 실패는 드물다)
static SERVER: OnceLock<std::result::Result<u16, String>> = OnceLock::new();

/// `http://127.0.0.1:{port}`. 서버가 없으면 이 호출에서 뜬다
pub fn origin() -> std::result::Result<String, String> {
    match SERVER.get_or_init(start) {
        Ok(port) => Ok(format!("http://127.0.0.1:{port}")),
        Err(message) => Err(message.clone()),
    }
}

fn start() -> std::result::Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    std::thread::Builder::new()
        .name("embed-frame".into())
        .spawn(move || accept_loop(listener, port))
        .map_err(|e| e.to_string())?;
    Ok(port)
}

/// 동시 처리 수를 세는 자리표. 스레드가 끝나거나 만들어지지 못하면 Drop에서 되돌린다
struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn accept_loop(listener: TcpListener, port: u16) {
    let active = Arc::new(AtomicUsize::new(0));
    for conn in listener.incoming() {
        let Ok(stream) = conn else { continue };
        if active.fetch_add(1, Ordering::SeqCst) >= MAX_HANDLERS {
            active.fetch_sub(1, Ordering::SeqCst);
            continue; // stream이 닫힌다
        }
        let slot = Slot(Arc::clone(&active));
        let _ = std::thread::Builder::new().spawn(move || {
            let _slot = slot;
            handle(stream, port);
        });
    }
}

fn handle(mut stream: TcpStream, port: u16) {
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let answer = match read_head(&mut stream) {
        Ok(head) => answer_for(&head, port),
        Err(status) => Answer::Status(status),
    };
    let _ = write_answer(&mut stream, &answer);
    let _ = stream.shutdown(Shutdown::Both);
}

/// 빈 줄(`\r\n\r\n` 또는 `\n\n`)까지 읽는다. 상한을 넘거나 읽기에 실패하면 상태 코드를 돌려준다
fn read_head(stream: &mut TcpStream) -> std::result::Result<String, u16> {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        if let Some(end) = head_end(&buf) {
            buf.truncate(end);
            return Ok(String::from_utf8_lossy(&buf).into_owned());
        }
        if buf.len() >= MAX_HEAD_BYTES {
            return Err(431);
        }
        let room = (MAX_HEAD_BYTES - buf.len()).min(chunk.len());
        match stream.read(&mut chunk[..room]) {
            Ok(0) | Err(_) => return Err(400),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
}

/// 머리 끝 위치(빈 줄 직전까지의 길이)
fn head_end(buf: &[u8]) -> Option<usize> {
    if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
        return Some(i + 2);
    }
    buf.windows(2).position(|w| w == b"\n\n").map(|i| i + 1)
}

#[derive(Debug, PartialEq)]
pub enum Answer {
    Html(String),
    Status(u16),
}

/// 머리 문자열을 검사해 응답을 고른다. 순서: 형식 → Host → 메서드 → 경로
pub fn answer_for(head: &str, port: u16) -> Answer {
    let Some(parsed) = parse_head(head) else {
        return Answer::Status(400);
    };
    if !host_allowed(parsed.host, port) {
        return Answer::Status(403);
    }
    if parsed.method != "GET" {
        return Answer::Status(405);
    }
    match route(parsed.target) {
        Some((id, start)) => Answer::Html(build_html(id, start)),
        None => Answer::Status(404),
    }
}

#[derive(Debug, PartialEq)]
pub struct Head<'a> {
    pub method: &'a str,
    pub target: &'a str,
    /// Host 헤더 값. 없거나 여러 번 오면 None
    pub host: Option<&'a str>,
}

/// 요청 줄과 헤더를 나눈다. 요청 줄이 `METHOD target HTTP/x.y`가 아니거나 Host가 두 번 오면 None
pub fn parse_head(head: &str) -> Option<Head<'_>> {
    let mut lines = head.lines();
    let mut parts = lines.next()?.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    let version = parts.next()?;
    if parts.next().is_some() || !version.starts_with("HTTP/") {
        return None;
    }
    let mut host: Option<&str> = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("host") {
            if host.is_some() {
                return None;
            }
            host = Some(value.trim());
        }
    }
    Some(Head {
        method,
        target,
        host,
    })
}

/// DNS 재바인딩 방어: Host는 정확히 `127.0.0.1:{port}` 또는 `localhost:{port}`여야 한다
pub fn host_allowed(host: Option<&str>, port: u16) -> bool {
    match host {
        Some(h) => h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"),
        None => false,
    }
}

/// `/yt/{id}` 또는 `/yt/{id}?start={1~6자리}`만 받는다. 그 밖의 모든 형태는 None
pub fn route(target: &str) -> Option<(&str, Option<u32>)> {
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };
    let id = path.strip_prefix("/yt/")?;
    if !is_valid_id(id) {
        return None;
    }
    let start = match query {
        None => None,
        Some(q) => Some(parse_start(q)?),
    };
    Some((id, start))
}

/// YouTube 영상 id: 정확히 11자, `A-Za-z0-9_-`
pub fn is_valid_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `start=N` 한 쌍만 받는다. N은 1~6자리 숫자
pub fn parse_start(query: &str) -> Option<u32> {
    let digits = query.strip_prefix("start=")?;
    if digits.is_empty() || digits.len() > 6 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// 틀 페이지. 입력은 이미 검사된 id·숫자뿐이라 그대로 넣어도 안전하다
pub fn build_html(id: &str, start: Option<u32>) -> String {
    let query = match start {
        Some(n) => format!("?start={n}"),
        None => String::new(),
    };
    format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n\
<style>html,body{{margin:0;height:100%;background:#000}}iframe{{display:block;width:100%;height:100%;border:0}}</style>\n\
</head>\n<body>\n<iframe src=\"{YOUTUBE_EMBED}{id}{query}\" allow=\"fullscreen; picture-in-picture; encrypted-media; clipboard-write\" allowfullscreen referrerpolicy=\"strict-origin-when-cross-origin\"></iframe>\n\
</body>\n</html>\n"
    )
}

fn write_answer(stream: &mut TcpStream, answer: &Answer) -> std::io::Result<()> {
    let response = match answer {
        Answer::Html(body) => format!(
            "HTTP/1.1 200 OK\r\n\
Content-Type: text/html; charset=utf-8\r\n\
Content-Security-Policy: default-src 'none'; frame-src https://www.youtube-nocookie.com; style-src 'unsafe-inline'\r\n\
Referrer-Policy: strict-origin-when-cross-origin\r\n\
X-Content-Type-Options: nosniff\r\n\
Cache-Control: no-store\r\n\
Content-Length: {}\r\n\
Connection: close\r\n\r\n{body}",
            body.len()
        ),
        Answer::Status(code) => format!(
            "HTTP/1.1 {code} {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            reason(*code)
        ),
    };
    stream.write_all(response.as_bytes())?;
    stream.flush()
}

fn reason(code: u16) -> &'static str {
    match code {
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        431 => "Request Header Fields Too Large",
        _ => "Error",
    }
}

/// 웹뷰가 부르는 커맨드. 실패는 프론트엔드에서 「쓸 수 없음」으로 처리한다
#[tauri::command]
pub fn embed_frame_origin() -> Result<String> {
    origin().map_err(|message| StorageError::new("embed_frame_unavailable", message))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "dQw4w9WgXcQ";

    #[test]
    fn accepts_only_eleven_char_ids() {
        assert!(is_valid_id(ID));
        assert!(is_valid_id("abc_-XYZ0-9"));
        assert!(!is_valid_id("dQw4w9WgXc")); // 10자
        assert!(!is_valid_id("dQw4w9WgXcQQ")); // 12자
        assert!(!is_valid_id("../../etc/p")); // 경로 조각
        assert!(!is_valid_id("dQw4w9W%2FXcQ")); // 퍼센트 인코딩
        assert!(!is_valid_id("dQw4w9WgXc?")); // 쿼리 문자
        assert!(!is_valid_id("dQw4w9WgX cQ")); // 공백
    }

    #[test]
    fn parses_start_digits_only() {
        assert_eq!(parse_start("start=90"), Some(90));
        assert_eq!(parse_start("start=999999"), Some(999_999));
        assert_eq!(parse_start("start=1234567"), None); // 7자리
        assert_eq!(parse_start("start="), None);
        assert_eq!(parse_start("start=1m30s"), None);
        assert_eq!(parse_start("start=-1"), None);
        assert_eq!(parse_start("t=90"), None);
        assert_eq!(parse_start("start=9&x=1"), None);
    }

    #[test]
    fn routes_only_the_youtube_path() {
        assert_eq!(route(&format!("/yt/{ID}")), Some((ID, None)));
        assert_eq!(route(&format!("/yt/{ID}?start=42")), Some((ID, Some(42))));
        assert_eq!(route(&format!("/yt/{ID}/")), None);
        assert_eq!(route(&format!("/yt/{ID}?start=42&x=1")), None);
        assert_eq!(route("/yt/"), None);
        assert_eq!(route(&format!("/other/{ID}")), None);
        assert_eq!(route(&format!("/yt/{ID}%2e")), None);
    }

    #[test]
    fn parses_request_head() {
        let head = "GET /yt/dQw4w9WgXcQ HTTP/1.1\r\nHost: 127.0.0.1:5555\r\nUser-Agent: x";
        let parsed = parse_head(head).unwrap();
        assert_eq!(parsed.method, "GET");
        assert_eq!(parsed.target, "/yt/dQw4w9WgXcQ");
        assert_eq!(parsed.host, Some("127.0.0.1:5555"));
        assert_eq!(parse_head("GET /\r\n\r\n"), None); // 버전 없음
        assert_eq!(parse_head("GET / HTTP/1.1 extra\r\n"), None);
        assert_eq!(parse_head("GET / HTTP/1.1\r\nHost: a\r\nhost: b"), None); // Host 중복
        assert_eq!(parse_head("").map(|h| h.host), None);
    }

    #[test]
    fn host_must_match_exactly() {
        assert!(host_allowed(Some("127.0.0.1:5555"), 5555));
        assert!(host_allowed(Some("localhost:5555"), 5555));
        assert!(!host_allowed(Some("127.0.0.1:5556"), 5555));
        assert!(!host_allowed(Some("evil.example:5555"), 5555));
        assert!(!host_allowed(Some("127.0.0.1"), 5555));
        assert!(!host_allowed(Some("localhost.evil:5555"), 5555));
        assert!(!host_allowed(None, 5555));
    }

    #[test]
    fn answers_check_host_then_method_then_path() {
        let ok = format!("GET /yt/{ID} HTTP/1.1\r\nHost: localhost:7\r\n");
        assert!(matches!(answer_for(&ok, 7), Answer::Html(_)));
        let bad_host = format!("GET /yt/{ID} HTTP/1.1\r\nHost: evil:7\r\n");
        assert_eq!(answer_for(&bad_host, 7), Answer::Status(403));
        let post = format!("POST /yt/{ID} HTTP/1.1\r\nHost: localhost:7\r\n");
        assert_eq!(answer_for(&post, 7), Answer::Status(405));
        let missing = "GET /yt/nope HTTP/1.1\r\nHost: localhost:7\r\n";
        assert_eq!(answer_for(missing, 7), Answer::Status(404));
        assert_eq!(answer_for("garbage", 7), Answer::Status(400));
    }

    #[test]
    fn html_contains_only_the_embed_iframe() {
        let html = build_html(ID, Some(90));
        assert!(html.contains(&format!(
            "src=\"https://www.youtube-nocookie.com/embed/{ID}?start=90\""
        )));
        assert!(html.contains("referrerpolicy=\"strict-origin-when-cross-origin\""));
        assert!(!html.contains("<script"));
        assert!(!build_html(ID, None).contains("start="));
    }

    #[test]
    fn server_serves_page_and_404_over_tcp() {
        let port = start().expect("bind loopback");
        let get = |target: &str| -> String {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let req = format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
            s.write_all(req.as_bytes()).unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        };
        let page = get(&format!("/yt/{ID}?start=5"));
        assert!(page.starts_with("HTTP/1.1 200 OK"));
        assert!(page.contains("Cache-Control: no-store"));
        assert!(page.contains(&format!("embed/{ID}?start=5")));
        let missing = get("/nope");
        assert!(missing.starts_with("HTTP/1.1 404 Not Found"));
        assert!(missing.ends_with("\r\n\r\n"));
    }
}
