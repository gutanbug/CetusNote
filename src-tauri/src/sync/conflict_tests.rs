//! 충돌 해결 테스트 (SYNC-07). 기기 두 대와 원격 폴더는 cycle.rs 테스트의 `env` 헬퍼를 쓴다.

use super::conflict::{Pick, WholePage, clear_snapshot, open, read_snapshot, resolve, save_picks};
use super::cycle::tests::{Env, base_of, edit, env, now, para_page, pid, set_text, text_of};
use super::first;
use super::merge::{Conflict, ConflictKind};
use super::pages::LocalPages;
use super::remote;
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
