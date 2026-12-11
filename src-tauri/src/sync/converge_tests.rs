//! 수렴 속성 테스트 (SYNC-06, docs/product/sync.md §15 「수렴(무작위)」).
//! 기기 3대 흉내(임시 폴더 셋 + 원격 하나)에서 무작위 편집과 동기화 순서를 섞은 뒤,
//! 동기화를 반복해 조용해지면 모든 기기의 페이지 집합·내용·기준 rev가 같아야 한다.
//! 난수는 xorshift64*로 만들어 시드만 같으면 같은 순서로 다시 돈다.

use super::convert;
use super::crypt;
use super::cycle::{self, CycleResult};
use super::first;
use super::pages::{LocalPages, content_hash};
use super::remote;
use super::state;
use super::{encryption_enable_root, unlock_root};
use crate::storage::{PAGES_DIR, Workspace};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const SUFFIX: &str = " (충돌 사본 · {device})";
/// 기본 16시드 (디버그 빌드에서 30초 안쪽). `CONVERGE_SEEDS=40`처럼 늘려 길게 돌릴 수 있다
const SEEDS: u64 = 16;
const STEPS: usize = 30;
/// 암호화 변형은 시간을 아끼려고 시드·단계를 적게 돈다 (`CONVERGE_SEEDS`로 시드 수를 바꿀 수 있다)
const ENC_SEEDS: u64 = 6;
const ENC_STEPS: usize = 20;
const PASS: &str = "correct horse battery";
const MAX_ROUNDS: usize = 6;

/// 시험 모드. 암호화는 이 프로세스의 키 등록부(워크스페이스 폴더 단위)를 공유하므로,
/// 「키 없는 기기」는 등록과 키체인을 지운 상태(`locked`)로 흉내 낸다
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Plain,
    /// 세 기기 모두 처음부터 암호화해서 연결한다
    Encrypted,
    /// 평문으로 시작해 무작위 단계에서 한 기기가 암호화를 켜고, 나머지는 다음 사이클 전에 암호로 푼다
    Midway,
}

/// xorshift64* 난수. 외부 크레이트 없이 시드로 결정적인 순서를 만든다
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        // 0 상태를 피한다 (0이면 영원히 0)
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn chance(&mut self, pct: u64) -> bool {
        self.next() % 100 < pct
    }
}

fn seed_id(n: u32) -> String {
    format!("01JF{n:022}")
}

fn fresh_id(rng: &mut Rng) -> String {
    format!("01JG{:022}", (rng.next() as u128) % 10u128.pow(22))
}

fn stamp(n: u64) -> String {
    format!(
        "2027-03-{:02}T{:02}:{:02}:{:02}Z",
        1 + (n / 86_400) % 28,
        (n / 3600) % 24,
        (n / 60) % 60,
        n % 60
    )
}

fn para(bid: &str, text: &str) -> Value {
    json!({"type": "paragraph", "attrs": {"bid": bid}, "content": [{"type": "text", "text": text}]})
}

fn list_item(bid: &str, content: Vec<Value>) -> Value {
    json!({"type": "listItem", "attrs": {"bid": bid}, "content": content})
}

/// 문단 · 글머리 목록 · 코드 블록이 있는 시드 페이지. bid는 페이지 안에서 유일하다
fn seed_page(id: &str, k: u32) -> Value {
    json!({
        "id": id,
        "kind": "page",
        "parentId": null,
        "title": format!("시드 {k}"),
        "icon": null,
        "createdAt": "2026-12-01T00:00:00Z",
        "updatedAt": "2026-12-01T00:00:00Z",
        "trashedAt": null,
        "template": null,
        "schemaVersion": 11,
        "content": {"type": "doc", "content": [
            para(&format!("p{k:08}"), "첫 문단"),
            {"type": "bulletList", "attrs": {"bid": format!("l{k:08}")}, "content": [
                list_item(&format!("i{k:08}a"), vec![para(&format!("q{k:08}a"), "항목 하나")]),
                list_item(&format!("i{k:08}b"), vec![para(&format!("q{k:08}b"), "항목 둘")]),
            ]},
            {"type": "codeBlock", "attrs": {"bid": format!("c{k:08}"), "language": null},
             "content": [{"type": "text", "text": "let x = 1;\nlet y = 2;"}]},
        ]},
    })
}

