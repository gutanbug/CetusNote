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
    ws_id: String,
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
        ws_id,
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

/// 키 없는 기기 흉내: 등록을 지우고 키체인 항목도 없앤다
fn forget_key(ws_dir: &Path, ws_id: &str) {
    crypt::clear(ws_dir);
    crypt::test_keychain::forget(ws_id);
}

/// 시간이 지나 다른 기기 파일도 유휴가 된 것으로 보고 한 걸음 한다
fn tick(ws_dir: &Path, ws_id: &str, dev: &str, budget: usize) -> crate::storage::Result<u64> {
    convert::step_with(ws_dir, ws_id, dev, budget, std::time::Duration::ZERO)
}

/// 변환을 끝까지 돌린다 (사이클 한 번에 STEP_BUDGET개씩). 남은 수를 돌려준다
fn convert_all(ws_dir: &Path, ws_id: &str, dev: &str) -> u64 {
    let mut left = u64::MAX;
    for _ in 0..100 {
        left = tick(ws_dir, ws_id, dev, STEP_BUDGET).unwrap();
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
    assert_eq!(convert_all(&p.ws_dir, &p.ws_id, &p.dev_a), 0);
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
    forget_key(&p.ws_dir, &p.ws_id);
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
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    forget_key(&p.ws_dir, &p.ws_id);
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
    let first_left = tick(&p.ws_dir, &p.ws_id, &p.dev_a, 2).unwrap();
    assert!(first_left > 0, "예산 2개로는 끝나지 않아야 해요");
    assert_eq!(convert_all(&p.ws_dir, &p.ws_id, &p.dev_a), 0);
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
    let done = snapshot(&p.ws_dir);
    assert_eq!(tick(&p.ws_dir, &p.ws_id, &p.dev_a, STEP_BUDGET).unwrap(), 0);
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
    tick(&p.ws_dir, &p.ws_id, &p.dev_a, 2).unwrap();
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
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    encryption_disable_root(&p.a.root).unwrap();
    assert_eq!(convert_all(&p.ws_dir, &p.ws_id, &p.dev_a), 0);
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
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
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
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    assert!(gc_now(&p.a.root, true).is_ok());
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
    forget_key(&p.ws_dir, &p.ws_id);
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
    forget_key(&ws_dir, st.workspace_id.as_deref().unwrap());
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

#[test]
fn disable_waits_for_fresh_foreign_device_file_then_finishes_and_drops_key() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
    let key_id = crypt::get(&p.ws_dir).unwrap().key.key_id_hex();
    encryption_disable_root(&p.a.root).unwrap();
    // 다른 기기 파일은 방금 쓴 것처럼 새것이라 이번 걸음에서 건드리지 않는다
    let fresh = std::time::Duration::from_secs(3600);
    let left = convert::step_with(&p.ws_dir, &p.ws_id, &p.dev_a, STEP_BUDGET, fresh).unwrap();
    assert!(left > 0);
    let sync = convert::read_sync_json(&p.ws_dir).unwrap();
    assert_eq!(sync["encryption"]["state"], "disabling");
    assert!(crypt::test_keychain::has(&p.ws_id, &key_id));
    // 유휴가 되면 끝난다: 암호문이 하나도 없고 키체인·등록부가 지워진다
    assert_eq!(tick(&p.ws_dir, &p.ws_id, &p.dev_a, STEP_BUDGET).unwrap(), 0);
    assert_no_encrypted(&p.ws_dir);
    let sync = convert::read_sync_json(&p.ws_dir).unwrap();
    assert!(sync["encryption"].is_null());
    assert_eq!(sync["format"], "1.0");
    assert!(crypt::get(&p.ws_dir).is_none());
    // 키체인은 이 기기가 끄기 기록을 확인할 때(사이클의 ensure_key) 지운다
    assert!(crypt::test_keychain::has(&p.ws_id, &key_id));
    let mut st = state::read(&p.a.root).unwrap().unwrap();
    assert!(convert::ensure_key(&p.ws_dir, &mut st).unwrap());
    assert!(st.encryption.is_none());
    assert!(!crypt::test_keychain::has(&p.ws_id, &key_id));
}

#[test]
fn stray_encrypted_file_after_disable_is_decrypted_with_keychain_key_or_skipped() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    let key = crypt::get(&p.ws_dir).unwrap().key;
    encryption_disable_root(&p.a.root).unwrap();
    assert_eq!(tick(&p.ws_dir, &p.ws_id, &p.dev_a, STEP_BUDGET).unwrap(), 0);
    // 다른 기기가 키를 가진 채 남긴 암호문 한 개 (sync.json은 평문)
    let rel = "devices/stray.json";
    let path = p.ws_dir.join(rel);
    fs::write(
        &path,
        crypt::encrypt_file(&key, rel, b"{\"ok\":1}").unwrap(),
    )
    .unwrap();
    crypt::store_key(crypt::KEYCHAIN_SERVICE, &p.ws_id, &key).unwrap();
    assert_eq!(
        remote::read_capped(&path, 1024).unwrap().unwrap(),
        b"{\"ok\":1}"
    );
    // 키가 없으면 그 파일만 sync_bad_remote로 건너뛴다 (다른 파일은 그대로 읽힌다)
    crypt::test_keychain::forget(&p.ws_id);
    assert_eq!(code_of(remote::read_capped(&path, 1024)), "sync_bad_remote");
    assert!(
        remote::read_capped(&p.ws_dir.join("sync.json"), 64 * 1024)
            .unwrap()
            .is_some()
    );
}

