//! 충돌 해결 테스트 (SYNC-07). 기기 두 대와 원격 폴더는 cycle.rs 테스트의 `env` 헬퍼를 쓴다.

use super::conflict::{Pick, WholePage, clear_snapshot, open, read_snapshot, resolve, save_picks};
use super::connect_with;
use super::cycle::tests::{Env, base_of, edit, env, now, para_page, pid, set_text, text_of, title};
use super::first;
use super::merge::{Conflict, ConflictKind};
use super::pages::LocalPages;
use super::remote;
use crate::storage::Workspace;
use serde_json::json;
use std::collections::BTreeMap;

/// 같은 글자 구간을 두 기기가 고친 상태: b에 텍스트 충돌이 기록된다 (a의 값은 XYZ, b의 값은 QQQ)
fn conflict_on_b(id: &str) -> Env {
    let e = env(&[para_page(id, "abcdef")]);
    set_text(&e.a, id, "abXYZef");
    now(&e.a);
    set_text(&e.b, id, "abQQQef");
    assert_eq!(now(&e.b).conflicts, 1);
    e
}

fn conflict_rev(root: &std::path::Path, id: &str) -> String {
    LocalPages::load(root)
        .unwrap()
        .get(id)
        .unwrap()
        .conflict_rev
        .clone()
        .unwrap()
}

fn conflict_count(root: &std::path::Path, id: &str) -> usize {
    LocalPages::load(root)
        .unwrap()
        .get(id)
        .unwrap()
        .conflicts
        .len()
}

#[test]
fn conflict_writes_snapshot_with_theirs_and_ancestor() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    let snap = read_snapshot(&e.b.root, &id).unwrap().expect("snapshot");
    assert_eq!(
        snap.theirs["content"]["content"][0]["content"][0]["text"],
        json!("abXYZef")
    );
    assert_eq!(
        snap.ancestor["content"]["content"][0]["content"][0]["text"],
        json!("abcdef")
    );
    assert!(snap.picks.is_empty());
}

#[test]
fn conflicted_page_is_skipped_by_cycle_both_ways() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    set_text(&e.b, &id, "abZZZef");
    let r = now(&e.b);
    assert_eq!(
        (r.uploaded, r.downloaded),
        (0, 0),
        "충돌 페이지는 올리지 않는다"
    );
    assert_eq!(conflict_count(&e.b.root, &id), 1);

    // 원격에 새 편집이 있어도 받지 않는다
    edit(&e.a, &id, "A1");
    now(&e.a);
    let r2 = now(&e.b);
    assert_eq!((r2.downloaded, r2.uploaded), (0, 0));
    assert_eq!(text_of(&e.b.root, &id), "abZZZef");
}

#[test]
fn reopen_drops_conflict_removed_by_local_edit() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    set_text(&e.b, &id, "abXYZef");
    assert!(open(&e.b, &id).unwrap().is_none());
    assert_eq!(conflict_count(&e.b.root, &id), 0);
    assert!(read_snapshot(&e.b.root, &id).unwrap().is_none());
}

#[test]
fn reopen_adds_conflict_from_newer_remote_edit() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    edit(&e.b, &id, "B1");
    edit(&e.a, &id, "A1");
    now(&e.a);
    let s = open(&e.b, &id).unwrap().expect("session");
    assert!(s.conflicts.iter().any(|c| c.path == "title"));
    assert!(s.remote_refreshed);
    assert_eq!(s.theirs["title"], json!("A1"));
}

#[test]
fn picks_are_carried_by_path_across_reopen() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    let s = open(&e.b, &id).unwrap().unwrap();
    let path = s.conflicts[0].path.clone();
    save_picks(&e.b, &id, BTreeMap::from([(path.clone(), Pick::Theirs)])).unwrap();
    set_text(&e.b, &id, "abWWWef");
    let again = open(&e.b, &id).unwrap().unwrap();
    assert_eq!(again.picks.get(&path), Some(&Pick::Theirs));
}

#[test]
fn moved_remote_head_is_included_in_theirs() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    edit(&e.a, &id, "A1");
    now(&e.a);
    let s = open(&e.b, &id).unwrap().unwrap();
    assert!(s.remote_refreshed);
    assert_eq!(s.theirs["title"], json!("A1"));
}

