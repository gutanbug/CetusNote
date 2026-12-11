//! GC 규칙 · 도착 전 파일 · 동시 GC · 체크포인트로 따라잡기 · 기기 제거 (SYNC-08)

use super::checkpoint;
use super::cycle::{self, Tuning};
use super::gc::{self, GcResult};
use super::remote;
use super::state;
use crate::sync::cycle::tests::{SUFFIX, env, note, pid, title};
use serde_json::{Map, Value, json};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const DEV: &str = "01JF0000000000000000000001";
const DEV2: &str = "01JF0000000000000000000002";
const PAGE: &str = "01JG0000000000000000000002";
const PAGE2: &str = "01JG0000000000000000000003";

fn rev(dev: &str, n: u32) -> String {
    format!("{dev}-{n:06}")
}

fn sha(c: char) -> String {
    c.to_string().repeat(64)
}

/// 빈 원격 워크스페이스 폴더와 이 기기의 로컬 폴더
fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("remote").join("ws");
    for d in ["revs", "log", "assets", "devices"] {
        fs::create_dir_all(ws.join(d)).unwrap();
    }
    let local = tmp.path().join("local");
    fs::create_dir_all(&local).unwrap();
    (tmp, ws, local)
}

fn rev_path(ws: &Path, page: &str, rev: &str) -> PathBuf {
    ws.join("revs").join(page).join(format!("{rev}.json.gz"))
}

/// rev 파일 한 개 (내용은 최소한으로: GC는 parents와 assets만 본다)
fn put_rev(ws: &Path, page: &str, rev: &str, parents: &[String], assets: &[(&str, String)]) {
    let mut env = Map::new();
    env.insert("parents".to_owned(), json!(parents));
    env.insert("deviceId".to_owned(), json!(DEV));
    env.insert("at".to_owned(), json!("2027-01-01T00:00:00.000Z"));
    env.insert("schemaVersion".to_owned(), json!(11));
    env.insert("minApp".to_owned(), json!("0.1.0"));
    let assets: Map<String, Value> = assets
        .iter()
        .map(|(k, s)| ((*k).to_owned(), json!(s)))
        .collect();
    env.insert("assets".to_owned(), Value::Object(assets));
    env.insert("tombstone".to_owned(), json!(false));
    remote::write_rev(ws, page, rev, env, &json!({"id": page, "title": "t"})).unwrap();
}

/// 일지 조각 한 개: (페이지, rev, parents) 목록
fn log(ws: &Path, dev: &str, seq: u64, items: &[(&str, &str, Vec<String>)]) {
    fs::create_dir_all(ws.join("log").join(dev)).unwrap();
    let arr: Vec<Value> = items
        .iter()
        .map(|(p, r, ps)| json!({"kind": "page", "pageId": p, "rev": r, "parents": ps}))
        .collect();
    remote::write_log_fragment(ws, dev, seq, &Value::Array(arr)).unwrap();
}

/// 파일 mtime을 `days`일 전으로 바꾼다
fn age(path: &Path, days: u64) {
    let f = File::options().write(true).open(path).unwrap();
    f.set_modified(SystemTime::now() - Duration::from_secs(days * 86_400))
        .unwrap();
}

fn put_asset(ws: &Path, sha: &str) -> PathBuf {
    let p = ws.join("assets").join(format!("{sha}.png"));
    fs::write(&p, b"img").unwrap();
    p
}

fn run_gc(local: &Path, ws: &Path) -> GcResult {
    gc::run(local, ws, SystemTime::now()).unwrap()
}

#[test]
fn grace_is_thirty_days_exactly_at_the_boundary() {
    let (_t, ws, local) = setup();
    let (r1, r2) = (rev(DEV, 1), rev(DEV, 2));
    put_rev(&ws, PAGE, &r1, &[], &[]);
    put_rev(&ws, PAGE, &r2, std::slice::from_ref(&r1), &[]);
    log(&ws, DEV, 1, &[(PAGE, &r1, vec![])]);
    log(&ws, DEV, 2, &[(PAGE, &r2, vec![r1.clone()])]);

    age(&rev_path(&ws, PAGE, &r1), 29);
    assert_eq!(run_gc(&local, &ws).revs, 0);
    assert!(rev_path(&ws, PAGE, &r1).exists());

    age(&rev_path(&ws, PAGE, &r1), 31);
    assert_eq!(run_gc(&local, &ws).revs, 1);
    assert!(!rev_path(&ws, PAGE, &r1).exists());
    assert!(rev_path(&ws, PAGE, &r2).exists(), "head is kept");
}

