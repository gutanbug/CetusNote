//! 암호화 단위 테스트 (SYNC-09). `crypt.rs`의 `mod tests` 본문이다.
//! 테스트는 DEFAULT_KDF가 작은 값(cfg(test))이라 빠르다. 각 테스트는 자기 임시 폴더만 쓴다.

use super::*;
use crate::sync::{assets, checkpoint, remote};
use serde_json::{Map, json};
use std::fs;
use std::path::PathBuf;

const PAGE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const DEV: &str = "01BX5ZZKBKACTAV9WEVGEMMVRY";
const PASS: &str = "correct horse battery";

/// 워크스페이스 폴더 (revs·log·devices·assets 준비)
fn ws_dir() -> (tempfile::TempDir, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let ws = d.path().join("ws");
    for sub in ["revs", "devices", "log", "assets"] {
        fs::create_dir_all(ws.join(sub)).unwrap();
    }
    (d, ws)
}

fn new_key() -> Arc<Key> {
    create(PASS).unwrap().0
}

fn code_of<T>(r: Result<T>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.code,
    }
}

#[test]
fn unlock_round_trip_gives_same_key() {
    let (key, params) = create(PASS).unwrap();
    let back = unlock(PASS, &params).unwrap();
    assert_eq!(back.key_id_hex(), key.key_id_hex());
    assert_eq!(key.key_id_hex().len(), 16);
}

#[test]
fn wrong_passphrase_is_sync_key_wrong() {
    let (_, params) = create(PASS).unwrap();
    assert_eq!(
        code_of(unlock("not the passphrase", &params)),
        "sync_key_wrong"
    );
}

#[test]
fn rewrap_keeps_the_dek() {
    let (key, _) = create(PASS).unwrap();
    let params = wrap(&key, "new passphrase").unwrap();
    assert_eq!(
        unlock("new passphrase", &params).unwrap().key_id_hex(),
        key.key_id_hex()
    );
    assert_eq!(code_of(unlock(PASS, &params)), "sync_key_wrong");
}

#[test]
fn sync_encryption_json_round_trip() {
    let (_, params) = create(PASS).unwrap();
    let e = SyncEncryption {
        state: State::Disabling,
        params,
        name: Some("ab12".to_owned()),
        generation: 7,
    };
    let v = json!({"encryption": encryption_json(&e)});
    assert_eq!(parse_sync_encryption(&v).unwrap(), Some(e));
    assert_eq!(
        parse_sync_encryption(&json!({"encryption": null})).unwrap(),
        None
    );
    assert_eq!(parse_sync_encryption(&json!({})).unwrap(), None);
    assert_eq!(
        code_of(parse_sync_encryption(
            &json!({"encryption": {"state": "maybe"}})
        )),
        "sync_bad_remote"
    );
}

#[test]
fn file_round_trip_for_every_kind() {
    let key = new_key();
    let rels = [
        format!("revs/{PAGE}/{PAGE}-000001.json.gz"),
        format!("log/{DEV}/000000000001.json"),
        format!("log/{DEV}/checkpoint-000000000001.json"),
        format!("devices/{DEV}.json"),
        format!("assets/{PAGE}/img.png"),
    ];
    for rel in &rels {
        let plain = format!("payload for {rel}").into_bytes();
        let sealed = encrypt_file(&key, rel, &plain).unwrap();
        assert!(is_encrypted(&sealed));
        assert_eq!(decrypt_file(&key, rel, &sealed).unwrap(), plain);
        // 같은 내용을 다시 봉해도 nonce가 달라 바이트는 다르다
        assert_ne!(encrypt_file(&key, rel, &plain).unwrap(), sealed);
    }
}

#[test]
fn tampered_or_moved_files_are_bad_remote() {
    let key = new_key();
    let rel = format!("devices/{DEV}.json");
    let sealed = encrypt_file(&key, &rel, b"{\"name\":\"a\"}").unwrap();
    let bad = "sync_bad_remote";

    let mut flipped = sealed.clone();
    let last = flipped.len() - 1;
    flipped[last] ^= 1;
    assert_eq!(
        code_of(decrypt_file(&key, &rel, &flipped)),
        bad,
        "flipped byte"
    );

    let mut header = sealed.clone();
    header[4] = 2;
    assert_eq!(
        code_of(decrypt_file(&key, &rel, &header)),
        bad,
        "version byte"
    );

    let mut nonce = sealed.clone();
    nonce[13] ^= 0x80;
    assert_eq!(code_of(decrypt_file(&key, &rel, &nonce)), bad, "nonce byte");

    let mut key_id = sealed.clone();
    key_id[5] ^= 0x01;
    assert_eq!(
        code_of(decrypt_file(&key, &rel, &key_id)),
        bad,
        "header keyId"
    );

    assert_eq!(
        code_of(decrypt_file(&key, &rel, &sealed[..OVERHEAD - 1])),
        bad,
        "truncated"
    );
    assert_eq!(
        code_of(decrypt_file(&key, &rel, &sealed[..sealed.len() - 1])),
        bad,
        "cut tag"
    );

    assert_eq!(
        code_of(decrypt_file(&key, &format!("devices/{PAGE}.json"), &sealed)),
        bad,
        "moved to another name"
    );
}

