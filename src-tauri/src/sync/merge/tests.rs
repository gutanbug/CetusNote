use super::text::diff3;
use super::*;
use serde_json::json;

const ID: &str = "01JDXXXXXXXXXXXXXXXXXXXXXX";

fn para(bid: &str, text: &str) -> Value {
    json!({"type": "paragraph", "attrs": {"bid": bid}, "content": [{"type": "text", "text": text}]})
}

fn li(bid: &str, children: Vec<Value>) -> Value {
    json!({"type": "listItem", "attrs": {"bid": bid}, "content": children})
}

fn bl(bid: &str, items: Vec<Value>) -> Value {
    json!({"type": "bulletList", "attrs": {"bid": bid}, "content": items})
}

fn cell(cbid: &str, pbid: &str, text: &str) -> Value {
    json!({"type": "tableCell", "attrs": {"bid": cbid}, "content": [para(pbid, text)]})
}

fn row(bid: &str, cells: Vec<Value>) -> Value {
    json!({"type": "tableRow", "attrs": {"bid": bid}, "content": cells})
}

fn table(bid: &str, rows: Vec<Value>) -> Value {
    json!({"type": "table", "attrs": {"bid": bid}, "content": rows})
}

fn page(children: Vec<Value>) -> Value {
    json!({
        "id": ID, "kind": "page", "parentId": null, "title": "t", "icon": null, "cover": null,
        "createdAt": "2026-12-01T00:00:00Z", "updatedAt": "2026-12-01T00:00:00Z", "trashedAt": null,
        "template": null, "schemaVersion": 11,
        "props": {"tags": ["a"], "status": "todo", "values": {"f1": 1}},
        "collection": null, "layout": {"width": "default"},
        "content": {"type": "doc", "content": children}
    })
}

/// base에서 x(deviceId dev-b)와 y(dev-a)를 병합한다. 충돌이 없으면 인자 순서를 바꾼 결과도 같아야 한다.
fn merge_both(base: &Value, x: &Value, y: &Value) -> MergeOutput {
    let r1 = merge_page(
        base,
        Side {
            page: x,
            device: "dev-b",
        },
        Side {
            page: y,
            device: "dev-a",
        },
    )
    .expect("병합 결과가 검사를 통과해야 한다");
    let r2 = merge_page(
        base,
        Side {
            page: y,
            device: "dev-a",
        },
        Side {
            page: x,
            device: "dev-b",
        },
    )
    .expect("병합 결과가 검사를 통과해야 한다");
    if r1.conflicts.is_empty() {
        assert_eq!(r1.page, r2.page, "충돌이 없으면 인자 순서와 무관해야 한다");
    }
    r1
}

fn top_bids(p: &Value) -> Vec<String> {
    p["content"]["content"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["attrs"]["bid"].as_str().unwrap().to_owned())
        .collect()
}

fn conflict(path: &str, kind: ConflictKind) -> Conflict {
    Conflict {
        path: path.to_owned(),
        kind,
    }
}

#[test]
fn field_one_side_edit_wins() {
    let b = page(vec![para("ub100000", "hello")]);
    let mut x = b.clone();
    x["title"] = json!("X");
    let r = merge_both(&b, &x, &b);
    assert_eq!(r.page["title"], "X");
    assert!(r.conflicts.is_empty());
}

#[test]
fn field_same_edit_no_conflict() {
    let b = page(vec![para("ub100000", "hello")]);
    let mut x = b.clone();
    x["title"] = json!("Z");
    let r = merge_both(&b, &x, &x.clone());
    assert_eq!(r.page["title"], "Z");
    assert!(r.conflicts.is_empty());
}

#[test]
fn field_both_edit_conflicts_ours() {
    let b = page(vec![para("ub100000", "hello")]);
    let mut x = b.clone();
    x["title"] = json!("X");
    let mut y = b.clone();
    y["title"] = json!("Y");
    let r = merge_both(&b, &x, &y);
    assert_eq!(r.page["title"], "X", "충돌은 ours(x) 값");
    assert_eq!(r.conflicts, vec![conflict("title", ConflictKind::Field)]);
}