fn new_page(id: &str, title: &str, bid: &str) -> Value {
    json!({
        "id": id,
        "kind": "page",
        "parentId": null,
        "title": title,
        "icon": null,
        "createdAt": "2027-01-01T00:00:00Z",
        "updatedAt": "2027-01-01T00:00:00Z",
        "trashedAt": null,
        "template": null,
        "schemaVersion": 11,
        "content": {"type": "doc", "content": [para(bid, "새 페이지")]},
    })
}

/// 문서 안의 모든 노드 경로(`content` 인덱스 열)와 종류
fn node_paths(node: &Value, prefix: &mut Vec<usize>, out: &mut Vec<(Vec<usize>, String)>) {
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for (i, ch) in children.iter().enumerate() {
            prefix.push(i);
            out.push((prefix.clone(), ch["type"].as_str().unwrap_or("").to_owned()));
            node_paths(ch, prefix, out);
            prefix.pop();
        }
    }
}

fn node_mut<'a>(mut cur: &'a mut Value, path: &[usize]) -> &'a mut Value {
    for &i in path {
        cur = &mut cur["content"][i];
    }
    cur
}

/// 모든 블록 노드(attrs.bid 있음)의 bid가 한 번씩만 나오는지
fn bids_unique(doc: &Value) -> Result<(), String> {
    fn walk(node: &Value, seen: &mut BTreeSet<String>) -> Result<(), String> {
        if let Some(bid) = node
            .get("attrs")
            .and_then(|a| a.get("bid"))
            .and_then(Value::as_str)
            && !seen.insert(bid.to_owned())
        {
            return Err(format!("bid 중복: {bid}"));
        }
        for ch in node
            .get("content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            walk(ch, seen)?;
        }
        Ok(())
    }
    walk(doc, &mut BTreeSet::new())
}

/// 한 시뮬레이션의 상태: 난수, 살아 있는 페이지 id, 편집 시각, 실패 때 보여 줄 기록
struct Sim {
    rng: Rng,
    ids: Vec<String>,
    clock: u64,
    log: Vec<String>,
}

impl Sim {
    fn new(seed: u64, ids: Vec<String>) -> Self {
        Sim {
            rng: Rng::new(seed),
            ids,
            clock: 0,
            log: Vec::new(),
        }
    }

    /// 실패 메시지에 시드별 편집·동기화 기록을 붙인다 (재현용)
    fn fail(&self, msg: String) -> String {
        format!("{msg}\n--- 단계 기록 ---\n{}", self.log.join("\n"))
    }

    fn lift<T>(&self, r: Result<T, String>) -> Result<T, String> {
        r.map_err(|e| self.fail(e))
    }

    fn word(&mut self) -> String {
        const CHARS: &[&str] = &["가", "나", "다", "a", "b", "x", " ", "1"];
        let n = 1 + self.rng.below(2);
        (0..n).map(|_| CHARS[self.rng.below(CHARS.len())]).collect()
    }