#[test]
fn file_under_another_dek_is_rejected() {
    let a = new_key();
    let b = new_key();
    let rel = "revs/x";
    let sealed = encrypt_file(&a, rel, b"secret").unwrap();
    assert_eq!(code_of(decrypt_file(&b, rel, &sealed)), "sync_bad_remote");
}

#[test]
fn keychain_free_read_without_key_is_bad_remote_for_that_file_only() {
    let (_d, ws) = ws_dir();
    let key = new_key();
    let path = ws.join("devices").join(format!("{DEV}.json"));
    fs::write(
        &path,
        encrypt_file(&key, &format!("devices/{DEV}.json"), b"{}").unwrap(),
    )
    .unwrap();
    // 키가 없으면 그 파일만 읽을 수 없다(sync_bad_remote). 주기는 멈추지 않는다
    assert_eq!(code_of(remote::read_capped(&path, 1024)), "sync_bad_remote");
}

#[test]
fn mixed_plain_and_encrypted_remote_reads_both() {
    let (_d, ws) = ws_dir();
    let key = new_key();
    remote::create_log_dir(&ws, DEV).unwrap();
    // 평문 기기 파일 (키 등록 전)
    remote::write_immutable(&ws.join("log").join(DEV).join("000000000001.json"), b"[1]").unwrap();
    set_key(&ws, key.clone(), true);
    // 암호화 쓰기: 새 rev는 봉해진다
    let mut env = Map::new();
    env.insert("deviceId".to_owned(), json!(DEV));
    let page = json!({"id": PAGE, "title": "t"});
    remote::write_rev(&ws, PAGE, &format!("{PAGE}-000001"), env, &page).unwrap();
    let rev_file = ws
        .join("revs")
        .join(PAGE)
        .join(format!("{PAGE}-000001.json.gz"));
    assert!(is_encrypted(&fs::read(&rev_file).unwrap()));

    let frag = remote::read_log_fragment(&ws, DEV, 1).unwrap();
    assert_eq!(frag, Some(json!([1])));
    assert_eq!(
        remote::read_rev(&ws, PAGE, &format!("{PAGE}-000001"))
            .unwrap()
            .unwrap()["page"],
        page
    );
    clear(&ws);
}

#[test]
fn write_then_read_every_seam_when_encrypted() {
    let (_d, ws) = ws_dir();
    set_key(&ws, new_key(), true);

    let mut env = Map::new();
    env.insert("deviceId".to_owned(), json!(DEV));
    let page = json!({"id": PAGE, "title": "encrypted"});
    remote::write_rev(&ws, PAGE, &format!("{PAGE}-000002"), env, &page).unwrap();
    assert_eq!(
        remote::read_rev(&ws, PAGE, &format!("{PAGE}-000002"))
            .unwrap()
            .unwrap()["page"],
        page
    );

    remote::create_log_dir(&ws, DEV).unwrap();
    remote::write_log_fragment(&ws, DEV, 1, &json!([{"op": 1}])).unwrap();
    assert_eq!(
        remote::read_log_fragment(&ws, DEV, 1).unwrap(),
        Some(json!([{"op": 1}]))
    );

    let cp = json!({"seq": 1, "pages": {}, "meta": {}});
    let cp_path = ws
        .join("log")
        .join(DEV)
        .join("checkpoint-000000000001.json");
    remote::write_immutable(&cp_path, &serde_json::to_vec(&cp).unwrap()).unwrap();
    assert_eq!(checkpoint::latest(&ws, DEV).unwrap(), Some((1, cp)));

    let dev_value = json!({"format": "1.0", "deviceId": DEV, "name": "맥"});
    remote::write_device(&ws, DEV, &dev_value).unwrap();
    let raw = fs::read(ws.join("devices").join(format!("{DEV}.json"))).unwrap();
    assert!(is_encrypted(&raw));
    assert_eq!(
        remote::read_remote_json(
            &ws.join("devices").join(format!("{DEV}.json")),
            remote::SMALL_JSON_CAP
        )
        .unwrap(),
        Some(dev_value)
    );
    clear(&ws);
}