#[test]
fn trashed_edit_wins_over_trash() {
    let b = page(vec![para("ub100000", "hello")]);
    let mut x = b.clone();
    x["trashedAt"] = json!("2026-12-05T00:00:00Z");
    let mut y = b.clone();
    y["title"] = json!("Y");
    let r = merge_both(&b, &x, &y);
    assert!(
        r.page["trashedAt"].is_null(),
        "다른 쪽이 고쳤으면 휴지통 표시는 풀린다"
    );
    assert_eq!(r.page["title"], "Y");
}

#[test]
fn trashed_alone_applies() {
    let b = page(vec![para("ub100000", "hello")]);
    let mut x = b.clone();
    x["trashedAt"] = json!("2026-12-05T00:00:00Z");
    let r = merge_both(&b, &x, &b);
    assert_eq!(r.page["trashedAt"], "2026-12-05T00:00:00Z");
}

#[test]
fn both_trashed_takes_later_without_conflict() {
    let b = page(vec![para("ub100000", "hello")]);
    let mut x = b.clone();
    x["trashedAt"] = json!("2026-12-05T00:00:00Z");
    let mut y = b.clone();
    y["trashedAt"] = json!("2026-12-06T00:00:00Z");
    let r = merge_both(&b, &x, &y);
    assert_eq!(r.page["trashedAt"], "2026-12-06T00:00:00Z");
    assert!(r.conflicts.is_empty());
}

#[test]
fn updated_at_takes_larger() {
    let b = page(vec![]);
    let mut x = b.clone();
    x["updatedAt"] = json!("2026-12-06T00:00:00Z");
    let mut y = b.clone();
    y["updatedAt"] = json!("2026-12-07T00:00:00Z");
    let r = merge_both(&b, &x, &y);
    assert_eq!(r.page["updatedAt"], "2026-12-07T00:00:00Z");
}

#[test]
fn props_key_one_side_and_conflict() {
    let b = page(vec![]);
    let mut x = b.clone();
    x["props"]["status"] = json!("done");
    let r = merge_both(&b, &x, &b);
    assert_eq!(r.page["props"]["status"], "done");
    assert!(r.conflicts.is_empty());

    let mut y = b.clone();
    y["props"]["status"] = json!("wip");
    let r = merge_both(&b, &x, &y);
    assert_eq!(r.page["props"]["status"], "done");
    assert_eq!(
        r.conflicts,
        vec![conflict("props.status", ConflictKind::Field)]
    );
}

#[test]
fn props_values_delete_vs_edit_conflicts_ours() {
    let b = page(vec![]);
    let mut x = b.clone();
    x["props"]["values"] = json!({});
    let mut y = b.clone();
    y["props"]["values"] = json!({"f1": 2});
    let r = merge_both(&b, &x, &y);
    assert_eq!(
        r.page["props"]["values"],
        json!({}),
        "지운 쪽이 ours라 지움이 남는다"
    );
    assert_eq!(
        r.conflicts,
        vec![conflict("props.values.f1", ConflictKind::Field)]
    );
}

#[test]
fn props_tags_set_merge_and_order() {
    let b = page(vec![]);
    let mut x = b.clone();
    x["props"]["tags"] = json!(["a", "b"]);
    let mut y = b.clone();
    y["props"]["tags"] = json!(["c"]);
    let r = merge_both(&b, &x, &y);
    // a는 y가 지웠으므로 빠지고, dev-a(y) 쪽 목록이 먼저 온다
    assert_eq!(r.page["props"]["tags"], json!(["c", "b"]));
    assert!(r.conflicts.is_empty());
}

fn fld(id: &str) -> Value {
    json!({"id": id, "name": id, "type": "text"})
}

fn coll(fields: Vec<Value>) -> Value {
    json!({"view": "grid", "sort": null, "filters": [], "fields": fields})
}