    /// 편집 한 번. 적용할 곳이 없으면 제목 편집으로 바꾼다
    fn edit(&mut self, ws: &Workspace, dev: usize) -> Result<(), String> {
        if self.ids.is_empty() {
            return Ok(());
        }
        let id = self.ids[self.rng.below(self.ids.len())].clone();
        let Some(mut p) = ws.read_page(&id).map_err(|e| format!("{e:?}"))? else {
            self.log.push(format!("dev {dev}: {id} 없음, 건너뜀"));
            return Ok(());
        };
        self.clock += 1 + self.rng.below(5) as u64;
        let n = self.clock;
        let mut kind = self.rng.below(11);
        let mut desc = format!("kind {kind}");
        match kind {
            0 => {
                p["title"] = json!(format!("제목 {n}"));
            }
            1 => {
                if !p["props"].is_object() {
                    p["props"] = json!({});
                }
                match self.rng.below(3) {
                    0 => {
                        const STATUS: &[&str] = &["todo", "doing", "done"];
                        let s = STATUS[self.rng.below(3)];
                        p["props"]["status"] = json!(s);
                        desc = format!("status={s}");
                    }
                    1 => {
                        const TAGS: &[&str] = &["a", "b", "c"];
                        let tag = TAGS[self.rng.below(3)];
                        let mut tags: Vec<String> = p["props"]["tags"]
                            .as_array()
                            .map(|a| {
                                a.iter()
                                    .filter_map(|v| v.as_str().map(String::from))
                                    .collect()
                            })
                            .unwrap_or_default();
                        match tags.iter().position(|t| t == tag) {
                            Some(i) => {
                                tags.remove(i);
                            }
                            None => tags.push(tag.to_owned()),
                        }
                        desc = format!("tags {tags:?}");
                        p["props"]["tags"] = json!(tags);
                    }
                    _ => {
                        if !p["props"]["values"].is_object() {
                            p["props"]["values"] = json!({});
                        }
                        if self.rng.chance(30) {
                            p["props"]["values"].as_object_mut().unwrap().remove("f1");
                            desc = "values.f1 지움".into();
                        } else {
                            p["props"]["values"]["f1"] = json!(n);
                            desc = format!("values.f1={n}");
                        }
                    }
                }
            }
            2 => {
                let bid = format!("n{:015x}", self.rng.next() >> 4);
                let text = self.word();
                let at = self
                    .rng
                    .below(p["content"]["content"].as_array().unwrap().len() + 1);
                p["content"]["content"]
                    .as_array_mut()
                    .unwrap()
                    .insert(at, para(&bid, &text));
                desc = format!("문단 삽입 @{at}");
            }
            3 => {
                let mut paths = Vec::new();
                node_paths(&p["content"], &mut Vec::new(), &mut paths);
                let paras: Vec<_> = paths
                    .into_iter()
                    .filter(|(_, t)| t == "paragraph")
                    .collect();
                if paras.is_empty() {
                    kind = 0;
                } else {
                    let (path, _) = paras[self.rng.below(paras.len())].clone();
                    let node = node_mut(&mut p["content"], &path);
                    if !node["content"].is_array() {
                        node["content"] = json!([]);
                    }
                    let inl = node["content"].as_array_mut().unwrap();
                    let s = self.word();
                    let op = self.rng.below(100);
                    if op < 60 {
                        let plain: Vec<usize> = (0..inl.len())
                            .filter(|&i| inl[i]["type"] == "text" && inl[i].get("marks").is_none())
                            .collect();
                        match plain.first() {
                            Some(&i) => {
                                let mut chars: Vec<char> =
                                    inl[i]["text"].as_str().unwrap().chars().collect();
                                let off = self.rng.below(chars.len() + 1);
                                chars.splice(off..off, s.chars());
                                inl[i]["text"] = json!(chars.into_iter().collect::<String>());
                                desc = format!("글자 삽입 {s:?}@{off}");
                            }
                            None => {
                                inl.push(json!({"type": "text", "text": s}));
                                desc = format!("글자 삽입(새 줄 조각) {s:?}");
                            }
                        }
                    } else if op < 85 {
                        let texts: Vec<usize> = (0..inl.len())
                            .filter(|&i| inl[i]["type"] == "text")
                            .collect();
                        if texts.is_empty() {
                            desc = "지울 글자 없음".into();
                        } else {
                            let i = texts[self.rng.below(texts.len())];
                            let mut chars: Vec<char> =
                                inl[i]["text"].as_str().unwrap().chars().collect();
                            if chars.is_empty() {
                                inl.remove(i);
                            } else {
                                let off = self.rng.below(chars.len());
                                chars.remove(off);
                                if chars.is_empty() {
                                    inl.remove(i);
                                } else {
                                    inl[i]["text"] = json!(chars.into_iter().collect::<String>());
                                }
                            }
                            desc = format!("글자 지움 @{i}");
                        }
                    } else {
                        let at = self.rng.below(inl.len() + 1);
                        inl.insert(
                            at,
                            json!({"type": "text", "text": s, "marks": [{"type": "bold"}]}),
                        );
                        desc = format!("굵은 글자 삽입 @{at}");
                    }
                }
            }
            4 => {
                let top = p["content"]["content"].as_array_mut().unwrap();
                if top.is_empty() {
                    kind = 0;
                } else {
                    let i = self.rng.below(top.len());
                    top.remove(i);
                    desc = format!("블록 지움 @{i}");
                }
            }
            5 => {
                let top = p["content"]["content"].as_array_mut().unwrap();
                if top.len() < 2 {
                    kind = 0;
                } else {
                    let from = self.rng.below(top.len());
                    let blk = top.remove(from);
                    let to = self.rng.below(top.len() + 1);
                    top.insert(to, blk);
                    desc = format!("블록 이동 {from}->{to}");
                }
            }
            6 => {
                // 글머리 목록의 두 번째 이후 항목을 바로 앞 항목 아래로 들여쓴다
                let top = p["content"]["content"].as_array_mut().unwrap();
                let cands: Vec<(usize, usize)> = top
                    .iter()
                    .enumerate()
                    .filter(|(_, b)| b["type"] == "bulletList")
                    .flat_map(|(li, b)| {
                        let n = b["content"].as_array().map_or(0, Vec::len);
                        (1..n).map(move |k| (li, k))
                    })
                    .collect();
                if cands.is_empty() {
                    kind = 0;
                } else {
                    let (li, k) = cands[self.rng.below(cands.len())];
                    let bid = format!("n{:015x}", self.rng.next() >> 4);
                    let list = &mut top[li];
                    let item = list["content"].as_array_mut().unwrap().remove(k);
                    list["content"][k - 1]["content"]
                        .as_array_mut()
                        .unwrap()
                        .push(
                            json!({"type": "bulletList", "attrs": {"bid": bid}, "content": [item]}),
                        );
                    desc = format!("들여쓰기 목록{li} 항목{k}");
                }
            }
            7 => {
                let mut paths = Vec::new();
                node_paths(&p["content"], &mut Vec::new(), &mut paths);
                let codes: Vec<_> = paths
                    .into_iter()
                    .filter(|(_, t)| t == "codeBlock")
                    .collect();
                if codes.is_empty() {
                    kind = 0;
                } else {
                    let (path, _) = codes[self.rng.below(codes.len())].clone();
                    let node = node_mut(&mut p["content"], &path);
                    let text = node["content"][0]["text"].as_str().unwrap_or("").to_owned();
                    let mut lines: Vec<String> = text.split('\n').map(String::from).collect();
                    let i = self.rng.below(lines.len());
                    match self.rng.below(3) {
                        0 => {
                            lines.insert(i, format!("let v{n} = {n};"));
                            desc = format!("코드 줄 삽입 @{i}");
                        }
                        1 if lines.len() > 1 => {
                            lines.remove(i);
                            desc = format!("코드 줄 지움 @{i}");
                        }
                        _ => {
                            lines[i].push_str(" // 메모");
                            desc = format!("코드 줄 고침 @{i}");
                        }
                    }
                    node["content"] = json!([{"type": "text", "text": lines.join("\n")}]);
                }
            }
            8 => {
                let trashed = p["trashedAt"].is_null();
                p["trashedAt"] = if trashed {
                    json!(stamp(n))
                } else {
                    json!(null)
                };
                desc = if trashed {
                    "휴지통".into()
                } else {
                    "되살림".into()
                };
            }
            9 => {
                let nid = fresh_id(&mut self.rng);
                let bid = format!("n{:015x}", self.rng.next() >> 4);
                let np = new_page(&nid, &format!("새 {n}"), &bid);
                ws.write_page(&np).map_err(|e| format!("{e:?}"))?;
                self.ids.push(nid.clone());
                self.log.push(format!("dev {dev}: 새 페이지 {nid}"));
                return Ok(());
            }
            _ => {
                // 영구 삭제: 휴지통에 있을 때만 지운다. 아니면 먼저 휴지통에 넣는다
                if p["trashedAt"].is_null() {
                    p["trashedAt"] = json!(stamp(n));
                    desc = "영구 삭제 전 휴지통".into();
                } else {
                    ws.purge_page(&id).map_err(|e| format!("{e:?}"))?;
                    self.ids.retain(|x| x != &id);
                    self.log.push(format!("dev {dev}: {id} 영구 삭제"));
                    return Ok(());
                }
            }
        }
        if kind == 0 {
            desc = format!("제목 {n}");
            p["title"] = json!(format!("제목 {n}"));
        }
        p["updatedAt"] = json!(stamp(n));
        bids_unique(&p["content"]).map_err(|e| format!("{id} {desc}: {e}"))?;
        ws.write_page(&p).map_err(|e| format!("{e:?}"))?;
        self.log.push(format!("dev {dev}: 편집 {id} {desc}"));
        Ok(())
    }
}

