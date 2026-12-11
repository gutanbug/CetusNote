//! 본문 블록 트리 병합 (SYNC-06, §7.2): 블록의 부모·순서·내용과 목록 순서 규칙.

use super::bids::is_inline;
use super::text::{diff3, to_nodes, to_units};
use super::{ConflictKind, Ctx, merge_keys, obj, sub};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// 세 버전 모두 자식이 있었던 컨테이너 종류. 결과에서 자식이 비면 실패한다 (§7.2 끝 검사)
const CONTAINER_TYPES: &[&str] = &[
    "listItem",
    "bulletList",
    "orderedList",
    "taskList",
    "taskItem",
    "table",
    "tableRow",
    "blockquote",
    "column",
    "columns",
];

/// 노드 종류: 코드 블록 · 자식 블록이 있는 컨테이너 · 글 블록 · 원자(속성만)
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Code,
    Container,
    Text,
    Atom,
}

fn bid_of(v: &Value) -> Option<&str> {
    v.get("attrs")?.get("bid")?.as_str()
}

fn children_of(v: &Value) -> &[Value] {
    match v.get("content").and_then(Value::as_array) {
        Some(a) => a.as_slice(),
        None => &[],
    }
}

/// 한 버전의 블록 색인: bid → 노드, bid → 부모(None은 doc 루트), 부모별 자식 목록(문서 순서)
struct Index<'a> {
    nodes: BTreeMap<String, &'a Value>,
    parent: BTreeMap<String, Option<String>>,
    order: BTreeMap<Option<String>, Vec<String>>,
}

impl<'a> Index<'a> {
    /// 중복 bid가 있으면 None
    fn new(doc: &'a Value) -> Option<Self> {
        let mut ix = Index {
            nodes: BTreeMap::new(),
            parent: BTreeMap::new(),
            order: BTreeMap::new(),
        };
        ix.walk(children_of(doc), None)?;
        Some(ix)
    }

    fn walk(&mut self, children: &'a [Value], parent: Option<&str>) -> Option<()> {
        for ch in children {
            // 인라인 노드(글자 조각·멘션·칩 등)는 블록이 아니라 문단 안의 내용이다
            if ch
                .get("type")
                .and_then(Value::as_str)
                .is_some_and(is_inline)
            {
                continue;
            }
            // bid 없는 블록(가로줄 같은 잎 노드 포함)은 위치를 추적할 수 없다. 버리지 않고 페이지 전체 병합을 실패시킨다
            let bid = bid_of(ch)?;
            if self.nodes.insert(bid.to_owned(), ch).is_some() {
                return None;
            }
            let p = parent.map(str::to_owned);
            self.parent.insert(bid.to_owned(), p.clone());
            self.order.entry(p).or_default().push(bid.to_owned());
            self.walk(children_of(ch), Some(bid))?;
        }
        Some(())
    }
}

/// 블록 하나의 병합 계획
#[derive(Clone)]
struct Plan {
    /// 병합 결과의 부모 (None은 doc 루트)
    parent: Option<String>,
    /// 부모·내용을 가져온 쪽 (0 base, 1 ours, 2 theirs). 상위 사슬을 올라갈 때 쓴다
    src: usize,
    /// 한쪽이 지우고 다른 쪽이 고쳤다 (src 쪽 내용을 남김)
    de: bool,
}