#[test]
fn resolve_uploads_result_on_base_and_trashes_copy() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    let m = base_of(&e.b.root, &id);
    let copy = first::copy_id(&id, &conflict_rev(&e.b.root, &id));
    let mut page = e.b.read_page(&id).unwrap().unwrap();
    page["content"]["content"][0]["content"][0]["text"] = json!("abQQQef");
    let r = resolve(&e.b, &id, Some(page), None).unwrap();
    assert!(r.resolved && r.session.is_none());
    assert_eq!(
        r.changed,
        vec![id.clone(), copy.clone()],
        "화면이 다시 읽을 페이지"
    );
    let new_rev = base_of(&e.b.root, &id);
    assert_ne!(new_rev, m);
    let envelope = remote::read_rev(&e.ws_dir, &id, &new_rev).unwrap().unwrap();
    assert_eq!(envelope["parents"], json!([m]));
    assert_eq!(conflict_count(&e.b.root, &id), 0);
    assert!(e.b.read_page(&copy).unwrap().unwrap()["trashedAt"].is_string());
}

#[test]
fn resolve_after_remote_moved_returns_only_new_conflicts() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    edit(&e.a, &id, "A1");
    now(&e.a);
    edit(&e.b, &id, "B1");
    let page = e.b.read_page(&id).unwrap().unwrap();
    let r = resolve(&e.b, &id, Some(page), None).unwrap();
    assert!(!r.resolved);
    let s = r.session.expect("new session");
    let paths: Vec<&str> = s.conflicts.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(paths, vec!["title"]);
}

#[test]
fn whole_page_conflict_resolves_with_theirs_or_both() {
    // 페이지 전체 충돌은 병합 검사 실패로만 생긴다. 여기서는 기록을 직접 바꿔 해결 경로만 확인한다
    for (choice, copy_kept) in [(WholePage::Theirs, false), (WholePage::Both, true)] {
        let id = pid(1);
        let e = conflict_on_b(&id);
        let rev = conflict_rev(&e.b.root, &id);
        let mut sync = LocalPages::load(&e.b.root).unwrap();
        sync.set_conflicts(
            &id,
            vec![Conflict {
                path: "page".to_owned(),
                kind: ConflictKind::Page,
            }],
            Some(rev.clone()),
        );
        sync.save().unwrap();
        let r = resolve(&e.b, &id, None, Some(choice)).unwrap();
        assert!(r.resolved);
        let want = if choice == WholePage::Theirs {
            "abXYZef"
        } else {
            "abQQQef"
        };
        assert_eq!(text_of(&e.b.root, &id), want);
        let trashed =
            e.b.read_page(&first::copy_id(&id, &rev)).unwrap().unwrap()["trashedAt"].is_string();
        assert_eq!(trashed, !copy_kept);
    }
}

#[test]
fn legacy_record_without_snapshot_is_rebuilt_on_open() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    clear_snapshot(&e.b.root, &id).unwrap();
    let s = open(&e.b, &id).unwrap().expect("session");
    assert_eq!(
        s.theirs["content"]["content"][0]["content"][0]["text"],
        json!("abXYZef")
    );
    assert!(!s.conflicts.is_empty());
    assert!(read_snapshot(&e.b.root, &id).unwrap().is_some());
}

#[test]
fn theirs_side_names_the_other_device_after_our_merge_is_pushed() {
    // B가 먼저 올리고 A가 병합했다 (충돌은 B 쪽에 남는다): 원격 쪽 이름은 A여야 한다
    let id = pid(1);
    let e = conflict_on_b(&id);
    let s = open(&e.b, &id).unwrap().expect("session");
    assert_eq!(s.ours_side.device_name, "B");
    assert_eq!(s.theirs_side.device_name, "A");
    // 다시 열어도 (B의 병합 rev가 원격 머리가 된 뒤에도) 같다
    set_text(&e.b, &id, "abWWWef");
    let again = open(&e.b, &id).unwrap().expect("session");
    assert_eq!(again.theirs_side.device_name, "A");
}

#[test]
fn sides_carry_times() {
    let id = pid(1);
    let e = conflict_on_b(&id);
    let s = open(&e.b, &id).unwrap().expect("session");
    assert!(s.ours_side.at.is_some(), "ours time");
    assert!(s.theirs_side.at.is_some(), "theirs time");
}

#[test]
fn field_conflicts_come_before_block_conflicts() {
    let id = pid(1);
    let e = env(&[para_page(&id, "abcdef")]);
    set_text(&e.a, &id, "abXYZef");
    edit(&e.a, &id, "A1");
    now(&e.a);
    set_text(&e.b, &id, "abQQQef");
    edit(&e.b, &id, "B1");
    assert!(now(&e.b).conflicts >= 1);
    let s = open(&e.b, &id).unwrap().expect("session");
    let paths: Vec<&str> = s.conflicts.iter().map(|c| c.path.as_str()).collect();
    let title = paths
        .iter()
        .position(|p| *p == "title")
        .expect("title conflict");
    let block = paths
        .iter()
        .position(|p| p.starts_with("block:"))
        .expect("block conflict");
    assert!(title < block, "fields first: {paths:?}");
}

