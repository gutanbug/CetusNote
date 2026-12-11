use super::*;

const A: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAA";
const B: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBB";
const C: &str = "CCCCCCCCCCCCCCCCCCCCCCCCCC";
const P1: &str = "0000000000000000000000001A";
const P2: &str = "0000000000000000000000002B";
const P3: &str = "0000000000000000000000003C";
const Q1: &str = "0000000000000000000000004D";

fn ent(value: Value, clock: u64, dev: &str) -> MetaEntry {
    MetaEntry {
        value,
        clock,
        device_id: dev.to_owned(),
    }
}

fn item(key: &str, value: Value, clock: u64, dev: &str) -> MetaItem {
    MetaItem {
        key: key.to_owned(),
        entry: ent(value, clock, dev),
    }
}

#[test]
fn lww_higher_clock_wins_and_device_breaks_ties() {
    let got = latest(vec![
        item("name", json!("old"), 1, B),
        item("name", json!("new"), 3, A),
        item("name", json!("tie-low"), 3, A),
        item("name", json!("tie-high"), 3, C),
    ]);
    assert_eq!(got["name"].value, json!("tie-high"));
    assert_eq!(got["name"].clock, 3);
}

#[test]
fn remote_newer_is_applied_and_local_edit_pushes_after_it() {
    let base = BTreeMap::from([("name".to_owned(), ent(json!("a"), 1, A))]);
    let remote = BTreeMap::from([("name".to_owned(), ent(json!("b"), 4, B))]);
    // 이 기기는 안 바꿨다 → 원격 값을 받는다
    let local = BTreeMap::from([("name".to_owned(), json!("a"))]);
    let r = reconcile(&local, &base, &remote, C, 1, false);
    assert_eq!(r.keys["name"], json!("b"));
    assert!(r.pushes.is_empty());
    assert_eq!(r.base["name"].clock, 4);

    // 이 기기도 바꿨다 → 이 기기 값을 max(본 clock)+1로 올린다
    let local = BTreeMap::from([("name".to_owned(), json!("c"))]);
    let r = reconcile(&local, &base, &remote, C, 1, false);
    assert_eq!(r.pushes, vec![("name".to_owned(), json!("c"), 5)]);
    assert_eq!(r.clock, 5);
    assert_eq!(r.base["name"].device_id, C);
}

#[test]
fn order_three_way_merges_both_sides_changes() {
    // 기준 [P1,P2] → 이 기기 [P2,P1] (순서 바꿈), 원격 [P1,P2,P3] (끝에 추가)
    let base = BTreeMap::from([("order:root".to_owned(), ent(json!([P1, P2]), 1, A))]);
    let remote = BTreeMap::from([("order:root".to_owned(), ent(json!([P1, P2, P3]), 2, B))]);
    let local = BTreeMap::from([("order:root".to_owned(), json!([P2, P1]))]);
    // 이 기기 deviceId(A)가 작으므로 이 기기 순서를 따른다
    let r = reconcile(&local, &base, &remote, A, 1, false);
    assert_eq!(r.keys["order:root"], json!([P2, P3, P1]));
    assert_eq!(r.pushes.len(), 1);
    assert_eq!(r.pushes[0].1, json!([P2, P3, P1]));
}

#[test]
fn order_only_local_changed_pushes_local_list() {
    let base = BTreeMap::from([("order:root".to_owned(), ent(json!([P1, P2]), 1, A))]);
    let local = BTreeMap::from([("order:root".to_owned(), json!([P2, P1]))]);
    let r = reconcile(&local, &base, &BTreeMap::new(), B, 1, false);
    assert_eq!(
        r.pushes,
        vec![("order:root".to_owned(), json!([P2, P1]), 2)]
    );
}

