//! 블록 id (SYNC-10, 스키마 11, docs/product/sync.md §7.2). `src/lib/block-ids.ts`의 Rust 이식이다.
//!
//! 병합은 블록 `attrs.bid`로 블록을 맞춘다. bid가 없는 페이지(MCP 서버가 쓴 페이지, 스키마 11 이전 페이지)는
//! 프론트엔드가 읽을 때 `ensure_block_ids`로 채운다. 여기서도 **같은 규칙·같은 결과**여야 두 쪽이 같은 id를 낸다:
//! id는 페이지 id와 블록 위치(경로)만으로 정해지고, 시드는 UTF-16 코드 단위로 만든다.

use serde_json::{Map, Value};
use std::collections::HashSet;

pub const BLOCK_ID_ATTR: &str = "bid";

/// 글자 안에 놓이는(인라인) 노드 — id를 주지 않는다. 에디터 스키마와 같아야 한다 (block-ids.ts `INLINE_NODE_TYPES`).
pub const INLINE_NODE_TYPES: &[&str] = &[
    "text",
    "hardBreak",
    "pageMention",
    "dateChip",
    "linkChip",
    "inlineMath",
    "emoji",
];

const ALPHABET: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
const ID_LEN: usize = 10;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

/// 인라인 노드 종류인가
pub fn is_inline(node_type: &str) -> bool {
    INLINE_NODE_TYPES.contains(&node_type)
}

/// `^[0-9a-z]{6,16}$` — 올바른 블록 id 모양인가
pub fn is_block_id(s: &str) -> bool {
    (6..=16).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
}

/// FNV-1a 64비트 → 0-9a-z 10자. 암호용이 아니라 흩어 놓기용이다.
/// TS의 `BigInt` 곱셈은 `& 0xffff…`로 64비트에 가두므로 `wrapping_mul`과 같다.
pub fn stable_id(seed: &str) -> String {
    let mut h = FNV_OFFSET;
    for unit in seed.encode_utf16() {
        h ^= u64::from(unit);
        h = h.wrapping_mul(FNV_PRIME);
    }
    let mut out = String::with_capacity(ID_LEN);
    for _ in 0..ID_LEN {
        out.push(char::from(ALPHABET[(h % 36) as usize]));
        h /= 36;
    }
    out
}

/// 노드의 `attrs.bid` 문자열 (없거나 문자열이 아니면 None)
fn bid_attr(node: &Map<String, Value>) -> Option<&str> {
    node.get("attrs")?.as_object()?.get(BLOCK_ID_ATTR)?.as_str()
}

fn node_type(node: &Map<String, Value>) -> Option<&str> {
    node.get("type")?.as_str()
}

/// 문서의 블록마다 올바르고 겹치지 않는 `bid`를 둔다 (ensureBlockIds와 같은 규칙).
/// 앞에서부터(자식 먼저, 뒤에 자기 자신) 처음 나온 올바른 id를 살리고, 다시 나온 id·잘못된 id는 새로 만든다.
/// 새 id는 페이지 id + 경로(`.0.2.1` 꼴, 루트는 빈 문자열)로 시드를 만들고, 겹치면 `#1`, `#2`… 를 붙여 다시 만든다.
pub fn ensure_block_ids(doc: &Value, page_id: &str) -> Value {
    let mut keep = HashSet::new();
    collect_keep(doc, &mut keep);
    let mut out = doc.clone();
    let mut filler = Filler {
        page_id,
        keep,
        seen: HashSet::new(),
    };
    filler.walk(&mut out, "");
    out
}

/// 살릴 가능성이 있는 올바른 id를 모두 모은다 (새 id가 뒤에 나오는 기존 id와 겹치지 않게)
fn collect_keep(v: &Value, keep: &mut HashSet<String>) {
    let Some(node) = v.as_object() else {
        return;
    };
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for c in children {
            collect_keep(c, keep);
        }
    }
    match node_type(node) {
        Some("doc") | None => return,
        Some(t) if is_inline(t) => return,
        Some(_) => {}
    }
    if let Some(id) = bid_attr(node).filter(|s| is_block_id(s)) {
        keep.insert(id.to_owned());
    }
}

struct Filler<'a> {
    page_id: &'a str,
    keep: HashSet<String>,
    seen: HashSet<String>,
}