/// 같은 원격에 붙은 기기 3대(A·B·C). A가 `pages`를 올리고 세 기기가 처음 맞춘다
fn fleet(root: &Path, pages: &[Value], pass: Option<&str>) -> Result<[Workspace; 3], String> {
    let e = |e: crate::storage::StorageError| format!("{e:?}");
    let remote = root.join("remote");
    fs::create_dir_all(&remote).map_err(|e| e.to_string())?;
    let dirs = [root.join("a"), root.join("b"), root.join("c")];
    let ws = [
        Workspace::open(dirs[0].clone()).map_err(e)?,
        Workspace::open(dirs[1].clone()).map_err(e)?,
        Workspace::open(dirs[2].clone()).map_err(e)?,
    ];
    let st = crate::sync::connect_with_key(&dirs[0], &remote, "A", None, pass).map_err(e)?;
    let wsid = st.workspace_id.as_deref();
    crate::sync::connect_with_key(&dirs[1], &remote, "B", wsid, pass).map_err(e)?;
    crate::sync::connect_with_key(&dirs[2], &remote, "C", wsid, pass).map_err(e)?;
    for p in pages {
        ws[0].write_page(p).map_err(e)?;
    }
    for w in &ws {
        first::run(w, 11, SUFFIX).map_err(e)?;
    }
    Ok(ws)
}

