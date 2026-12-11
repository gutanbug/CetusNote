//! 암호화 켜기·끄기·암호 바꾸기 테스트 (SYNC-09, docs/product/sync.md §18).
//! 기기 두 대는 같은 프로세스에서 흉내 낸다. 등록부(키)는 워크스페이스 폴더 단위라 기기 사이에 공유되므로,
//! 「키가 없는 기기」는 테스트 안에서 `crypt::clear`로 만든다.

use super::convert::{self, STEP_BUDGET};
use super::crypt;
use super::cycle;
use super::first;
use super::remote;
use super::state;
use super::{
    change_passphrase_root, connect_with, connect_with_key, encryption_disable_root,
    encryption_enable_root, gc_now, unlock_root,
};
use crate::storage::{PAGES_DIR, Workspace};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const PASS: &str = "correct horse battery";
const NEW_PASS: &str = "new passphrase value";
const SUFFIX: &str = " (충돌 사본 · {device})";

fn page(n: u32, title: &str) -> Value {
    json!({
        "id": format!("01JF{n:022}"),
        "kind": "page",
        "parentId": null,
        "title": title,
        "icon": null,
        "createdAt": "2026-12-01T00:00:00Z",
        "updatedAt": "2026-12-01T00:00:00Z",
        "trashedAt": null,
        "template": null,
        "schemaVersion": 11,
        "content": {"type": "doc", "content": [
            {"type": "paragraph", "attrs": {"bid": format!("p{n:08}")},
             "content": [{"type": "text", "text": "본문"}]}
        ]},
    })
}

struct Pair {
    a: Workspace,
    b: Workspace,
    ws_dir: PathBuf,
    dev_a: String,
}

/// 기기 A가 만든 평문 원격에 기기 B가 붙고, 페이지 세 개를 양쪽이 받아 둔 상태
fn pair(root: &Path) -> Pair {
    let remote_path = root.join("remote");
    fs::create_dir_all(&remote_path).unwrap();
    let a_dir = root.join("a");
    let b_dir = root.join("b");
    let a = Workspace::open(a_dir.clone()).unwrap();
    let b = Workspace::open(b_dir.clone()).unwrap();
    let st = connect_with(&a_dir, &remote_path, "A", None).unwrap();
    let ws_id = st.workspace_id.unwrap();
    connect_with(&b_dir, &remote_path, "B", Some(&ws_id)).unwrap();
    for n in 1..=3 {
        a.write_page(&page(n, &format!("페이지 {n}"))).unwrap();
    }
    first::run(&a, 11, SUFFIX).unwrap();
    first::run(&b, 11, SUFFIX).unwrap();
    let ws_dir = remote::workspace_dir(&remote_path, &ws_id);
    let dev_a = state::read(&a_dir).unwrap().unwrap().device_id;
    Pair {
        a,
        b,
        ws_dir,
        dev_a,
    }
}

fn code_of<T>(r: crate::storage::Result<T>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.code,
    }
}