#[test]
fn quick_note_edit_beats_remote_delete_and_plain_delete_sticks() {
    let key = format!("quick:{Q1}");
    let base = BTreeMap::from([(
        key.clone(),
        ent(json!({"text": "x", "createdAt": "t"}), 2, A),
    )]);
    // 원격이 지웠고 이 기기는 안 바꿨다 → 지운다
    let remote = BTreeMap::from([(key.clone(), ent(tombstone(), 5, B))]);
    let local = BTreeMap::from([(key.clone(), json!({"text": "x", "createdAt": "t"}))]);
    let r = reconcile(&local, &base, &remote, C, 1, false);
    assert_eq!(r.keys[&key], tombstone());
    assert!(r.pushes.is_empty());

    // 이 기기가 고쳤다 → 고친 값이 이긴다 (clock은 원격 삭제 뒤)
    let local = BTreeMap::from([(key.clone(), json!({"text": "edit", "createdAt": "t"}))]);
    let r = reconcile(&local, &base, &remote, C, 1, false);
    assert_eq!(r.keys[&key]["text"], json!("edit"));
    assert_eq!(r.pushes[0].2, 6);
}

#[test]
fn reminder_delete_on_remote_removes_it_from_files() {
    let key = format!("reminder:{Q1}");
    let rem = json!({"id": Q1, "text": "할 일"});
    let base = BTreeMap::from([(key.clone(), ent(rem.clone(), 1, A))]);
    let remote = BTreeMap::from([(key.clone(), ent(tombstone(), 3, B))]);
    let local = BTreeMap::from([(key.clone(), rem.clone())]);
    let r = reconcile(&local, &base, &remote, C, 1, false);
    let (ws, reminders) = apply_local(
        &json!({}),
        &json!({"schemaVersion": 1, "reminders": [rem]}),
        &r.keys,
    );
    assert_eq!(reminders["reminders"], json!([]));
    assert_eq!(ws["quickNotes"], json!([]));
}

#[test]
fn first_connect_unions_sets_and_takes_remote_singles() {
    let fav_x = format!("fav:{P1}");
    let fav_y = format!("fav:{P2}");
    let local = BTreeMap::from([
        (fav_x.clone(), json!(true)),
        ("name".to_owned(), json!("로컬 이름")),
        (
            format!("quick:{Q1}"),
            json!({"text": "로컬 메모", "createdAt": "t"}),
        ),
    ]);
    let remote = BTreeMap::from([
        (fav_y.clone(), ent(json!(true), 2, B)),
        ("name".to_owned(), ent(json!("원격 이름"), 3, B)),
        ("templatesSeeded".to_owned(), ent(json!(true), 1, B)),
    ]);
    let r = reconcile(&local, &BTreeMap::new(), &remote, A, 0, true);
    assert_eq!(r.keys[&fav_x], json!(true));
    assert_eq!(r.keys[&fav_y], json!(true));
    assert_eq!(r.keys["name"], json!("원격 이름"));
    assert_eq!(r.keys["templatesSeeded"], json!(true));
    // 로컬에만 있던 빠른 메모와 즐겨찾기는 올린다
    let pushed: Vec<&str> = r.pushes.iter().map(|p| p.0.as_str()).collect();
    assert!(pushed.contains(&fav_x.as_str()));
    assert!(pushed.contains(&format!("quick:{Q1}").as_str()));
    assert!(!pushed.contains(&fav_y.as_str()));
}

#[test]
fn first_connect_remote_tombstone_removes_local_item() {
    let key = format!("quick:{Q1}");
    let local = BTreeMap::from([(key.clone(), json!({"text": "지운 메모", "createdAt": "t"}))]);
    let remote = BTreeMap::from([(key.clone(), ent(tombstone(), 4, B))]);
    let r = reconcile(&local, &BTreeMap::new(), &remote, A, 0, true);
    assert_eq!(r.keys[&key], tombstone());
    assert!(r.pushes.is_empty());
}