fn page_ids(root: &Path) -> Result<BTreeSet<String>, String> {
    let mut out = BTreeSet::new();
    for ent in fs::read_dir(root.join(PAGES_DIR))
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let name = ent.file_name().to_string_lossy().into_owned();
        if let Some(id) = name.strip_suffix(".json") {
            out.insert(id.to_owned());
        }
    }
    Ok(out)
}

/// 세 기기의 페이지 id 집합, 내용 해시, 기준 rev가 모두 같은지
fn assert_converged(ws: &[Workspace; 3]) -> Result<BTreeMap<String, String>, String> {
    let ids0 = page_ids(&ws[0].root)?;
    for w in &ws[1..] {
        let ids = page_ids(&w.root)?;
        if ids != ids0 {
            return Err(format!("페이지 집합이 다름: {ids0:?} / {ids:?}"));
        }
    }
    let mut hashes = BTreeMap::new();
    for id in &ids0 {
        // 충돌이 남은 페이지는 사용자가 해결할 때까지 받기·올리기를 건너뛴다 (SYNC-07): 기준·내용을 맞추지 않는다
        if ws.iter().any(|w| {
            LocalPages::load(&w.root)
                .ok()
                .and_then(|p| p.get(id).map(|e| !e.conflicts.is_empty()))
                .unwrap_or(false)
        }) {
            let first = ws[0].read_page(id).map_err(|e| format!("{e:?}"))?;
            hashes.insert(
                id.clone(),
                first.map(|p| content_hash(&p)).unwrap_or_default(),
            );
            continue;
        }
        let mut seen: Option<String> = None;
        let mut bases: Vec<Option<String>> = Vec::new();
        for w in ws {
            let page = w
                .read_page(id)
                .map_err(|e| format!("{e:?}"))?
                .ok_or_else(|| format!("{id} 없음"))?;
            let h = content_hash(&page);
            match &seen {
                None => seen = Some(h),
                Some(s) if *s != h => return Err(format!("{id} 내용이 다름")),
                _ => {}
            }
            bases.push(
                LocalPages::load(&w.root)
                    .map_err(|e| format!("{e:?}"))?
                    .get(id)
                    .and_then(|p| p.base_rev.clone()),
            );
        }
        if bases.iter().any(|b| b != &bases[0]) {
            return Err(format!("{id} 기준 rev가 다름: {bases:?}"));
        }
        hashes.insert(id.clone(), seen.unwrap_or_default());
    }
    Ok(hashes)
}