struct Tree<'a, 'c> {
    cx: &'c mut Ctx,
    ix: [Index<'a>; 3],
    plans: BTreeMap<String, Plan>,
    /// 결과에서 부모(키)별 자식 집합
    members: BTreeMap<Option<String>, BTreeSet<String>>,
}

/// doc 루트 병합: content 밖의 키는 키 단위 v3, content는 블록 트리 병합.
/// 결과 검사에 걸리면 cx.failed를 세운다.
pub(super) fn merge_doc(
    cx: &mut Ctx,
    b: Option<&Value>,
    o: Option<&Value>,
    t: Option<&Value>,
) -> Value {
    let null = Value::Null;
    let (bd, od, td) = (b.unwrap_or(&null), o.unwrap_or(&null), t.unwrap_or(&null));
    let ix = match (Index::new(bd), Index::new(od), Index::new(td)) {
        (Some(x), Some(y), Some(z)) => [x, y, z],
        _ => {
            cx.failed = true;
            return Value::Null;
        }
    };
    let mut tree = Tree {
        cx,
        ix,
        plans: BTreeMap::new(),
        members: BTreeMap::new(),
    };
    tree.plan();
    let ch = tree.children(None);
    let mut ids = Vec::new();
    collect_bids(&ch, &mut ids);
    let unique: BTreeSet<&String> = ids.iter().collect();
    if unique.len() != ids.len() || ids.len() != tree.plans.len() {
        tree.cx.failed = true;
    }
    let mut doc = merge_keys(
        tree.cx,
        &|k: &str| format!("content.{k}"),
        ConflictKind::Field,
        [obj(b), obj(o), obj(t)],
        &["content"],
    );
    doc.insert("content".to_owned(), Value::Array(ch));
    Value::Object(doc)
}

fn collect_bids(nodes: &[Value], out: &mut Vec<String>) {
    for n in nodes {
        if let Some(b) = bid_of(n) {
            out.push(b.to_owned());
        }
        collect_bids(children_of(n), out);
    }
}

impl<'a, 'c> Tree<'a, 'c> {
    /// 블록마다 결과 부모와 종류(삭제-수정 여부)를 정한다 (§7.2 부모가 바뀐 블록)
    fn plan(&mut self) {
        let all: BTreeSet<String> = self
            .ix
            .iter()
            .flat_map(|x| x.nodes.keys().cloned())
            .collect();
        let mut plans = BTreeMap::new();
        for bid in all {
            let ix = &self.ix;
            let has: [bool; 3] = std::array::from_fn(|i| ix[i].nodes.contains_key(&bid));
            let par: [Option<String>; 3] =
                std::array::from_fn(|i| ix[i].parent.get(&bid).cloned().flatten());
            let changed =
                |i: usize| ix[0].nodes.get(&bid) != ix[i].nodes.get(&bid) || par[0] != par[i];
            let plan = match has {
                [true, true, true] => {
                    let (pb, po, pt) = (&par[0], &par[1], &par[2]);
                    let (parent, src) = if po == pt {
                        (po, 1)
                    } else if po == pb {
                        (pt, 2)
                    } else if pt == pb {
                        (po, 1)
                    } else {
                        self.cx
                            .conflict(format!("block:{bid}"), ConflictKind::Block);
                        (po, 1)
                    };
                    Some(Plan {
                        parent: parent.clone(),
                        src,
                        de: false,
                    })
                }
                [false, true, true] => {
                    if par[1] != par[2] {
                        self.cx
                            .conflict(format!("block:{bid}"), ConflictKind::Block);
                    }
                    Some(Plan {
                        parent: par[1].clone(),
                        src: 1,
                        de: false,
                    })
                }
                [false, true, false] => Some(Plan {
                    parent: par[1].clone(),
                    src: 1,
                    de: false,
                }),
                [false, false, true] => Some(Plan {
                    parent: par[2].clone(),
                    src: 2,
                    de: false,
                }),
                [true, true, false] if changed(1) => Some(Plan {
                    parent: par[1].clone(),
                    src: 1,
                    de: true,
                }),
                [true, false, true] if changed(2) => Some(Plan {
                    parent: par[2].clone(),
                    src: 2,
                    de: true,
                }),
                _ => None,
            };
            if let Some(p) = plan {
                plans.insert(bid, p);
            }
        }
        // 결과에 남지 않는 부모를 건너뛰고 올라가, 남는 가장 가까운 조상으로 붙인다
        let kept: BTreeSet<String> = plans.keys().cloned().collect();
        for plan in plans.values_mut() {
            while let Some(p) = plan.parent.clone() {
                if kept.contains(&p) {
                    break;
                }
                plan.parent = self.ix[plan.src].parent.get(&p).cloned().flatten();
            }
        }
        for (bid, plan) in &plans {
            self.members
                .entry(plan.parent.clone())
                .or_default()
                .insert(bid.clone());
        }
        self.plans = plans;
    }

    /// 부모의 자식 목록을 병합 결과로 만든다
    fn children(&mut self, parent: Option<&str>) -> Vec<Value> {
        let key = parent.map(str::to_owned);
        let Some(mem) = self.members.get(&key).cloned() else {
            return Vec::new();
        };
        let lists: [Vec<String>; 3] =
            std::array::from_fn(|i| self.ix[i].order.get(&key).cloned().unwrap_or_default());
        let order = merge_order(
            &mem,
            [
                lists[0].as_slice(),
                lists[1].as_slice(),
                lists[2].as_slice(),
            ],
            self.cx.ours_first,
        );
        order.iter().map(|id| self.node(id)).collect()
    }

