//! 3-way 병합의 열 단위 계산 (SYNC-06, §7.2): LCS 기반 diff3와 글 단위 변환.

use serde_json::{Value, json};

/// 남은 구간의 LCS 셀 수 상한 (n×m). 넘으면 호출자가 그 블록을 충돌(ours)로 둔다.
const MAX_CELLS: usize = 4_000_000;

/// 글 블록의 한 단위: 글자(정렬한 서식 포함) 또는 글자가 아닌 인라인 노드 하나(노드 JSON 통째로)
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Unit {
    Ch(char, Vec<Value>),
    Obj(Value),
}

/// a와 b의 일치 쌍 (a 인덱스, b 인덱스). 앞뒤 공통 부분을 먼저 잘라 낸 뒤 LCS DP를 돈다.
fn matches<T: Eq>(a: &[T], b: &[T]) -> Option<Vec<(usize, usize)>> {
    let pre = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (ar, br) = (&a[pre..], &b[pre..]);
    let suf = ar
        .iter()
        .rev()
        .zip(br.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (am, bm) = (&ar[..ar.len() - suf], &br[..br.len() - suf]);
    let (n, m) = (am.len(), bm.len());
    if n.checked_mul(m)? > MAX_CELLS {
        return None;
    }
    // dp[i*w + j] = am[i..]와 bm[j..]의 LCS 길이
    let w = m + 1;
    let mut dp = vec![0u32; (n + 1) * w];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i * w + j] = if am[i] == bm[j] {
                dp[(i + 1) * w + j + 1] + 1
            } else {
                dp[(i + 1) * w + j].max(dp[i * w + j + 1])
            };
        }
    }
    let mut out: Vec<(usize, usize)> = (0..pre).map(|i| (i, i)).collect();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if am[i] == bm[j] {
            out.push((pre + i, pre + j));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * w + j] >= dp[i * w + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    out.extend((0..suf).map(|k| (a.len() - suf + k, b.len() - suf + k)));
    Some(out)
}

/// 3-way 병합 (diff3). 충돌 구간 수를 함께 돌려준다. LCS 크기 상한을 넘으면 None.
/// 안정 지점(세 쪽이 모두 맞물린 base 위치) 사이의 구간: ours==base→theirs, theirs==base→ours,
/// ours==theirs→그 값, 그 밖은 충돌(ours 구간).
pub(super) fn diff3<T: Eq + Clone>(
    base: &[T],
    ours: &[T],
    theirs: &[T],
) -> Option<(Vec<T>, usize)> {
    let mo = matches(base, ours)?;
    let mt = matches(base, theirs)?;
    let mut o_of = vec![None::<usize>; base.len()];
    for (bi, oi) in mo {
        o_of[bi] = Some(oi);
    }
    let mut t_of = vec![None::<usize>; base.len()];
    for (bi, ti) in mt {
        t_of[bi] = Some(ti);
    }
    let stable = (0..base.len()).filter_map(|bi| Some((bi, o_of[bi]?, t_of[bi]?)));
    let end = (base.len(), ours.len(), theirs.len());
    let (mut out, mut conflicts) = (Vec::new(), 0);
    let (mut bs, mut os, mut ts) = (0, 0, 0);
    for (bi, oi, ti) in stable.chain(std::iter::once(end)) {
        let (bc, oc, tc) = (&base[bs..bi], &ours[os..oi], &theirs[ts..ti]);
        if oc == bc {
            out.extend_from_slice(tc);
        } else if tc == bc || oc == tc {
            out.extend_from_slice(oc);
        } else {
            conflicts += 1;
            out.extend_from_slice(oc);
        }
        if bi < base.len() {
            out.push(base[bi].clone());
        }
        (bs, os, ts) = (bi + 1, oi + 1, ti + 1);
    }
    Some((out, conflicts))
}

/// 인라인 노드 열 → 단위 열. text 노드는 글자마다 단위, 그 밖의 노드는 통째로 한 단위.
pub(super) fn to_units(inline: &[Value]) -> Vec<Unit> {
    let mut out = Vec::new();
    for n in inline {
        match (
            n.get("type").and_then(Value::as_str),
            n.get("text").and_then(Value::as_str),
        ) {
            (Some("text"), Some(s)) => {
                let mut marks: Vec<Value> = n
                    .get("marks")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                marks.sort_by_key(Value::to_string);
                out.extend(s.chars().map(|c| Unit::Ch(c, marks.clone())));
            }
            _ => out.push(Unit::Obj(n.clone())),
        }
    }
    out
}

/// 단위 열 → 인라인 노드 열. 같은 서식의 글자는 한 text 노드로 묶는다.
pub(super) fn to_nodes(units: &[Unit]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut run: Option<(String, Vec<Value>)> = None;
    for u in units {
        match u {
            Unit::Ch(c, marks) => {
                if let Some((s, _)) = run.as_mut().filter(|r| r.1 == *marks) {
                    s.push(*c);
                    continue;
                }
                if let Some((s, m)) = run.take() {
                    out.push(text_node(s, m));
                }
                run = Some((c.to_string(), marks.clone()));
            }
            Unit::Obj(v) => {
                if let Some((s, m)) = run.take() {
                    out.push(text_node(s, m));
                }
                out.push(v.clone());
            }
        }
    }
    if let Some((s, m)) = run {
        out.push(text_node(s, m));
    }
    out
}

fn text_node(s: String, marks: Vec<Value>) -> Value {
    let mut n = json!({"type": "text", "text": s});
    if !marks.is_empty() {
        n["marks"] = Value::Array(marks);
    }
    n
}