/// 원격 폴더 전체 (상대 경로 → 바이트)
fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for ent in fs::read_dir(dir).unwrap().flatten() {
            let p = ent.path();
            if p.is_dir() {
                walk(base, &p, out);
            } else {
                let rel = p.strip_prefix(base).unwrap().to_string_lossy().into_owned();
                out.insert(rel, fs::read(&p).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

/// 공유 파일(revs · log · assets)과 `dev`의 기기 파일이 모두 암호화돼 있는가
fn assert_all_encrypted(ws_dir: &Path, dev: &str) {
    for (rel, bytes) in snapshot(ws_dir) {
        let shared =
            rel.starts_with("revs/") || rel.starts_with("log/") || rel.starts_with("assets/");
        let own_device = rel == format!("devices/{dev}.json");
        if shared || own_device {
            assert!(crypt::is_encrypted(&bytes), "평문이 남았어요: {rel}");
        }
    }
}

fn assert_no_encrypted(ws_dir: &Path) {
    for (rel, bytes) in snapshot(ws_dir) {
        if rel != "sync.json" {
            assert!(!crypt::is_encrypted(&bytes), "암호문이 남았어요: {rel}");
        }
    }
}

/// 변환을 끝까지 돌린다 (사이클 한 번에 STEP_BUDGET개씩). 남은 수를 돌려준다
fn convert_all(ws_dir: &Path, dev: &str) -> u64 {
    let mut left = u64::MAX;
    for _ in 0..100 {
        left = convert::step(ws_dir, dev, STEP_BUDGET).unwrap();
        if left == 0 {
            break;
        }
    }
    left
}

fn page_ids(root: &Path) -> BTreeSet<String> {
    fs::read_dir(root.join(PAGES_DIR))
        .unwrap()
        .flatten()
        .filter_map(|e| {
            e.file_name()
                .to_string_lossy()
                .strip_suffix(".json")
                .map(str::to_owned)
        })
        .collect()
}

#[test]
fn enable_converts_everything_and_keyless_device_writes_nothing() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    assert_eq!(convert_all(&p.ws_dir, &p.dev_a), 0);
    assert_all_encrypted(&p.ws_dir, &p.dev_a);

    let sync = convert::read_sync_json(&p.ws_dir).unwrap();
    assert_eq!(sync["format"], "2.0");
    assert_eq!(sync["encryption"]["state"], "on");
    assert!(
        sync.get("name").is_none(),
        "이름은 암호문 안으로 옮겨야 해요"
    );

    // 켠 뒤의 새 쓰기도 암호화된다
    p.a.write_page(&page(9, "나중 페이지")).unwrap();
    cycle::run(&p.a, 11, SUFFIX).unwrap();
    assert_all_encrypted(&p.ws_dir, &p.dev_a);

    // 키 없는 기기: 사이클이 sync_key_required로 멈추고 원격은 그대로다
    crypt::clear(&p.ws_dir);
    let before = snapshot(&p.ws_dir);
    assert_eq!(code_of(cycle::run(&p.b, 11, SUFFIX)), "sync_key_required");
    assert_eq!(snapshot(&p.ws_dir), before);

    // 암호를 입력하면 모든 페이지를 읽는다
    unlock_root(&p.b.root, PASS).unwrap();
    cycle::run(&p.b, 11, SUFFIX).unwrap();
    assert_eq!(page_ids(&p.a.root), page_ids(&p.b.root));
}

#[test]
fn wrong_passphrase_is_key_wrong_and_writes_nothing() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.dev_a);
    crypt::clear(&p.ws_dir);
    let before = snapshot(&p.ws_dir);
    assert_eq!(
        code_of(unlock_root(&p.b.root, "틀린 암호입니다")),
        "sync_key_wrong"
    );
    assert!(crypt::get(&p.ws_dir).is_none());
    assert_eq!(snapshot(&p.ws_dir), before);
}

#[test]
fn interrupted_conversion_resumes_and_is_idempotent() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    let first_left = convert::step(&p.ws_dir, &p.dev_a, 2).unwrap();
    assert!(first_left > 0, "예산 2개로는 끝나지 않아야 해요");
    assert_eq!(convert_all(&p.ws_dir, &p.dev_a), 0);
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
    let done = snapshot(&p.ws_dir);
    assert_eq!(convert::step(&p.ws_dir, &p.dev_a, STEP_BUDGET).unwrap(), 0);
    assert_eq!(
        snapshot(&p.ws_dir),
        done,
        "끝난 뒤 다시 돌려도 바뀌지 않아야 해요"
    );
}

#[test]
fn mixed_remote_syncs_between_devices_mid_conversion() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert::step(&p.ws_dir, &p.dev_a, 2).unwrap();
    crypt::clear(&p.ws_dir);
    unlock_root(&p.b.root, PASS).unwrap();
    p.a.write_page(&page(7, "섞인 상태 페이지")).unwrap();
    cycle::run(&p.a, 11, SUFFIX).unwrap();
    cycle::run(&p.b, 11, SUFFIX).unwrap();
    cycle::run(&p.a, 11, SUFFIX).unwrap();
    assert_eq!(page_ids(&p.a.root), page_ids(&p.b.root));
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
}