#[test]
fn collection_fields_union() {
    let mut b = page(vec![]);
    b["collection"] = coll(vec![fld("f1")]);
    let mut x = b.clone();
    x["collection"] = coll(vec![fld("f1"), fld("f2")]);
    let mut y = b.clone();
    y["collection"] = coll(vec![fld("f1"), fld("f3")]);
    let r = merge_both(&b, &x, &y);
    let ids: Vec<&str> = r.page["collection"]["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["f1", "f3", "f2"]);
    assert!(r.conflicts.is_empty());
}

#[test]
fn collection_null_to_object_one_side() {
    let b = page(vec![]);
    let mut x = b.clone();
    x["collection"] = coll(vec![]);
    let r = merge_both(&b, &x, &b);
    assert_eq!(r.page["collection"], coll(vec![]));
}

#[test]
fn collection_null_vs_object_conflict_ours() {
    let mut b = page(vec![]);
    b["collection"] = coll(vec![]);
    let mut x = b.clone();
    x["collection"] = Value::Null;
    let mut y = b.clone();
    y["collection"] = json!({"view": "board", "sort": null, "filters": [], "fields": []});
    let r = merge_both(&b, &x, &y);
    assert!(r.page["collection"].is_null());
    assert_eq!(
        r.conflicts,
        vec![conflict("collection", ConflictKind::Field)]
    );
}

#[test]
fn block_one_side_text_edit() {
    let b = page(vec![para("ub100000", "hello")]);
    let x = page(vec![para("ub100000", "hello!")]);
    let r = merge_both(&b, &x, &b);
    assert_eq!(
        r.page["content"]["content"][0]["content"][0]["text"],
        "hello!"
    );
    assert!(r.conflicts.is_empty());
}

#[test]
fn block_same_edit_no_conflict() {
    let b = page(vec![para("ub100000", "hello")]);
    let x = page(vec![para("ub100000", "hi")]);
    let r = merge_both(&b, &x, &x.clone());
    assert_eq!(r.page["content"]["content"][0]["content"][0]["text"], "hi");
    assert!(r.conflicts.is_empty());
}

#[test]
fn block_same_spot_conflict_ours() {
    let b = page(vec![para("ub100000", "abc")]);
    let x = page(vec![para("ub100000", "aXc")]);
    let y = page(vec![para("ub100000", "aYc")]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(r.page["content"]["content"][0]["content"][0]["text"], "aXc");
    assert_eq!(
        r.conflicts,
        vec![conflict("block:ub100000", ConflictKind::Block)]
    );
}

#[test]
fn text_disjoint_edits_with_bold_merge() {
    let b = page(vec![para("ub100000", "abcdef")]);
    let x = page(vec![json!({
        "type": "paragraph", "attrs": {"bid": "ub100000"},
        "content": [
            {"type": "text", "text": "ab", "marks": [{"type": "bold"}]},
            {"type": "text", "text": "cdef"}
        ]
    })]);
    let y = page(vec![para("ub100000", "abcdXef")]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(
        r.page["content"]["content"][0]["content"],
        json!([
            {"type": "text", "text": "ab", "marks": [{"type": "bold"}]},
            {"type": "text", "text": "cdXef"}
        ])
    );
    assert!(r.conflicts.is_empty());
}

#[test]
fn text_too_big_block_falls_back_to_ours() {
    let b = page(vec![para("ub100000", &"a".repeat(2001))]);
    let x = page(vec![para("ub100000", &"b".repeat(2001))]);
    let y = page(vec![para("ub100000", &"c".repeat(2001))]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(
        r.page["content"]["content"][0]["content"][0]["text"],
        "b".repeat(2001).as_str()
    );
    assert_eq!(
        r.conflicts,
        vec![conflict("block:ub100000", ConflictKind::Block)]
    );
}

fn code(bid: &str, text: &str) -> Value {
    json!({"type": "codeBlock", "attrs": {"bid": bid}, "content": [{"type": "text", "text": text}]})
}

#[test]
fn code_lines_merge() {
    let b = page(vec![code("uc100000", "l1\nl2\nl3")]);
    let x = page(vec![code("uc100000", "L1\nl2\nl3")]);
    let y = page(vec![code("uc100000", "l1\nl2\nL3")]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(
        r.page["content"]["content"][0]["content"][0]["text"],
        "L1\nl2\nL3"
    );
    assert!(r.conflicts.is_empty());
}

#[test]
fn code_same_line_conflict() {
    let b = page(vec![code("uc100000", "l1\nl2\nl3")]);
    let x = page(vec![code("uc100000", "l1\nX2\nl3")]);
    let y = page(vec![code("uc100000", "l1\nY2\nl3")]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(
        r.page["content"]["content"][0]["content"][0]["text"],
        "l1\nX2\nl3"
    );
    assert_eq!(
        r.conflicts,
        vec![conflict("block:uc100000", ConflictKind::Block)]
    );
}

#[test]
fn atom_attrs_merge_by_key() {
    let img = |src: &str, align: &str| json!({"type": "image", "attrs": {"bid": "ui100000", "src": src, "align": align}});
    let b = page(vec![img("a.png", "left")]);
    let x = page(vec![img("a.png", "center")]);
    let y = page(vec![img("b.png", "left")]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(
        r.page["content"]["content"][0]["attrs"],
        json!({"bid": "ui100000", "src": "b.png", "align": "center"})
    );
    assert!(r.conflicts.is_empty());
}

#[test]
fn delete_edit_keeps_changed_side() {
    let b = page(vec![para("ub100000", "one"), para("ub200000", "two")]);
    let x = page(vec![para("ub100000", "one")]);
    let y = page(vec![para("ub100000", "one"), para("ub200000", "TWO")]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(top_bids(&r.page), vec!["ub100000", "ub200000"]);
    assert_eq!(r.page["content"]["content"][1]["content"][0]["text"], "TWO");
    assert_eq!(
        r.conflicts,
        vec![conflict("block:ub200000", ConflictKind::DeleteEdit)]
    );
}

#[test]
fn delete_without_edit_removes() {
    let b = page(vec![para("ub100000", "one"), para("ub200000", "two")]);
    let x = page(vec![para("ub100000", "one")]);
    let r = merge_both(&b, &x, &b);
    assert_eq!(top_bids(&r.page), vec!["ub100000"]);
    assert!(r.conflicts.is_empty());
}

#[test]
fn same_spot_insert_follows_device_order() {
    let b = page(vec![para("ub100000", "one")]);
    let x = page(vec![para("ub100000", "one"), para("ux100000", "x")]);
    let y = page(vec![para("ub100000", "one"), para("uy100000", "y")]);
    let r = merge_both(&b, &x, &y);
    // dev-a(y) 쪽 묶음이 먼저
    assert_eq!(top_bids(&r.page), vec!["ub100000", "uy100000", "ux100000"]);
    assert!(r.conflicts.is_empty());
}

#[test]
fn order_move_follows_smaller_device() {
    let b = page(vec![
        para("ub100000", "1"),
        para("ub200000", "2"),
        para("ub300000", "3"),
    ]);
    let x = page(vec![
        para("ub300000", "3"),
        para("ub100000", "1"),
        para("ub200000", "2"),
    ]);
    let y = page(vec![
        para("ub200000", "2"),
        para("ub300000", "3"),
        para("ub100000", "1"),
    ]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(top_bids(&r.page), vec!["ub200000", "ub300000", "ub100000"]);
    assert!(r.conflicts.is_empty());
}

#[test]
fn container_items_merge() {
    let b = page(vec![bl(
        "ubul00000",
        vec![
            li("ul100000", vec![para("up100000", "one")]),
            li("ul200000", vec![para("up200000", "two")]),
        ],
    )]);
    let x = page(vec![bl(
        "ubul00000",
        vec![
            li("ul100000", vec![para("up100000", "ONE")]),
            li("ul200000", vec![para("up200000", "two")]),
        ],
    )]);
    let y = page(vec![bl(
        "ubul00000",
        vec![
            li("ul100000", vec![para("up100000", "one")]),
            li("ul200000", vec![para("up200000", "two")]),
            li("ul300000", vec![para("up300000", "three")]),
        ],
    )]);
    let r = merge_both(&b, &x, &y);
    let items = r.page["content"]["content"][0]["content"]
        .as_array()
        .unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items[0]["content"][0]["content"][0]["text"], "ONE");
    assert_eq!(items[2]["content"][0]["content"][0]["text"], "three");
    assert!(r.conflicts.is_empty());
}

#[test]
fn table_cells_in_different_rows_merge() {
    let t = |a: &str, d: &str| {
        page(vec![table(
            "ut100000",
            vec![
                row(
                    "ur100000",
                    vec![
                        cell("uc1100000", "up1100000", a),
                        cell("uc1200000", "up1200000", "b"),
                    ],
                ),
                row(
                    "ur200000",
                    vec![
                        cell("uc2100000", "up2100000", "c"),
                        cell("uc2200000", "up2200000", d),
                    ],
                ),
            ],
        )])
    };
    let b = t("a", "d");
    let x = t("A", "d");
    let y = t("a", "D");
    let r = merge_both(&b, &x, &y);
    let rows = &r.page["content"]["content"][0]["content"];
    assert_eq!(
        rows[0]["content"][0]["content"][0]["content"][0]["text"],
        "A"
    );
    assert_eq!(
        rows[1]["content"][1]["content"][0]["content"][0]["text"],
        "D"
    );
    assert!(r.conflicts.is_empty());
}

#[test]
fn indent_move_with_text_edit_merges() {
    let b = page(vec![
        bl(
            "ubul00000",
            vec![li("ului100000", vec![para("up100000", "one")])],
        ),
        para("up200000", "two"),
    ]);
    // x: P2를 목록 항목 안으로 들여썼다
    let x = page(vec![bl(
        "ubul00000",
        vec![li(
            "ului100000",
            vec![para("up100000", "one"), para("up200000", "two")],
        )],
    )]);
    // y: P2 글을 고쳤다
    let y = page(vec![
        bl(
            "ubul00000",
            vec![li("ului100000", vec![para("up100000", "one")])],
        ),
        para("up200000", "TWO"),
    ]);
    let r = merge_both(&b, &x, &y);
    assert_eq!(top_bids(&r.page), vec!["ubul00000"]);
    let kids = r.page["content"]["content"][0]["content"][0]["content"]
        .as_array()
        .unwrap();
    assert_eq!(kids.len(), 2);
    assert_eq!(kids[1]["attrs"]["bid"], "up200000");
    assert_eq!(kids[1]["content"][0]["text"], "TWO");
    assert!(r.conflicts.is_empty());
}

#[test]
fn empty_base_merges_new_blocks() {
    let x = page(vec![para("ua00000", "a")]);
    let y = page(vec![para("ub00000", "b")]);
    let b = empty_like(&x);
    let r = merge_both(&b, &x, &y);
    let mut bids = top_bids(&r.page);
    bids.sort();
    assert_eq!(bids, vec!["ua00000", "ub00000"]);
    assert!(r.conflicts.is_empty());
}

#[test]
fn fails_without_schema_version() {
    let mut b = page(vec![]);
    b.as_object_mut().unwrap().remove("schemaVersion");
    let mut x = b.clone();
    x["title"] = json!("X");
    assert!(
        merge_page(
            &b,
            Side {
                page: &x,
                device: "dev-b"
            },
            Side {
                page: &b,
                device: "dev-a"
            },
        )
        .is_none()
    );
}

#[test]
fn duplicate_bid_is_renumbered() {
    let b = page(vec![para("ub100000", "one")]);
    let x = page(vec![para("ub100000", "a"), para("ub100000", "b")]);
    assert!(
        merge_page(
            &b,
            Side {
                page: &x,
                device: "dev-b"
            },
            Side {
                page: &b,
                device: "dev-a"
            },
        )
        .is_some()
    );
}

#[test]
fn diff3_resolves_chunks() {
    assert_eq!(
        diff3(&[1, 2, 3], &[1, 2, 3, 4], &[0, 1, 2, 3]),
        Some((vec![0, 1, 2, 3, 4], 0))
    );
    assert_eq!(diff3(&[1], &[2], &[3]), Some((vec![2], 1)));
}

#[test]
fn bidless_leaf_block_is_filled_and_merges() {
    // bid 없는 가로줄도 블록이다: 프론트와 같은 규칙으로 id를 채워 병합한다
    let base = page(vec![para("p100000", "a")]);
    let ours = page(vec![
        para("p100000", "ab"),
        json!({"type": "horizontalRule"}),
    ]);
    let theirs = base.clone();
    let r = merge_page(
        &base,
        Side {
            page: &ours,
            device: "dev-a",
        },
        Side {
            page: &theirs,
            device: "dev-b",
        },
    );
    assert!(r.is_some_and(|m| m.conflicts.is_empty()));
}

#[test]
fn bidless_container_child_is_filled() {
    // bid 없는 목록 항목도 id를 채운 뒤 병합한다
    let bare = json!({"type": "listItem", "content": [para("p100000", "글")]});
    let base = page(vec![bl(
        "l100000",
        vec![li("i100000", vec![para("p200000", "x")])],
    )]);
    let ours = page(vec![bl("l100000", vec![bare.clone()])]);
    let theirs = base.clone();
    let r = merge_page(
        &base,
        Side {
            page: &ours,
            device: "dev-a",
        },
        Side {
            page: &theirs,
            device: "dev-b",
        },
    );
    assert!(r.is_some_and(|m| m.conflicts.is_empty()));
}

// ---- bid 없는 페이지(MCP 서버·옛 페이지): 프론트 ensureBlockIds와 같은 규칙으로 채운 뒤 병합 ----

fn plain(text: &str) -> Value {
    json!({"type": "paragraph", "content": [{"type": "text", "text": text}]})
}

fn li_plain(text: &str) -> Value {
    json!({"type": "listItem", "content": [plain(text)]})
}

fn code_plain(text: &str) -> Value {
    json!({"type": "codeBlock", "attrs": {"language": "txt"}, "content": [{"type": "text", "text": text}]})
}

/// 노드 자식 text 노드를 이어 붙인 글
fn ftext(n: &Value) -> String {
    n["content"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| c.get("text").and_then(Value::as_str))
        .collect()
}

#[test]
fn bidless_pages_merge_without_conflicts() {
    let base = page(vec![
        plain("Hello world"),
        json!({"type": "bulletList", "content": [li_plain("item one"), li_plain("item two")]}),
        code_plain("line1\nline2\nline3"),
    ]);
    let mut ours = page(vec![
        plain("Hi Hello world"),
        json!({"type": "bulletList", "content": [li_plain("item one!"), li_plain("item two")]}),
        code_plain("LINE1\nline2\nline3"),
    ]);
    ours["title"] = json!("Ours title");
    let mut theirs = page(vec![
        plain("Hello world end"),
        json!({"type": "bulletList", "content": [li_plain("item one"), li_plain("item two!")]}),
        code_plain("line1\nline2\nLINE3"),
    ]);
    theirs["props"]["tags"] = json!(["a", "b"]);

    let r = merge_both(&base, &ours, &theirs);
    assert!(
        r.conflicts.is_empty(),
        "충돌 없이 병합돼야 한다: {:?}",
        r.conflicts
    );
    let c = &r.page["content"]["content"];
    assert_eq!(c.as_array().unwrap().len(), 3);
    assert_eq!(ftext(&c[0]), "Hi Hello world end");
    assert_eq!(ftext(&c[1]["content"][0]["content"][0]), "item one!");
    assert_eq!(ftext(&c[1]["content"][1]["content"][0]), "item two!");
    assert_eq!(ftext(&c[2]), "LINE1\nline2\nLINE3");
    assert_eq!(r.page["title"], "Ours title");
    assert_eq!(r.page["props"]["tags"], json!(["a", "b"]));
    // 병합 결과의 블록에는 모두 bid가 채워져 있다
    let bids = top_bids(&r.page);
    assert_eq!(bids.len(), 3);
    assert!(bids.iter().all(|b| bids::is_block_id(b)));
    assert_ne!(bids[0], bids[1]);
}

#[test]
fn bidless_paragraph_with_mention_merges_disjoint_edits() {
    let mention = json!({"type": "pageMention", "attrs": {"pageId": "01JDXXXXXXXXXXXXXXXXXXXXXX"}});
    let para = |a: &str, c: &str| {
        json!({"type": "paragraph", "content": [
            {"type": "text", "text": a}, mention.clone(), {"type": "text", "text": c}
        ]})
    };
    let base = page(vec![para("Ask ", " now")]);
    let ours = page(vec![para("Please ask ", " now")]);
    let theirs = page(vec![para("Ask ", " now please")]);

    let r = merge_both(&base, &ours, &theirs);
    assert!(r.conflicts.is_empty(), "{:?}", r.conflicts);
    let p = &r.page["content"]["content"][0];
    assert_eq!(ftext(p), "Please ask  now please");
    let mentions: Vec<&Value> = p["content"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["type"] == "pageMention")
        .collect();
    assert_eq!(mentions, vec![&mention]);
    assert!(
        p["content"][1]["type"] == "pageMention",
        "멘션은 가운데 그대로 있어야 한다"
    );
    assert!(p.get("attrs").and_then(|a| a.get("bid")).is_some());
}