#[test]
fn keychain_failure_keeps_key_in_memory_and_reports_not_saved() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    crypt::test_keychain::set_failing(&p.ws_id, true);
    let st = encryption_enable_root(&p.a.root, PASS).unwrap();
    crypt::test_keychain::set_failing(&p.ws_id, false);
    assert_eq!(st.encryption.state, "on");
    assert!(st.encryption.unlocked);
    assert!(!st.encryption.keychain_saved);
    let key_id = crypt::get(&p.ws_dir).unwrap().key.key_id_hex();
    assert!(!crypt::test_keychain::has(&p.ws_id, &key_id));
    // 키는 이 실행 안에서 그대로 쓸 수 있다
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
    p.a.write_page(&page(9, "키체인 없이 쓴 페이지")).unwrap();
    cycle::run(&p.a, 11, SUFFIX).unwrap();
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
}

#[test]
fn encrypted_workspace_name_is_listed_only_with_the_key() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    let remote_path = d.path().join("remote");
    let plain = remote::list_workspaces(&remote_path)[0].name.clone();
    assert!(plain.is_some(), "평문 이름이 있어야 비교할 수 있어요");
    encryption_enable_root(&p.a.root, PASS).unwrap();
    assert_eq!(remote::list_workspaces(&remote_path)[0].name, plain);
    // 키가 없으면 이름을 주지 않는다 (화면은 「암호화된 워크스페이스」)
    crypt::clear(&p.ws_dir);
    crypt::test_keychain::forget(&p.ws_id);
    assert_eq!(remote::list_workspaces(&remote_path)[0].name, None);
    assert!(
        convert::read_sync_json(&p.ws_dir)
            .unwrap()
            .get("name")
            .is_none()
    );
}

/// 이 기기가 암호화를 안다고 표시한다 (사이클이 하는 일과 같다)
fn mark_known(root: &Path, ws_dir: &Path) {
    let mut st = state::read(root).unwrap().unwrap();
    convert::ensure_key(ws_dir, &mut st).unwrap();
    state::write(root, &st).unwrap();
}

/// 원격 `sync.json`을 인증 없이 고친다 (공격자 흉내)
fn forge_sync_json(ws_dir: &Path, edit: impl FnOnce(&mut Value)) {
    let mut v = convert::read_sync_json(ws_dir).unwrap();
    edit(&mut v);
    fs::write(
        ws_dir.join("sync.json"),
        serde_json::to_vec_pretty(&v).unwrap(),
    )
    .unwrap();
}

#[test]
fn forged_disabling_state_is_refused_and_remote_is_untouched() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    mark_known(&p.a.root, &p.ws_dir);
    // state만 disabling으로 바꾸고 mac은 그대로 둔다
    forge_sync_json(&p.ws_dir, |v| v["encryption"]["state"] = json!("disabling"));
    let before = snapshot(&p.ws_dir);
    assert_eq!(
        code_of(cycle::run(&p.a, 11, SUFFIX)),
        "sync_encryption_tampered"
    );
    assert_eq!(
        code_of(encryption_disable_root(&p.a.root)),
        "sync_encryption_tampered"
    );
    assert_eq!(snapshot(&p.ws_dir), before);
}

#[test]
fn forged_plain_record_is_refused_by_device_that_knew_encryption() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    mark_known(&p.a.root, &p.ws_dir);
    forge_sync_json(&p.ws_dir, |v| {
        v["encryption"] = Value::Null;
        v["format"] = json!("1.0");
    });
    let before = snapshot(&p.ws_dir);
    assert_eq!(
        code_of(cycle::run(&p.a, 11, SUFFIX)),
        "sync_encryption_tampered"
    );
    assert_eq!(snapshot(&p.ws_dir), before);
}