#[test]
fn head_is_kept_even_when_old() {
    let (_t, ws, local) = setup();
    let r1 = rev(DEV, 1);
    put_rev(&ws, PAGE, &r1, &[], &[]);
    log(&ws, DEV, 1, &[(PAGE, &r1, vec![])]);
    age(&rev_path(&ws, PAGE, &r1), 40);
    assert_eq!(run_gc(&local, &ws).revs, 0);
    assert!(rev_path(&ws, PAGE, &r1).exists());
}

#[test]
fn ancestry_must_be_proven_by_a_logged_newer_rev() {
    let (_t, ws, local) = setup();
    let (r1, r2) = (rev(DEV, 1), rev(DEV, 2));
    put_rev(&ws, PAGE, &r1, &[], &[]);
    put_rev(&ws, PAGE, &r2, std::slice::from_ref(&r1), &[]);
    log(&ws, DEV, 1, &[(PAGE, &r1, vec![])]);
    // r2는 파일만 있고 일지에는 없다: r1의 조상 관계를 증명할 수 없다
    age(&rev_path(&ws, PAGE, &r1), 40);
    assert_eq!(run_gc(&local, &ws).revs, 0);
    assert!(rev_path(&ws, PAGE, &r1).exists());

    log(&ws, DEV, 2, &[(PAGE, &r2, vec![r1.clone()])]);
    assert_eq!(run_gc(&local, &ws).revs, 1);
    assert!(!rev_path(&ws, PAGE, &r1).exists());
}

#[test]
fn files_that_have_not_arrived_are_never_deleted() {
    let (_t, ws, local) = setup();
    let (r1, r2) = (rev(DEV, 1), rev(DEV, 2));
    put_rev(&ws, PAGE, &r1, &[], &[]);
    log(&ws, DEV, 1, &[(PAGE, &r1, vec![])]);
    // r2: 파일은 먼저 보이고(자산 포함), 일지 항목은 아직 없다
    put_rev(
        &ws,
        PAGE,
        &r2,
        std::slice::from_ref(&r1),
        &[("assets/p/x.png", sha('c'))],
    );
    let asset = put_asset(&ws, &sha('c'));
    age(&rev_path(&ws, PAGE, &r1), 40);
    age(&asset, 40);
    let got = run_gc(&local, &ws);
    assert_eq!((got.revs, got.assets), (0, 0));
    assert!(asset.exists(), "asset of an unlogged rev stays");
    assert!(rev_path(&ws, PAGE, &r1).exists());
}

#[test]
fn removed_device_head_is_kept_until_someone_builds_on_it() {
    let (_t, ws, local) = setup();
    let (x, y) = (rev(DEV2, 5), rev(DEV, 6));
    put_rev(&ws, PAGE2, &x, &[], &[]);
    log(&ws, DEV2, 1, &[(PAGE2, &x, vec![])]);
    remote::set_removed(&ws, DEV, "A", DEV2, "2027-01-01T00:00:00Z").unwrap();
    age(&rev_path(&ws, PAGE2, &x), 40);
    assert_eq!(
        run_gc(&local, &ws).revs,
        0,
        "no descendant: nobody received it"
    );
    assert!(rev_path(&ws, PAGE2, &x).exists());

    put_rev(&ws, PAGE2, &y, std::slice::from_ref(&x), &[]);
    log(&ws, DEV, 1, &[(PAGE2, &y, vec![x.clone()])]);
    assert_eq!(
        run_gc(&local, &ws).revs,
        1,
        "descendant exists: head released"
    );
    assert!(!rev_path(&ws, PAGE2, &x).exists());
}