#[test]
fn invalid_meta_entries_are_rejected() {
    assert!(valid_entry("name", &json!("노트"), 1));
    assert!(!valid_entry("name", &json!("노트"), 0), "clock 0");
    assert!(!valid_entry("unknown", &json!(1), 1), "unknown key");
    assert!(!valid_entry("fav:../etc", &json!(true), 1), "path-like id");
    assert!(!valid_entry("tag:", &json!("#fff"), 1), "empty tag name");
    assert!(!valid_entry("fav:".to_owned().as_str(), &json!(true), 1));
    assert!(
        !valid_entry(&format!("fav:{P1}"), &json!("yes"), 1),
        "fav must be bool"
    );
    assert!(!valid_entry("templatesSeeded", &json!("yes"), 1));
    assert!(!valid_entry(&format!("order:{P1}"), &json!(["../x"]), 1));
    assert!(!valid_entry(
        &format!("quick:{Q1}"),
        &json!({"text": " ", "createdAt": "t"}),
        1
    ));
    assert!(
        !valid_entry(&format!("reminder:{Q1}"), &json!({"id": P1}), 1),
        "id mismatch"
    );
    let big = json!("x".repeat(VALUE_CAP + 1));
    assert!(!valid_entry("name", &big, 1), "over size cap");
    assert!(valid_entry(&format!("fav:{P1}"), &tombstone(), 1));
}

#[test]
fn local_keys_and_apply_keep_order_and_unknown_fields() {
    let ws = json!({
        "schemaVersion": 1,
        "name": "노트",
        "favorites": [P2, P1],
        "tags": {"work": "red"},
        "order": {"root": [P1, P2]},
        "quickNotes": [{"id": Q1, "text": "메모", "createdAt": "t"}],
        "futureField": 42
    });
    let rem = json!({"schemaVersion": 1, "reminders": []});
    let keys = local_keys(&ws, &rem);
    let (ws2, _) = apply_local(&ws, &rem, &keys);
    assert_eq!(ws2["favorites"], json!([P2, P1]));
    assert_eq!(ws2["quickNotes"][0]["id"], json!(Q1));
    assert_eq!(ws2["futureField"], json!(42));
    assert_eq!(ws2["tags"]["work"], json!("red"));
}

/// 기기 시뮬레이션: 파일 대신 키 목록을 들고, 일지는 모든 기기가 공유하는 목록이다
struct Dev {
    id: &'static str,
    local: BTreeMap<String, Value>,
    base: BTreeMap<String, MetaEntry>,
    clock: u64,
}

fn round(dev: &mut Dev, log: &mut Vec<MetaItem>) {
    let remote = latest(log.iter().filter(|i| i.entry.device_id != dev.id).cloned());
    let r = reconcile(&dev.local, &dev.base, &remote, dev.id, dev.clock, false);
    for (key, value, clock) in &r.pushes {
        log.push(MetaItem {
            key: key.clone(),
            entry: ent(value.clone(), *clock, dev.id),
        });
    }
    dev.local = r.keys;
    dev.base = r.base;
    dev.clock = r.clock;
}

#[test]
fn three_devices_converge_on_meta() {
    let mut log: Vec<MetaItem> = Vec::new();
    let mut devs = vec![
        Dev {
            id: A,
            local: BTreeMap::from([("name".to_owned(), json!("a"))]),
            base: BTreeMap::new(),
            clock: 0,
        },
        Dev {
            id: B,
            local: BTreeMap::from([
                ("name".to_owned(), json!("b")),
                (format!("fav:{P1}"), json!(true)),
            ]),
            base: BTreeMap::new(),
            clock: 0,
        },
        Dev {
            id: C,
            local: BTreeMap::from([
                ("order:root".to_owned(), json!([P1, P2])),
                (
                    format!("quick:{Q1}"),
                    json!({"text": "c", "createdAt": "t"}),
                ),
            ]),
            base: BTreeMap::new(),
            clock: 0,
        },
    ];
    for _ in 0..3 {
        for d in devs.iter_mut() {
            round(d, &mut log);
        }
    }
    // 한 기기가 바꾸고 다른 기기가 지운다
    devs[0].local.insert(format!("fav:{P2}"), json!(true));
    devs[1].local.remove(&format!("quick:{Q1}"));
    for _ in 0..3 {
        for d in devs.iter_mut() {
            round(d, &mut log);
        }
    }
    assert_eq!(devs[0].local, devs[1].local);
    assert_eq!(devs[1].local, devs[2].local);
    assert_eq!(devs[0].local["name"], json!("b"));
    assert_eq!(devs[0].local[&format!("fav:{P2}")], json!(true));
    assert_eq!(devs[0].local[&format!("quick:{Q1}")], tombstone());
}