/// 본문 한 글자 구간을 고치고 updatedAt을 주어진 시각으로 쓴다 (시각별 테스트용)
fn set_text_at(ws: &crate::storage::Workspace, id: &str, text: &str, at: &str) {
    let mut p = ws.read_page(id).unwrap().unwrap();
    p["content"]["content"][0]["content"][0]["text"] = json!(text);
    p["updatedAt"] = json!(at);
    ws.write_page(&p).unwrap();
}

#[test]
fn remote_side_time_is_the_other_device_not_ours() {
    // B가 05:10에 올리고, A가 05:12에 고쳐 병합 rev를 올렸다 (충돌은 A에 남는다).
    // 원격 머리가 A의 병합 rev뿐이어도 상대 쪽 시각은 B의 05:10이어야 한다.
    let id = pid(1);
    let e = env(&[para_page(&id, "abcdef")]);
    set_text_at(&e.b, &id, "abQQQef", "2026-12-10T05:10:00Z");
    now(&e.b);
    set_text_at(&e.a, &id, "abXYZef", "2026-12-10T05:12:00Z");
    assert_eq!(now(&e.a).conflicts, 1);
    let s = open(&e.a, &id).unwrap().expect("session");
    assert!(s.remote_refreshed);
    assert_eq!(s.theirs_side.at.as_deref(), Some("2026-12-10T05:10:00Z"));
    assert_eq!(s.theirs["updatedAt"], json!("2026-12-10T05:10:00Z"));
    assert_eq!(s.ours_side.at.as_deref(), Some("2026-12-10T05:12:00Z"));
    // 다시 열어도 같다
    let again = open(&e.a, &id).unwrap().expect("session");
    assert_eq!(
        again.theirs_side.at.as_deref(),
        Some("2026-12-10T05:10:00Z")
    );
}

#[test]
fn conflict_order_is_title_then_props_then_blocks() {
    let id = pid(1);
    let props = |status: &str| json!({"tags": [], "status": status, "assignee": null, "start": null, "due": null, "values": {}});
    let mut base = para_page(&id, "abcdef");
    base["props"] = props("todo");
    let e = env(&[base]);
    // A: 제목·상태·본문을 고친다
    let mut pa = e.a.read_page(&id).unwrap().unwrap();
    pa["title"] = json!("A-title");
    pa["props"] = props("doing");
    pa["content"]["content"][0]["content"][0]["text"] = json!("abXYZef");
    pa["updatedAt"] = json!("2026-12-10T05:12:00Z");
    e.a.write_page(&pa).unwrap();
    now(&e.a);
    // B: 같은 자리를 다르게 고친다
    let mut pb = e.b.read_page(&id).unwrap().unwrap();
    pb["title"] = json!("B-title");
    pb["props"] = props("done");
    pb["content"]["content"][0]["content"][0]["text"] = json!("abQQQef");
    pb["updatedAt"] = json!("2026-12-10T05:13:00Z");
    e.b.write_page(&pb).unwrap();
    let n = now(&e.b).conflicts;
    let s = open(&e.b, &id).unwrap().expect("session");
    assert!(n >= 1, "count {n}");
    let all: Vec<&str> = s.conflicts.iter().map(|c| c.path.as_str()).collect();
    assert!(all.len() >= 3, "paths {all:?}");
    let paths: Vec<&str> = s.conflicts.iter().map(|c| c.path.as_str()).collect();
    let pos = |p: &str| {
        paths
            .iter()
            .position(|x| *x == p)
            .unwrap_or_else(|| panic!("{p} in {paths:?}"))
    };
    let block = paths
        .iter()
        .position(|p| p.starts_with("block:"))
        .expect("block");
    assert!(pos("title") < pos("props.status"), "title first: {paths:?}");
    assert!(
        pos("props.status") < block,
        "props before blocks: {paths:?}"
    );
}