#[test]
fn asset_of_deleted_rev_goes_and_head_asset_stays() {
    let (_t, ws, local) = setup();
    let (r1, r2) = (rev(DEV, 1), rev(DEV, 2));
    put_rev(&ws, PAGE, &r1, &[], &[("assets/p/a.png", sha('a'))]);
    put_rev(
        &ws,
        PAGE,
        &r2,
        std::slice::from_ref(&r1),
        &[("assets/p/b.png", sha('b'))],
    );
    log(&ws, DEV, 1, &[(PAGE, &r1, vec![])]);
    log(&ws, DEV, 2, &[(PAGE, &r2, vec![r1.clone()])]);
    let (a, b) = (put_asset(&ws, &sha('a')), put_asset(&ws, &sha('b')));
    for p in [rev_path(&ws, PAGE, &r1), a.clone(), b.clone()] {
        age(&p, 40);
    }
    let got = run_gc(&local, &ws);
    assert_eq!((got.revs, got.assets), (1, 1));
    assert!(!a.exists());
    assert!(b.exists());
}

#[test]
fn checkpoint_lets_covered_fragments_and_revs_go() {
    let (_t, ws, local) = setup();
    let r: Vec<String> = (1..=3).map(|n| rev(DEV, n)).collect();
    for n in 1..=3u64 {
        let parents = if n == 1 {
            vec![]
        } else {
            vec![r[n as usize - 2].clone()]
        };
        put_rev(&ws, PAGE, &r[n as usize - 1], &parents, &[]);
        log(&ws, DEV, n, &[(PAGE, &r[n as usize - 1], parents)]);
    }
    assert!(checkpoint::write_if_due(&ws, DEV, 0, 3, 3).unwrap());
    for n in 1..=3u64 {
        age(&ws.join("log").join(DEV).join(format!("{n:012}.json")), 40);
    }
    age(&rev_path(&ws, PAGE, &r[0]), 40);
    age(&rev_path(&ws, PAGE, &r[1]), 40);
    let got = run_gc(&local, &ws);
    assert_eq!((got.revs, got.logs), (2, 3));
    // 체크포인트는 남는다 (최신 것)
    assert_eq!(checkpoint::list(&ws, DEV).len(), 1);
}

#[test]
fn concurrent_gc_from_two_devices_gives_one_result() {
    let (_t, ws, _local) = setup();
    let revs: Vec<String> = (1..=30).map(|n| rev(DEV, n)).collect();
    for (i, r) in revs.iter().enumerate() {
        let parents = if i == 0 {
            vec![]
        } else {
            vec![revs[i - 1].clone()]
        };
        put_rev(&ws, PAGE, r, &parents, &[]);
        log(&ws, DEV, i as u64 + 1, &[(PAGE, r, parents)]);
        age(&rev_path(&ws, PAGE, r), 40);
    }
    let (l1, l2) = (
        ws.parent().unwrap().join("l1"),
        ws.parent().unwrap().join("l2"),
    );
    fs::create_dir_all(&l1).unwrap();
    fs::create_dir_all(&l2).unwrap();
    let now = SystemTime::now();
    let (a, b) = std::thread::scope(|s| {
        let ha = s.spawn(|| gc::run(&l1, &ws, now).unwrap());
        let hb = s.spawn(|| gc::run(&l2, &ws, now).unwrap());
        (ha.join().unwrap(), hb.join().unwrap())
    });
    // 두 기기가 같은 원격을 동시에 정리해도 패닉·오류 없이 끝나고, 남는 것은 head 하나뿐이다
    assert!(a.revs <= 29 && b.revs <= 29);
    let left: Vec<String> = fs::read_dir(ws.join("revs").join(PAGE))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(left, vec![format!("{}.json.gz", revs[29])]);
}