#[test]
fn disable_returns_to_plain_format_one_and_restores_name() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    let plain_name = convert::read_sync_json(&p.ws_dir).unwrap()["name"].clone();
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.dev_a);
    encryption_disable_root(&p.a.root).unwrap();
    assert_eq!(convert_all(&p.ws_dir, &p.dev_a), 0);
    let sync = convert::read_sync_json(&p.ws_dir).unwrap();
    assert_eq!(sync["format"], "1.0");
    assert!(sync["encryption"].is_null());
    assert_eq!(sync["name"], plain_name);
    assert_no_encrypted(&p.ws_dir);
    assert!(crypt::get(&p.ws_dir).is_none());
}

#[test]
fn change_passphrase_rewraps_only_sync_json() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.dev_a);
    let files_before: BTreeMap<_, _> = snapshot(&p.ws_dir)
        .into_iter()
        .filter(|(k, _)| k != "sync.json")
        .collect();
    change_passphrase_root(&p.a.root, NEW_PASS).unwrap();
    let files_after: BTreeMap<_, _> = snapshot(&p.ws_dir)
        .into_iter()
        .filter(|(k, _)| k != "sync.json")
        .collect();
    assert_eq!(files_before, files_after);
    assert_eq!(
        convert::read_sync_json(&p.ws_dir).unwrap()["encryption"]["gen"],
        2
    );

    crypt::clear(&p.ws_dir);
    assert_eq!(code_of(unlock_root(&p.b.root, PASS)), "sync_key_wrong");
    unlock_root(&p.b.root, NEW_PASS).unwrap();
    cycle::run(&p.b, 11, SUFFIX).unwrap();
}

#[test]
fn gc_runs_on_encrypted_remote_with_key_and_stops_without() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.dev_a);
    assert!(gc_now(&p.a.root, true).is_ok());
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
    crypt::clear(&p.ws_dir);
    let before = snapshot(&p.ws_dir);
    assert_eq!(code_of(gc_now(&p.a.root, true)), "sync_key_required");
    assert_eq!(snapshot(&p.ws_dir), before);
}

#[test]
fn connect_to_encrypted_remote_needs_passphrase_and_empty_remote_can_start_encrypted() {
    let d = tempfile::tempdir().unwrap();
    let remote_path = d.path().join("remote");
    fs::create_dir_all(&remote_path).unwrap();
    let a_dir = d.path().join("a");
    let a = Workspace::open(a_dir.clone()).unwrap();
    // 빈 원격에 암호화해서 올리기: 처음부터 2.0
    let st = connect_with_key(&a_dir, &remote_path, "A", None, Some(PASS)).unwrap();
    assert_eq!(st.encryption.state, "on");
    let ws_dir = remote::workspace_dir(&remote_path, st.workspace_id.as_deref().unwrap());
    assert_eq!(convert::read_sync_json(&ws_dir).unwrap()["format"], "2.0");

    // 키가 없는 새 기기는 암호 없이 붙지 못하고, 아무 파일도 만들지 않는다
    let b_dir = d.path().join("b");
    let before = snapshot(&remote_path);
    crypt::clear(&ws_dir);
    let id = st.workspace_id.clone();
    assert_eq!(
        code_of(connect_with_key(
            &b_dir,
            &remote_path,
            "B",
            id.as_deref(),
            None
        )),
        "sync_key_required"
    );
    assert!(state::read(&b_dir).unwrap().is_none());
    assert_eq!(snapshot(&remote_path), before);
    // 암호를 주면 붙는다
    connect_with_key(&b_dir, &remote_path, "B", id.as_deref(), Some(PASS)).unwrap();
    drop(a);
}