impl Filler<'_> {
    fn walk(&mut self, v: &mut Value, path: &str) {
        let Some(node) = v.as_object_mut() else {
            return;
        };
        if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
            for (i, c) in children.iter_mut().enumerate() {
                self.walk(c, &format!("{path}.{i}"));
            }
        }
        // 블록이 아니면 (doc, 종류 없음, 인라인) 자식만 처리하고 끝낸다
        let is_block = match node_type(node) {
            None => false,
            Some(t) => t != "doc" && !is_inline(t),
        };
        if !is_block {
            return;
        }
        if let Some(cur) = bid_attr(node).filter(|c| is_block_id(c) && !self.seen.contains(*c)) {
            self.seen.insert(cur.to_owned());
            return;
        }
        let mut id = stable_id(&format!("{}{path}", self.page_id));
        let mut salt = 1;
        while self.seen.contains(&id) || self.keep.contains(&id) {
            id = stable_id(&format!("{}{path}#{salt}", self.page_id));
            salt += 1;
        }
        self.seen.insert(id.clone());
        // attrs가 객체가 아니면 빈 객체로 바꾼다 (TS: isNode(node.attrs) ? node.attrs : {})
        let mut attrs = match node.remove("attrs") {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        };
        attrs.insert(BLOCK_ID_ATTR.to_owned(), Value::String(id));
        node.insert("attrs".to_owned(), Value::Object(attrs));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn block_id_shape() {
        assert!(is_block_id("abc123"));
        assert!(is_block_id("0123456789abcdef"));
        assert!(!is_block_id("abc12"));
        assert!(!is_block_id("0123456789abcdefg"));
        assert!(!is_block_id("ABC123"));
        assert!(!is_block_id("abc-123"));
        assert!(!is_block_id("abc1234é"));
    }

    #[test]
    fn stable_id_is_ten_base36_chars() {
        let id = stable_id("page.0");
        assert_eq!(id.len(), 10);
        assert!(is_block_id(&id));
    }

    #[test]
    fn fills_missing_and_keeps_valid() {
        let doc = json!({"type": "doc", "content": [
            {"type": "paragraph", "attrs": {"bid": "keepme0001"}, "content": [{"type": "text", "text": "a"}]},
            {"type": "paragraph", "content": [{"type": "text", "text": "b"}]}
        ]});
        let out = ensure_block_ids(&doc, "P1");
        assert_eq!(out["content"][0]["attrs"]["bid"], "keepme0001");
        let filled = out["content"][1]["attrs"]["bid"].as_str().unwrap();
        assert_eq!(filled, stable_id("P1.1"));
    }

    #[test]
    fn inline_nodes_get_no_id() {
        let doc = json!({"type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "pageMention", "attrs": {"pageId": "x"}}]}
        ]});
        let out = ensure_block_ids(&doc, "P1");
        assert!(
            out["content"][0]["content"][0]
                .get("attrs")
                .unwrap()
                .get("bid")
                .is_none()
        );
        assert!(out["content"][0]["attrs"]["bid"].is_string());
    }

    #[test]
    fn idempotent() {
        let doc = json!({"type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "b"}]}
        ]});
        let once = ensure_block_ids(&doc, "P1");
        assert_eq!(ensure_block_ids(&once, "P1"), once);
    }

    // TS 원본(src/lib/block-ids.ts ensureBlockIds)으로 만든 기대값. 생성: scratchpad gen-parity.mjs
    #[test]
    fn parity_nested_list_code_hr() {
        let input: Value = serde_json::from_str(r#####"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Intro "},{"type":"text","text":"bold","marks":[{"type":"bold"}]}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"one"}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"one-a"}]}]}]}]},{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"two"}]}]}]},{"type":"codeBlock","attrs":{"language":"ts"},"content":[{"type":"text","text":"const a = 1;\nconst b = 2;"}]},{"type":"horizontalRule"},{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"quoted"}]}]}]}"#####).unwrap();
        let expected: Value = serde_json::from_str(r#####"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Intro "},{"type":"text","text":"bold","marks":[{"type":"bold"}]}],"attrs":{"bid":"2sw2osyc9b"}},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"one"}],"attrs":{"bid":"lkx55xef1y"}},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"one-a"}],"attrs":{"bid":"igi00yie8i"}}],"attrs":{"bid":"0bdfsxytah"}}],"attrs":{"bid":"2kvb8td11y"}}],"attrs":{"bid":"jwmp9xgkmj"}},{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"two"}],"attrs":{"bid":"e453t91n10"}}],"attrs":{"bid":"0wkvctf6mj"}}],"attrs":{"bid":"lsywkwzq9b"}},{"type":"codeBlock","attrs":{"language":"ts","bid":"0rseukwk8b"},"content":[{"type":"text","text":"const a = 1;\nconst b = 2;"}]},{"type":"horizontalRule","attrs":{"bid":"jru8roxy8b"}},{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"quoted"}],"attrs":{"bid":"w2tfj0olqx"}}],"attrs":{"bid":"ypoq0dus7b"}}]}"#####).unwrap();
        assert_eq!(
            ensure_block_ids(&input, "01JDK3Q7M2ZV8E5N4XW9R6T0B1"),
            expected
        );
    }

    #[test]
    fn parity_table_mention_inline() {
        let input: Value = serde_json::from_str(r#####"{"type":"doc","content":[{"type":"table","content":[{"type":"tableRow","content":[{"type":"tableHeader","content":[{"type":"paragraph","content":[{"type":"text","text":"H"}]}]},{"type":"tableCell","attrs":{"colspan":1},"content":[{"type":"paragraph","content":[{"type":"text","text":"see "},{"type":"pageMention","attrs":{"pageId":"01JDK3Q7M2ZV8E5N4XW9R6T0B1"}},{"type":"text","text":" now"}]}]}]}]},{"type":"paragraph","content":[{"type":"text","text":"a"},{"type":"hardBreak"},{"type":"dateChip","attrs":{"date":"2026-12-01"}},{"type":"emoji","attrs":{"name":"smile"}},{"type":"inlineMath","attrs":{"latex":"x"}},{"type":"linkChip","attrs":{"href":"https://example.com"}},{"type":"text","text":"b"}]},{"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false},"content":[{"type":"paragraph","content":[{"type":"text","text":"todo"}]}]}]}]}"#####).unwrap();
        let expected: Value = serde_json::from_str(r#####"{"type":"doc","content":[{"type":"table","content":[{"type":"tableRow","content":[{"type":"tableHeader","content":[{"type":"paragraph","content":[{"type":"text","text":"H"}],"attrs":{"bid":"cx9sl8gaqc"}}],"attrs":{"bid":"m2u5k2diyk"}},{"type":"tableCell","attrs":{"colspan":1,"bid":"53wzg6ewyk"},"content":[{"type":"paragraph","content":[{"type":"text","text":"see "},{"type":"pageMention","attrs":{"pageId":"01JDK3Q7M2ZV8E5N4XW9R6T0B1"}},{"type":"text","text":" now"}],"attrs":{"bid":"nox5efy1le"}}]}],"attrs":{"bid":"kn6b2ddmcr"}}],"attrs":{"bid":"esxal05qb2"}},{"type":"paragraph","content":[{"type":"text","text":"a"},{"type":"hardBreak"},{"type":"dateChip","attrs":{"date":"2026-12-01"}},{"type":"emoji","attrs":{"name":"smile"}},{"type":"inlineMath","attrs":{"latex":"x"}},{"type":"linkChip","attrs":{"href":"https://example.com"}},{"type":"text","text":"b"}],"attrs":{"bid":"xsz4i464c2"}},{"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false,"bid":"il68pmivnp"},"content":[{"type":"paragraph","content":[{"type":"text","text":"todo"}],"attrs":{"bid":"0atymhyuwm"}}]}],"attrs":{"bid":"crtmrs2ya2"}}]}"#####).unwrap();
        assert_eq!(
            ensure_block_ids(&input, "01JDK3Q7M2ZV8E5N4XW9R6T0C2"),
            expected
        );
    }

    #[test]
    fn parity_dup_invalid_bids() {
        let input: Value = serde_json::from_str(r#####"{"type":"doc","content":[{"type":"paragraph","attrs":{"bid":"abc"},"content":[{"type":"text","text":"short bid"}]},{"type":"paragraph","attrs":{"bid":"dupdup0001"},"content":[{"type":"text","text":"first"}]},{"type":"paragraph","attrs":{"bid":"dupdup0001"},"content":[{"type":"text","text":"duplicate"}]},{"type":"paragraph","attrs":{"bid":"Upper12345"},"content":[{"type":"text","text":"uppercase"}]},{"type":"bulletList","attrs":{"bid":"keep000002"},"content":[{"type":"listItem","attrs":{"bid":42},"content":[{"type":"paragraph","attrs":{"bid":"keep000002"},"content":[{"type":"text","text":"inner"}]}]}]},{"type":"blockquote","attrs":null,"content":[{"type":"paragraph","content":[{"type":"text","text":"null attrs"}]}]},{"type":"paragraph","attrs":"oops","content":[{"type":"text","text":"string attrs"}]},{"type":"paragraph","attrs":{"other":1}},{"type":"codeBlock","content":[{"type":"text","text":"x"}]},{"foo":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"untyped parent"}]}]}]}"#####).unwrap();
        let expected: Value = serde_json::from_str(r#####"{"type":"doc","content":[{"type":"paragraph","attrs":{"bid":"395e6pg3ce"},"content":[{"type":"text","text":"short bid"}]},{"type":"paragraph","attrs":{"bid":"dupdup0001"},"content":[{"type":"text","text":"first"}]},{"type":"paragraph","attrs":{"bid":"5a920xivce"},"content":[{"type":"text","text":"duplicate"}]},{"type":"paragraph","attrs":{"bid":"m9783thhce"},"content":[{"type":"text","text":"uppercase"}]},{"type":"bulletList","attrs":{"bid":"z6x1j9cjae"},"content":[{"type":"listItem","attrs":{"bid":"9h3rhf0whs"},"content":[{"type":"paragraph","attrs":{"bid":"keep000002"},"content":[{"type":"text","text":"inner"}]}]}]},{"type":"blockquote","attrs":{"bid":"g6v7m5b5ae"},"content":[{"type":"paragraph","content":[{"type":"text","text":"null attrs"}],"attrs":{"bid":"2l8hajujq4"}}]},{"type":"paragraph","attrs":{"bid":"181qchebbe"},"content":[{"type":"text","text":"string attrs"}]},{"type":"paragraph","attrs":{"other":1,"bid":"i7zvfddxae"}},{"type":"codeBlock","content":[{"type":"text","text":"x"}],"attrs":{"bid":"v4ppvt7z8e"}},{"foo":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"untyped parent"}],"attrs":{"bid":"q6hrk18g96"}}]}]}"#####).unwrap();
        assert_eq!(ensure_block_ids(&input, "p😀한-01JDK3Q7M2ZV"), expected);
    }
}