/// 동기화를 라운드 단위로 돌려 한 라운드가 전부 빈 결과면 조용해진 것으로 본다
fn quiesce(ws: &[Workspace; 3], order: &[usize], sim: &mut Sim) -> Result<(), String> {
    for round in 0..MAX_ROUNDS {
        let mut idle = true;
        for &d in order {
            let r = cycle::run(&ws[d], 11, SUFFIX).map_err(|e| format!("{e:?}"));
            let r = sim.lift(r)?;
            if (CycleResult {
                gc: None,
                ..r.clone()
            }) != CycleResult::default()
            {
                idle = false;
            }
            sim.log.push(format!("라운드 {round} 기기 {d}: {r:?}"));
        }
        if idle {
            return Ok(());
        }
    }
    Err(sim.fail(format!("{MAX_ROUNDS}라운드 안에 조용해지지 않음")))
}

/// 원격 워크스페이스 폴더와 그 id (기기 한 대의 상태에서)
fn remote_of(ws: &Workspace) -> Result<(PathBuf, String), String> {
    let st = state::read(&ws.root)
        .map_err(|e| format!("{e:?}"))?
        .ok_or("연결 상태가 없어요")?;
    let dir = remote::workspace_dir(Path::new(&st.remote_path), &st.workspace_id);
    Ok((dir, st.workspace_id))
}

/// 원격 폴더의 모든 파일 (상대 경로 → 바이트)
fn remote_files(dir: &Path) -> Result<BTreeMap<String, Vec<u8>>, String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), String> {
        for ent in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
            let p = ent.path();
            if p.is_dir() {
                walk(base, &p, out)?;
            } else {
                let rel = p
                    .strip_prefix(base)
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .into_owned();
                out.insert(rel, fs::read(&p).map_err(|e| e.to_string())?);
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out)?;
    Ok(out)
}

/// 키 없는 기기 흉내: 이 워크스페이스의 등록과 키체인 항목을 지운다
fn lock_fleet(ws: &Workspace) -> Result<(), String> {
    let (dir, id) = remote_of(ws)?;
    crypt::clear(&dir);
    crypt::test_keychain::forget(&id);
    Ok(())
}