    fn conflicts(&mut self, path: &str, n: usize) {
        for _ in 0..n {
            self.cx.conflict(path.to_owned(), ConflictKind::Block);
        }
    }

    /// 블록 하나를 결과 노드로 만든다
    fn node(&mut self, bid: &str) -> Value {
        let plan = self.plans[bid].clone();
        let ix = &self.ix;
        let nodes: [Option<&'a Value>; 3] = std::array::from_fn(|i| ix[i].nodes.get(bid).copied());
        let path = format!("block:{bid}");

        if plan.de {
            let Some(v) = nodes[plan.src] else {
                self.cx.failed = true;
                return Value::Null;
            };
            self.cx.conflict(path, ConflictKind::DeleteEdit);
            let mut m = v.as_object().cloned().unwrap_or_default();
            if kind_of(&[Some(v)]) == Kind::Container {
                let ch = self.children(Some(bid));
                set_content(&mut m, ch);
            }
            return Value::Object(m);
        }

        let kind = kind_of(&nodes);
        let mut m = Map::new();
        let ty = self.cx.v3(
            &path,
            ConflictKind::Block,
            sub(nodes[0], "type"),
            sub(nodes[1], "type"),
            sub(nodes[2], "type"),
        );
        let ty_name = ty.as_ref().and_then(Value::as_str).map(str::to_owned);
        if let Some(v) = ty {
            m.insert("type".to_owned(), v);
        }
        let mut attrs = merge_keys(
            self.cx,
            &|_: &str| path.clone(),
            ConflictKind::Block,
            nodes.map(|n| obj(sub(n, "attrs"))),
            &["bid"],
        );
        attrs.insert("bid".to_owned(), Value::String(bid.to_owned()));
        m.insert("attrs".to_owned(), Value::Object(attrs));
        let rest = merge_keys(
            self.cx,
            &|_: &str| path.clone(),
            ConflictKind::Block,
            nodes.map(obj),
            &["type", "content", "attrs"],
        );
        m.extend(rest);

        match kind {
            Kind::Code => {
                let texts = nodes.map(|n| n.map_or_else(String::new, text_of));
                let lines: [Vec<&str>; 3] = std::array::from_fn(|i| texts[i].split('\n').collect());
                let merged = match diff3(
                    lines[0].as_slice(),
                    lines[1].as_slice(),
                    lines[2].as_slice(),
                ) {
                    Some((out, c)) => {
                        self.conflicts(&path, c);
                        out.join("\n")
                    }
                    None => {
                        self.cx.conflict(path.clone(), ConflictKind::Block);
                        texts[1].clone()
                    }
                };
                if !merged.is_empty() {
                    m.insert(
                        "content".to_owned(),
                        json!([{"type": "text", "text": merged}]),
                    );
                }
            }
            Kind::Text => {
                let units = nodes.map(|n| to_units(&inline_of(n)));
                let (out, extra) = match diff3(
                    units[0].as_slice(),
                    units[1].as_slice(),
                    units[2].as_slice(),
                ) {
                    Some((u, c)) => (to_nodes(&u), c),
                    None => (to_nodes(&units[1]), 1),
                };
                self.conflicts(&path, extra);
                if !out.is_empty() {
                    m.insert("content".to_owned(), Value::Array(out));
                }
            }
            Kind::Container => {
                let ch = self.children(Some(bid));
                let all_had = nodes.iter().all(Option::is_some)
                    && nodes.iter().flatten().all(|n| !children_of(n).is_empty());
                if ch.is_empty()
                    && all_had
                    && ty_name
                        .as_deref()
                        .is_some_and(|t| CONTAINER_TYPES.contains(&t))
                {
                    self.cx.failed = true;
                }
                if ty_name.as_deref() == Some("table") && table_broken(nodes, &ch) {
                    self.cx.failed = true;
                }
                set_content(&mut m, ch);
            }
            Kind::Atom => {}
        }
        Value::Object(m)
    }
}

fn kind_of(nodes: &[Option<&Value>]) -> Kind {
    let present = || nodes.iter().flatten();
    if present().any(|n| n.get("type").and_then(Value::as_str) == Some("codeBlock")) {
        Kind::Code
    } else if present().any(|n| children_of(n).iter().any(|c| bid_of(c).is_some())) {
        Kind::Container
    } else if present().any(|n| !children_of(n).is_empty()) {
        Kind::Text
    } else {
        Kind::Atom
    }
}

/// 코드 블록의 글 (text 노드를 이어 붙인다)
fn text_of(n: &Value) -> String {
    children_of(n)
        .iter()
        .filter_map(|c| c.get("text").and_then(Value::as_str))
        .collect()
}

/// 글 블록의 인라인 자식 (인라인 노드 종류)
fn inline_of(n: Option<&Value>) -> Vec<Value> {
    n.map_or_else(Vec::new, |n| {
        children_of(n)
            .iter()
            .filter(|c| c.get("type").and_then(Value::as_str).is_some_and(is_inline))
            .cloned()
            .collect()
    })
}

fn set_content(m: &mut Map<String, Value>, ch: Vec<Value>) {
    if ch.is_empty() {
        m.remove("content");
    } else {
        m.insert("content".to_owned(), Value::Array(ch));
    }
}

/// 세 버전 모두 행마다 칸 수가 같았고(같은 수), 결과 행의 칸 수가 다르면 실패
fn table_broken(nodes: [Option<&Value>; 3], rows: &[Value]) -> bool {
    match nodes.map(|n| n.and_then(uniform_cols)) {
        [Some(a), Some(b), Some(c)] if a == b && b == c => {
            rows.iter().any(|r| children_of(r).len() != a)
        }
        _ => false,
    }
}

fn uniform_cols(table: &Value) -> Option<usize> {
    let mut counts = children_of(table).iter().map(|r| children_of(r).len());
    let first = counts.next()?;
    counts.all(|c| c == first).then_some(first)
}

/// 목록 순서 병합 (§7.2 목록 순서 규칙). members는 결과 집합이고 lists는 base·ours·theirs의 자식 순서다.
/// 공통 항목은 한쪽만 순서를 바꿨으면 그쪽, 둘 다 바꿨으면 deviceId가 작은 쪽 순서를 따른다.
/// 새 항목은 그 쪽 목록에서 바로 앞의 결과 항목 뒤에 넣고, 같은 자리는 deviceId가 작은 쪽 묶음이 먼저다.
pub(in crate::sync) fn merge_order(
    members: &BTreeSet<String>,
    lists: [&[String]; 3],
    ours_first: bool,
) -> Vec<String> {
    let [bl, ol, tl] = lists.map(|l| {
        l.iter()
            .filter(|k| members.contains(*k))
            .cloned()
            .collect::<Vec<String>>()
    });
    let common: BTreeSet<String> = bl
        .iter()
        .filter(|k| ol.contains(*k) && tl.contains(*k))
        .cloned()
        .collect();
    let restrict = |l: &[String]| -> Vec<String> {
        l.iter().filter(|k| common.contains(*k)).cloned().collect()
    };
    let (bc, oc, tc) = (restrict(&bl), restrict(&ol), restrict(&tl));
    let common_order = if oc != bc && tc != bc {
        if ours_first { oc } else { tc }
    } else if oc != bc {
        oc
    } else if tc != bc {
        tc
    } else {
        bc
    };

    let mut placed: BTreeSet<String> = common.clone();
    let mut anchored: BTreeMap<Option<String>, Vec<String>> = BTreeMap::new();
    let sides = if ours_first { [&ol, &tl] } else { [&tl, &ol] };
    for list in sides {
        let mut prev: Option<String> = None;
        for k in list {
            if placed.insert(k.clone()) {
                anchored.entry(prev.clone()).or_default().push(k.clone());
            }
            prev = Some(k.clone());
        }
    }

    let mut out = Vec::new();
    emit(&anchored, None, &mut out);
    for c in common_order {
        out.push(c.clone());
        emit(&anchored, Some(c), &mut out);
    }
    // 어느 쪽 목록에도 없는 결과 항목 (부모 사슬을 올라간 삭제-수정 블록)은 뒤에 붙인다
    out.extend(members.iter().filter(|k| !placed.contains(*k)).cloned());
    out
}

fn emit(
    anchored: &BTreeMap<Option<String>, Vec<String>>,
    anchor: Option<String>,
    out: &mut Vec<String>,
) {
    let Some(list) = anchored.get(&anchor) else {
        return;
    };
    for k in list {
        out.push(k.clone());
        emit(anchored, Some(k.clone()), out);
    }
}