/// 40일 꺼져 있던 기기: 조각과 rev가 GC로 지워진 뒤에도 최신 체크포인트로 따라잡는다
#[test]
fn lagging_device_converges_through_checkpoint() {
    let e = env(&[note(&pid(1), "가")]);
    let tuning = Tuning {
        checkpoint_every: 3,
        now: SystemTime::now(),
    };
    // a만 여러 번 고치며 올린다 (3번째마다 체크포인트)
    for i in 0..12 {
        let mut p = note(&pid(1), &format!("제목{i}"));
        p["schemaVersion"] = json!(11);
        e.a.write_page(&p).unwrap();
        cycle::run_tuned(&e.a, 11, SUFFIX, &tuning).unwrap();
    }
    // 모든 원격 파일을 40일 전으로 되돌리고 정리한다
    for entry in walk(&e.ws_dir) {
        age(&entry, 40);
    }
    let got = gc::run(&e.a.root, &e.ws_dir, SystemTime::now()).unwrap();
    assert!(got.logs > 0, "some fragments were collected");
    // b는 한 번도 안 돌았다 → 커서가 옛 것. 다시 받으면 a의 최신 제목이 보인다
    cycle::run(&e.b, 11, SUFFIX).unwrap();
    assert_eq!(title(&e.b.root, &pid(1)).as_deref(), Some("제목11"));
}

/// 받은 rev를 다음 번에 다시 일지에 적지 않는다
#[test]
fn received_rev_is_not_relogged() {
    let e = env(&[note(&pid(1), "가")]);
    let mut p = note(&pid(1), "나");
    p["schemaVersion"] = json!(11);
    e.a.write_page(&p).unwrap();
    cycle::run(&e.a, 11, SUFFIX).unwrap();
    let b_id = state::read(&e.b.root).unwrap().unwrap().device_id;
    let frags = |dev_id: &str| {
        fs::read_dir(e.ws_dir.join("log").join(dev_id))
            .map(|d| d.count())
            .unwrap_or(0)
    };
    let before = frags(&b_id);
    assert!(cycle::run(&e.b, 11, SUFFIX).unwrap().downloaded > 0);
    let again = cycle::run(&e.b, 11, SUFFIX).unwrap();
    assert_eq!(again.uploaded, 0);
    assert_eq!(frags(&b_id), before, "pulling does not write fragments");
}

/// 제거된 기기가 돌아오면 새 기기 id로 처음 맞추기 흐름 (sync_not_initialized)
#[test]
fn returning_removed_device_gets_a_new_id() {
    let e = env(&[note(&pid(1), "가")]);
    let old = state::read(&e.b.root).unwrap().unwrap().device_id;
    let a_id = state::read(&e.a.root).unwrap().unwrap().device_id;
    // 자기 자신은 뺄 수 없다
    assert!(crate::sync::remove_device(&e.a.root, &a_id).is_err());
    let st = crate::sync::remove_device(&e.a.root, &old).unwrap();
    assert!(st.devices.iter().all(|d| d.device_id != old));
    let err = cycle::run(&e.b, 11, SUFFIX).unwrap_err();
    assert_eq!(err.code, "sync_not_initialized");
    let after = state::read(&e.b.root).unwrap().unwrap();
    assert_ne!(after.device_id, old);
    assert!(!after.initialized);
    assert!(after.cursors.is_empty());
    // 새 id로 합치기를 마치면 다시 동기화되고, 다른 기기 목록에 다시 보인다
    crate::sync::first::run(&e.b, 11, SUFFIX).unwrap();
    // 메타가 바뀌어 새 id의 일지 조각을 쓴다 (실제 앱에서 일지 폴더가 없어 실패하던 경우)
    e.b.append_quick_note(
        &json!({"id": pid(9), "text": "돌아옴", "createdAt": "2026-12-11T00:00:00Z"}),
    )
    .unwrap();
    cycle::run(&e.b, 11, SUFFIX).unwrap();
    let frags = fs::read_dir(e.ws_dir.join("log").join(&after.device_id))
        .unwrap()
        .count();
    assert!(frags > 0, "the new device wrote its log");
    let listed = crate::sync::status(&e.a.root).unwrap();
    assert!(
        listed
            .devices
            .iter()
            .any(|d| d.device_id == after.device_id)
    );
    assert_eq!(title(&e.b.root, &pid(1)).as_deref(), Some("가"));
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                out.push(p);
            }
        }
    }
    out
}