#[test]
fn legit_disable_is_accepted_by_device_that_was_offline_during_it() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    unlock_root(&p.b.root, PASS).unwrap();
    // B는 끄기가 끝날 때까지 열지 않는다
    encryption_disable_root(&p.a.root).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    let sync = convert::read_sync_json(&p.ws_dir).unwrap();
    assert!(sync["encryption"].is_null());
    assert_eq!(sync["format"], "1.0");
    assert!(sync["encryptionOff"]["mac"].is_string());
    assert_no_encrypted(&p.ws_dir);
    assert!(cycle::run(&p.b, 11, SUFFIX).is_ok());
    assert!(
        state::read(&p.b.root)
            .unwrap()
            .unwrap()
            .encryption
            .is_none()
    );
}

#[test]
fn change_passphrase_keeps_record_authentic_for_other_devices() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    change_passphrase_root(&p.a.root, NEW_PASS).unwrap();
    let sync = convert::read_sync_json(&p.ws_dir).unwrap();
    assert!(sync["encryption"]["mac"].is_string());
    assert!(unlock_root(&p.b.root, NEW_PASS).is_ok());
    assert!(cycle::run(&p.b, 11, SUFFIX).is_ok());
}

/// 옛 sync.json(세대 1, 같은 DEK로 인증됨)을 되돌려 놓으면 본 세대(2)보다 낮아 거절하고, 아무것도 쓰지 않는다
#[test]
fn replayed_older_sync_json_after_passphrase_change_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    let old = fs::read(p.ws_dir.join("sync.json")).unwrap();
    change_passphrase_root(&p.a.root, NEW_PASS).unwrap();
    let seen = state::read(&p.a.root).unwrap().unwrap().encryption.unwrap();
    assert_eq!(seen.generation, 2);
    fs::write(p.ws_dir.join("sync.json"), &old).unwrap();
    assert_eq!(
        code_of(cycle::run(&p.a, 11, SUFFIX)),
        "sync_encryption_tampered"
    );
    assert_eq!(fs::read(p.ws_dir.join("sync.json")).unwrap(), old);
    assert_eq!(
        state::read(&p.a.root).unwrap().unwrap().encryption,
        Some(seen)
    );
}

/// 정상 진행: 기기 B가 세대 1을 본 뒤 기기 A가 암호를 바꾸면, B는 다음 사이클에서 세대 2를 받아들이고 표시를 올린다
#[test]
fn second_device_follows_generation_forward_after_passphrase_change() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    convert_all(&p.ws_dir, &p.ws_id, &p.dev_a);
    cycle::run(&p.b, 11, SUFFIX).unwrap();
    assert_eq!(
        state::read(&p.b.root)
            .unwrap()
            .unwrap()
            .encryption
            .unwrap()
            .generation,
        1
    );
    change_passphrase_root(&p.a.root, NEW_PASS).unwrap();
    cycle::run(&p.b, 11, SUFFIX).unwrap();
    assert_eq!(
        state::read(&p.b.root)
            .unwrap()
            .unwrap()
            .encryption
            .unwrap()
            .generation,
        2
    );
}

/// 인증이 맞지 않는 기록은 상태 조회에서 `sync_encryption_tampered`로 드러난다 (off로 숨기지 않는다)
#[test]
fn tampered_record_surfaces_in_status_instead_of_off() {
    let d = tempfile::tempdir().unwrap();
    let p = pair(d.path());
    encryption_enable_root(&p.a.root, PASS).unwrap();
    let mut v = convert::read_sync_json(&p.ws_dir).unwrap();
    v["encryption"]["name"] = json!("0000");
    fs::write(
        p.ws_dir.join("sync.json"),
        serde_json::to_vec_pretty(&v).unwrap(),
    )
    .unwrap();
    assert_eq!(
        code_of(super::status(&p.a.root)),
        "sync_encryption_tampered"
    );
}

/// 켜는 중: 최근에 쓰인 다른 기기 파일은 남은 수에 세지 않는다 (주인이 곧 바꾼다).
/// 그 파일은 평문으로 남아 있고, 유휴가 되면 이 기기가 바꾼다
#[test]
fn fresh_foreign_device_file_is_not_counted_while_enabling() {
    let tmp = tempfile::tempdir().unwrap();
    let p = pair(tmp.path());
    encryption_enable_root(p.a.root.as_path(), PASS).unwrap();
    let left = convert::step(&p.ws_dir, &p.ws_id, &p.dev_a, usize::MAX).unwrap();
    assert_eq!(left, 0);
    let plain_devices = fs::read_dir(p.ws_dir.join("devices"))
        .unwrap()
        .flatten()
        .filter(|e| !fs::read(e.path()).unwrap().starts_with(b"CNE1"))
        .count();
    assert_eq!(plain_devices, 1, "B의 기기 파일은 아직 평문");
    assert_eq!(convert_all(&p.ws_dir, &p.ws_id, &p.dev_a), 0);
    assert_all_encrypted(&p.ws_dir, &p.dev_a);
}