/// 문단 두 개짜리 페이지 (블록 단위 병합 테스트용)
fn two_para(id: &str) -> serde_json::Value {
    let mut p = para_page(id, "abcdef");
    p["content"]["content"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type": "paragraph", "attrs": {"bid": "p2"}, "content": [{"type": "text", "text": "ghi"}]}));
    p
}

#[test]
fn resolve_refuses_stale_page_when_local_file_changed_after_open() {
    // H1: 해결 화면을 연 뒤 바깥에서 제목을 고치면, 오래된 페이지로 덮어쓰지 않는다
    let id = pid(1);
    let e = conflict_on_b(&id);
    let s = open(&e.b, &id).unwrap().expect("session");
    let stale = s.merged.clone();
    edit(&e.b, &id, "바깥 수정");
    let r = resolve(&e.b, &id, Some(stale), None).unwrap();
    assert!(!r.resolved, "바뀐 로컬 파일을 덮어쓰면 안 된다");
    assert!(r.local_changed);
    assert!(r.session.is_some());
    assert_eq!(title(&e.b.root, &id).as_deref(), Some("바깥 수정"));
    assert_eq!(conflict_count(&e.b.root, &id), 1, "충돌 기록은 남는다");
}

#[test]
fn ours_pick_then_remote_edit_on_other_block_and_title_merges() {
    // H2: 「이 기기」를 고른 뒤 원격이 다른 블록과 제목을 고쳤다면 둘 다 남는다
    let id = pid(1);
    let e = env(&[two_para(&id)]);
    set_text(&e.a, &id, "abXYZef");
    now(&e.a);
    set_text(&e.b, &id, "abQQQef");
    assert_eq!(now(&e.b).conflicts, 1);
    let s = open(&e.b, &id).unwrap().expect("session");
    // 이 기기 선택 = 현재 파일(= M의 값)을 그대로 저장
    let page = s.ours.clone();
    // 원격(다른 기기)이 M을 받아 다른 블록과 제목을 고쳐 올린다
    now(&e.a);
    let mut pa = e.a.read_page(&id).unwrap().unwrap();
    pa["content"]["content"][1]["content"][0]["text"] = json!("GHI");
    pa["title"] = json!("T2");
    pa["updatedAt"] = json!("2026-12-10T00:00:00Z");
    e.a.write_page(&pa).unwrap();
    now(&e.a);
    let r = resolve(&e.b, &id, Some(page), None).unwrap();
    assert!(
        r.resolved,
        "새 충돌이 없어야 한다: {:?}",
        r.session.map(|s| s.conflicts.len())
    );
    let got = e.b.read_page(&id).unwrap().unwrap();
    assert_eq!(
        got["content"]["content"][0]["content"][0]["text"],
        json!("abQQQef")
    );
    assert_eq!(
        got["content"]["content"][1]["content"][0]["text"],
        json!("GHI")
    );
    assert_eq!(got["title"], json!("T2"));
}

#[test]
fn fork_head_from_older_rev_is_a_conflict_not_a_silent_overwrite() {
    // H3: 다른 기기 C가 M과 갈라진 옛 rev(R0)에서 올린 head H. 이 기기가 고른 값을 H가 조용히 덮으면 안 된다
    let id = pid(1);
    let e = env(&[two_para(&id)]);
    let r0 = base_of(&e.a.root, &id);
    set_text(&e.a, &id, "abXYZef");
    now(&e.a);
    set_text(&e.b, &id, "abQQQef");
    assert_eq!(now(&e.b).conflicts, 1);
    // 세 번째 기기 C: 옛 rev(R0)를 기준으로 p1을 ZZZ로 고쳐 올린다
    let remote_path =
        std::path::PathBuf::from(super::state::read(&e.b.root).unwrap().unwrap().remote_path);
    let c_root = e._tmp.path().join("c");
    let c = Workspace::open(c_root.clone()).unwrap();
    let ws_id = super::state::read(&e.b.root).unwrap().unwrap().workspace_id;
    let ws_id = Some(ws_id);
    connect_with(&c_root, &remote_path, "C", ws_id.as_deref()).unwrap();
    let st_c = super::state::read(&c.root).unwrap().unwrap();
    let mut h = two_para(&id);
    h["content"]["content"][0]["content"][0]["text"] = json!("abZZZef");
    super::cycle::publish(
        &e.ws_dir,
        &c.root,
        &st_c,
        0,
        vec![super::cycle::Upload {
            id: id.clone(),
            hash: super::pages::content_hash(&h),
            page: h,
            parents: vec![r0],
            tombstone: false,
            rev: Some(format!("{}-fork01", pid(77))),
            interim: false,
        }],
    )
    .unwrap();
    let s = open(&e.b, &id).unwrap().expect("session");
    let r = resolve(&e.b, &id, Some(s.ours.clone()), None).unwrap();
    let got = e.b.read_page(&id).unwrap().unwrap();
    let p1 = got["content"]["content"][0]["content"][0]["text"].clone();
    assert!(
        !(r.resolved && p1 != json!("abQQQef")),
        "C의 값이 이 기기 선택을 조용히 덮었다: p1={p1}"
    );
    assert!(!r.resolved, "갈라진 두 변경은 충돌로 남아야 한다: p1={p1}");
}