fn run_mode(seed: u64, mode: Mode, steps: usize) -> Result<(), String> {
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let seeds: Vec<Value> = (1..=3).map(|k| seed_page(&seed_id(k), k)).collect();
    let pass = (mode == Mode::Encrypted).then_some(PASS);
    let ws = fleet(tmp.path(), &seeds, pass)?;
    let mut sim = Sim::new(seed, (1..=3).map(seed_id).collect());
    // 중간 전환: 켜는 단계·기기를 무작위로 고르고, 그 뒤 한 번 잠근다
    let enable_at = (mode == Mode::Midway).then(|| sim.rng.below(steps));
    let enabler = sim.rng.below(3);
    let mut locked = false;
    for step in 0..steps {
        if enable_at == Some(step) {
            sim.log
                .push(format!("단계 {step}: 기기 {enabler} 암호화 켜기"));
            let r = encryption_enable_root(&ws[enabler].root, PASS).map(|_| ());
            sim.lift(r.map_err(|e| format!("{e:?}")))?;
            lock_fleet(&ws[enabler]).map_err(|e| sim.fail(e))?;
            locked = true;
        }
        let d = sim.rng.below(3);
        if sim.rng.chance(35) {
            if locked {
                // 키 없이는 아무것도 쓰지 않고 멈춘다 (sync_key_required), 그다음 암호로 푼다
                let (dir, _) = remote_of(&ws[d]).map_err(|e| sim.fail(e))?;
                let before = remote_files(&dir).map_err(|e| sim.fail(e))?;
                sim.log.push(format!("기기 {d}: 잠긴 상태에서 동기화"));
                let r = cycle::run(&ws[d], 11, SUFFIX);
                match r {
                    Err(e) if e.code == "sync_key_required" => {}
                    other => {
                        return Err(sim.fail(format!("잠긴 기기가 멈추지 않음: {other:?}")));
                    }
                }
                let after = remote_files(&dir).map_err(|e| sim.fail(e))?;
                if before != after {
                    return Err(sim.fail("키 없는 기기가 원격에 썼어요".into()));
                }
                sim.lift(
                    unlock_root(&ws[d].root, PASS)
                        .map(|_| ())
                        .map_err(|e| format!("{e:?}")),
                )?;
                locked = false;
                sim.log.push(format!("기기 {d}: 암호로 풀었어요"));
            }
            sim.log.push(format!("기기 {d}: 동기화"));
            let r = cycle::run(&ws[d], 11, SUFFIX).map_err(|e| format!("{e:?}"));
            let r = sim.lift(r)?;
            sim.log.push(format!("  -> {r:?}"));
        } else {
            let r = sim.edit(&ws[d], d);
            sim.lift(r)?;
        }
    }
    if locked {
        // 잠긴 채 끝났으면 수렴 전에 한 기기가 푼다 (나머지는 다음 사이클에서 같은 키를 쓴다)
        sim.lift(
            unlock_root(&ws[0].root, PASS)
                .map(|_| ())
                .map_err(|e| format!("{e:?}")),
        )?;
    }
    quiesce(&ws, &[0, 1, 2], &mut sim)?;
    let hashes = assert_converged(&ws);
    sim.lift(hashes)?;
    if mode != Mode::Plain {
        // 변환이 끝났다: 남은 수는 0이고, sync.json을 뺀 모든 원격 파일이 암호문이다
        let (dir, _) = remote_of(&ws[0]).map_err(|e| sim.fail(e))?;
        let (_, left) = convert::status_of(&dir)
            .map_err(|e| sim.fail(format!("{e:?}")))?
            .ok_or_else(|| sim.fail("암호화 표시가 없어요".into()))?;
        if left != 0 {
            return Err(sim.fail(format!("변환이 남았어요: {left}")));
        }
        for (rel, bytes) in remote_files(&dir).map_err(|e| sim.fail(e))? {
            if rel != "sync.json" && !crypt::is_encrypted(&bytes) {
                return Err(sim.fail(format!("평문이 남았어요: {rel}")));
            }
        }
    }
    Ok(())
}