#[test]
fn sync_json_stays_plain_when_encrypted() {
    let (_d, ws) = ws_dir();
    set_key(&ws, new_key(), true);
    let sync = ws.join("sync.json");
    remote::write_immutable(&sync, br#"{"format":"2.0"}"#).unwrap();
    assert_eq!(fs::read(&sync).unwrap(), br#"{"format":"2.0"}"#);
    clear(&ws);
}

#[test]
fn immutable_rewrite_of_same_plaintext_is_ok() {
    let (_d, ws) = ws_dir();
    set_key(&ws, new_key(), true);
    let path = ws.join("assets").join("a.bin");
    remote::write_immutable(&path, b"one").unwrap();
    // 봉투 바이트는 다르지만 같은 평문이면 통과한다
    remote::write_immutable(&path, b"one").unwrap();
    assert_eq!(
        code_of(remote::write_immutable(&path, b"two")),
        "sync_exists"
    );
    assert_eq!(
        remote::read_capped(&path, 16).unwrap(),
        Some(b"one".to_vec())
    );
    clear(&ws);
}

#[test]
fn immutable_rewrite_accepts_old_plain_file_with_same_content() {
    let (_d, ws) = ws_dir();
    let path = ws.join("assets").join("old.bin");
    remote::write_immutable(&path, b"legacy").unwrap(); // 키 없이 쓴 평문
    set_key(&ws, new_key(), true);
    remote::write_immutable(&path, b"legacy").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"legacy");
    clear(&ws);
}

#[test]
fn size_cap_applies_to_plaintext_after_decrypt() {
    let (_d, ws) = ws_dir();
    set_key(&ws, new_key(), true);
    let path = ws.join("devices").join(format!("{DEV}.json"));
    remote::write_immutable(&path, &[b'x'; 100]).unwrap();
    assert_eq!(code_of(remote::read_capped(&path, 50)), "too_large");
    assert!(remote::read_capped(&path, 100).unwrap().is_some());
    clear(&ws);
}

#[test]
fn keyed_asset_upload_and_download_verify_by_hmac() {
    let (_d, ws) = ws_dir();
    set_key(&ws, new_key(), true);
    let src = tempfile::tempdir().unwrap();
    let key = format!("assets/{PAGE}/img.png");
    fs::create_dir_all(src.path().join("assets").join(PAGE)).unwrap();
    fs::write(src.path().join(&key), b"\x89PNG bytes").unwrap();

    let (id, is_new) = assets::upload(&ws, src.path(), &key).unwrap();
    assert!(is_new);
    assert_ne!(
        id,
        hex_of_sha256(b"\x89PNG bytes"),
        "keyed id is not the plain sha"
    );
    assert!(ws.join("assets").join(format!("{id}.enc")).exists());

    let dst = tempfile::tempdir().unwrap();
    assert!(assets::download(&ws, dst.path(), &key, &id).unwrap());
    assert_eq!(fs::read(dst.path().join(&key)).unwrap(), b"\x89PNG bytes");

    // 다른 내용이 `.enc` 이름으로 들어 있으면 거부한다
    let fake = tempfile::tempdir().unwrap();
    let other = format!("assets/{PAGE}/other.png");
    fs::create_dir_all(fake.path().join("assets").join(PAGE)).unwrap();
    fs::write(fake.path().join(&other), b"different").unwrap();
    let (other_id, _) = assets::upload(&ws, fake.path(), &other).unwrap();
    // 이름은 `id`인데 내용은 다른 자산 (이 기기 키로 봉한 것)
    let key_obj = get(&ws).unwrap().key;
    let sealed = encrypt_file(&key_obj, &format!("assets/{id}.enc"), b"different").unwrap();
    fs::write(ws.join("assets").join(format!("{id}.enc")), sealed).unwrap();
    assert_ne!(other_id, id);
    let dst2 = tempfile::tempdir().unwrap();
    assert_eq!(
        code_of(assets::download(&ws, dst2.path(), &key, &id)),
        "sync_bad_remote"
    );
    clear(&ws);
}

#[test]
fn legacy_sha_asset_encrypted_is_verified_by_plain_sha() {
    let (_d, ws) = ws_dir();
    let src = tempfile::tempdir().unwrap();
    let key = format!("assets/{PAGE}/old.png");
    fs::create_dir_all(src.path().join("assets").join(PAGE)).unwrap();
    fs::write(src.path().join(&key), b"legacy png").unwrap();
    // 키 없이 옛 방식으로 올린다
    let (sha, _) = assets::upload(&ws, src.path(), &key).unwrap();
    // 같은 이름을 키를 등록한 뒤 내용만 암호화해 바꾼다
    let path = ws.join("assets").join(format!("{sha}.png"));
    let key_obj = new_key();
    let sealed = encrypt_file(&key_obj, &format!("assets/{sha}.png"), b"legacy png").unwrap();
    fs::write(&path, sealed).unwrap();
    set_key(&ws, key_obj, false);
    let dst = tempfile::tempdir().unwrap();
    assert!(assets::download(&ws, dst.path(), &key, &sha).unwrap());
    assert_eq!(fs::read(dst.path().join(&key)).unwrap(), b"legacy png");
    clear(&ws);
}

#[test]
fn asset_name_is_a_valid_remote_name() {
    let key = new_key();
    let id = key.asset_id(b"abc").unwrap();
    assert!(remote::is_valid_asset_name(&format!("{id}.enc")));
    assert_eq!(key.asset_id(b"abc").unwrap(), id);
    assert_ne!(key.asset_id(b"abd").unwrap(), id);
}

fn hex_of_sha256(b: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(b))
}