/// 시드 여럿을 스레드로 나눠 돈다. `CONVERGE_SEEDS`가 있으면 그 수만큼
fn run_many(mode: Mode, default_seeds: u64, steps: usize) {
    // 시드마다 임시 폴더가 따로라 스레드로 나눠 돌린다 (디버그 빌드 시간 절약)
    let threads = std::thread::available_parallelism()
        .map_or(4, usize::from)
        .clamp(1, 8);
    let n = std::env::var("CONVERGE_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default_seeds);
    let seeds: Vec<u64> = (1..=n).collect();
    let failures: Vec<(u64, String)> = std::thread::scope(|sc| {
        let hs: Vec<_> = seeds
            .chunks(seeds.len().div_ceil(threads))
            .map(|chunk| {
                sc.spawn(move || {
                    chunk
                        .iter()
                        .filter_map(|&seed| run_mode(seed, mode, steps).err().map(|m| (seed, m)))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    if let Some((seed, msg)) = failures.iter().min_by_key(|(s, _)| *s) {
        panic!(
            "수렴 실패 ({mode:?}, seed {seed}, steps {steps}, 실패 {}개):\n{msg}",
            failures.len()
        );
    }
}

#[test]
fn random_edits_and_syncs_converge() {
    run_many(Mode::Plain, SEEDS, STEPS);
}

#[test]
fn random_edits_and_syncs_converge_when_encrypted() {
    run_many(Mode::Encrypted, ENC_SEEDS, ENC_STEPS);
}

#[test]
fn random_edits_and_syncs_converge_when_encryption_enabled_midway() {
    run_many(Mode::Midway, ENC_SEEDS, ENC_STEPS);
}

/// 같은 편집을 기기 접는 순서만 바꿔 접는다. 충돌 사본의 id는 무작위라서
/// 원래 페이지는 id별로, 사본은 내용 해시 목록으로 비교한다
fn fold_with_order(order: &[usize], seed: u64) -> Result<BTreeMap<String, String>, String> {
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let seeds: Vec<Value> = (1..=3).map(|k| seed_page(&seed_id(k), k)).collect();
    let ws = fleet(tmp.path(), &seeds, None)?;
    let ids: Vec<String> = (1..=3).map(seed_id).collect();
    let mut sim = Sim::new(0, ids.clone());
    // 세 기기가 같은 기준에서 따로 고친다 (기기마다 고정 시드)
    for (d, w) in ws.iter().enumerate() {
        let mut dev = Sim::new(seed * 10 + d as u64, ids.clone());
        for _ in 0..6 {
            let r = dev.edit(w, d);
            dev.lift(r)?;
        }
        sim.log.extend(dev.log);
    }
    quiesce(&ws, order, &mut sim)?;
    let all = assert_converged(&ws).map_err(|e| sim.fail(e))?;
    // 충돌 사본의 id는 실행마다 무작위(rev 이름이 ULID)라 원래 페이지만 비교한다
    Ok(all.into_iter().filter(|(id, _)| ids.contains(id)).collect())
}

#[test]
fn same_diverged_pages_fold_to_same_content_in_any_device_order() {
    for seed in 1..=2 {
        let a_first =
            fold_with_order(&[0, 1, 2], seed).unwrap_or_else(|e| panic!("seed {seed} A 먼저: {e}"));
        let b_first =
            fold_with_order(&[1, 2, 0], seed).unwrap_or_else(|e| panic!("seed {seed} B 먼저: {e}"));
        assert_eq!(
            a_first, b_first,
            "seed {seed}: A가 먼저 접을 때와 B가 먼저 접을 때 내용이 달라요"
        );
    }
}

#[test]
fn rng_is_deterministic_and_nonzero() {
    let (mut a, mut b) = (Rng::new(7), Rng::new(7));
    let xs: Vec<u64> = (0..8).map(|_| a.next()).collect();
    assert!(xs.iter().all(|&x| x != 0));
    assert_eq!(xs, (0..8).map(|_| b.next()).collect::<Vec<_>>());
    assert_ne!(Rng::new(0).next(), 0);
}
