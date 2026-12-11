//! 원격 암호화 켜기·끄기·암호 바꾸기와 파일 변환 (SYNC-09, docs/product/sync.md §18).
//! `sync.json`은 암호화 변경 때만 원자적으로 다시 쓰고 `encryption.generation`을 올린 뒤 다시 읽어 확인한다.
//! 파일 변환은 사이클마다 `STEP_BUDGET`개씩 하고, 같은 이름에 같은 평문을 담은 파일로 원자적으로 바꾼다.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};

use super::crypt::{self, Key, State, SyncEncryption};
use super::remote::{self, Problem, SMALL_JSON_CAP};
use super::state::{LocalEncryption, LocalState};
use crate::storage::{self, Result, StorageError};

/// 한 번의 주기에서 바꾸는 파일 수 상한
pub const STEP_BUDGET: usize = 200;
/// 다른 기기의 기기 파일은 이만큼 수정되지 않았을 때만 바꾼다 (주인이 쓰는 중인 파일을 덮지 않게)
pub const OTHER_DEVICE_IDLE: Duration = Duration::from_secs(10 * 60);
const SYNC_JSON: &str = "sync.json";
const ENC_FORMAT: &str = "2.0";
const PLAIN_FORMAT: &str = "1.0";

fn bad() -> StorageError {
    Problem::BadRemote.error()
}

fn changed() -> StorageError {
    StorageError::new(
        "sync_json_changed",
        "원격 설정이 방금 바뀌었어요. 다시 시도해 주세요",
    )
}

fn already() -> StorageError {
    StorageError::new("sync_already_encrypted", "이미 암호화가 켜져 있어요")
}

fn not_encrypted() -> StorageError {
    StorageError::new("sync_not_encrypted", "암호화된 동기화 폴더가 아니에요")
}

/// 암호는 10자 이상 (설계 §18)
pub fn check_passphrase(passphrase: &str) -> Result<()> {
    if passphrase.chars().count() < 10 {
        return Err(StorageError::new(
            "sync_passphrase_short",
            "암호는 10자 이상이어야 해요",
        ));
    }
    Ok(())
}

fn obj(v: &mut Value) -> Result<&mut serde_json::Map<String, Value>> {
    v.as_object_mut().ok_or_else(bad)
}

pub fn read_sync_json(ws_dir: &Path) -> Result<Value> {
    remote::read_remote_json(&ws_dir.join(SYNC_JSON), SMALL_JSON_CAP)?.ok_or_else(bad)
}

/// `sync.json`의 암호화 설정 (encryption이 없거나 null이면 None)
/// 등록된 키로 인증되지 않은 기록이면 `sync_encryption_tampered` (키가 없으면 인증할 수 없으니 그대로 돌려준다)
pub fn encryption_of(ws_dir: &Path) -> Result<Option<SyncEncryption>> {
    let root = read_sync_json(ws_dir)?;
    let enc = crypt::parse_sync_encryption(&root)?;
    if let Some(e) = &enc
        && let Some(entry) = crypt::get(ws_dir)
        && entry.key.key_id_hex() == e.params.key_id
        && !crypt::verify_encryption(&entry.key, &root)
    {
        return Err(crypt::tampered());
    }
    Ok(enc)
}

/// 세대: `encryption.gen`, 끄기 뒤에는 `encryptionOff.gen` (끄기 뒤에도 세대가 줄지 않게)
fn gen_of(v: &Value) -> u64 {
    v.get("encryption")
        .and_then(|e| e.get("gen"))
        .or_else(|| v.get("encryptionOff").and_then(|o| o.get("gen")))
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

/// 끄기 기록의 세대 (`encryptionOff.gen`). 없으면 0
fn off_gen(v: &Value) -> u64 {
    v.pointer("/encryptionOff/gen")
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

/// `sync.json`을 원자적으로 다시 쓴다 (암호화 변경 전용). 세대를 올리고, `encryption`을 키로 다시 인증한 뒤,
/// 다시 읽어 확인한다. 쓰는 사이 다른 기기가 바꾸었으면 `sync_json_changed`.
/// `change`는 바꿀 값과 새 세대를 받는다 (`encryptionOff`는 `change`가 직접 인증한다).
pub fn rewrite_sync_json(
    ws_dir: &Path,
    key: &Key,
    change: impl FnOnce(&mut Value, u64) -> Result<()>,
) -> Result<()> {
    let before = read_sync_json(ws_dir)?;
    let generation = gen_of(&before);
    let next_gen = generation + 1;
    let mut next = before;
    change(&mut next, next_gen)?;
    if next.get("encryption").is_some_and(Value::is_object) {
        next["encryption"]["gen"] = json!(next_gen);
        crypt::sign_encryption(key, &mut next)?;
    }
    if gen_of(&read_sync_json(ws_dir)?) != generation {
        return Err(changed());
    }
    let mut bytes = serde_json::to_vec_pretty(&next)?;
    bytes.push(b'\n');
    storage::atomic_write(&ws_dir.join(SYNC_JSON), &bytes)?;
    if read_sync_json(ws_dir)? != next {
        return Err(changed());
    }
    Ok(())
}

/// 키체인에 DEK를 저장한다. 실패하면 false (키는 메모리에만 남는다)
fn remember(ws_id: &str, key: &Key) -> bool {
    crypt::store_key(crypt::KEYCHAIN_SERVICE, ws_id, key).is_ok()
}

/// 암호화 켜기 (평문 원격). `sync.json`을 2.0 · on으로 바꾸고 키를 등록한다. 파일은 `step`이 바꾼다.
/// 반환: 키체인 저장 성공 여부
pub fn enable(ws_dir: &Path, ws_id: &str, passphrase: &str) -> Result<bool> {
    check_passphrase(passphrase)?;
    let v = read_sync_json(ws_dir)?;
    if v.get("encryption").is_some_and(|e| !e.is_null()) {
        return Err(already());
    }
    let name = v
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let (key, params) = crypt::create(passphrase)?;
    let enc = SyncEncryption {
        state: State::On,
        params,
        name: Some(crypt::seal_name(&key, &name)?),
        generation: 0,
    };
    rewrite_sync_json(ws_dir, &key, |v, _| {
        let o = obj(v)?;
        o.remove("name");
        o.insert("format".to_owned(), json!(ENC_FORMAT));
        o.insert("encryption".to_owned(), crypt::encryption_json(&enc));
        Ok(())
    })?;
    let saved = remember(ws_id, &key);
    crypt::set_key(ws_dir, key, true);
    crypt::set_keychain_saved(ws_dir, saved);
    Ok(saved)
}

/// 암호로 DEK를 풀어 등록하고 키체인에 저장한다. 틀리면 `sync_key_wrong` (아무것도 쓰지 않는다)
pub fn unlock(ws_dir: &Path, ws_id: &str, passphrase: &str) -> Result<bool> {
    let enc = encryption_of(ws_dir)?.ok_or_else(not_encrypted)?;
    let key = crypt::unlock(passphrase, &enc.params)?;
    // 풀린 키로 기록이 인증되어야 한다. 아니면 아무것도 등록하지 않는다
    if !crypt::verify_encryption(&key, &read_sync_json(ws_dir)?) {
        return Err(crypt::tampered());
    }
    let saved = remember(ws_id, &key);
    crypt::set_key(ws_dir, key, enc.state == State::On);
    crypt::set_keychain_saved(ws_dir, saved);
    Ok(saved)
}

/// 등록부에 같은 keyId가 있으면 그것, 없으면 키체인. 둘 다 없으면 `sync_key_required`. 반환: (키, 키체인에서 읽었나)
fn key_for(ws_dir: &Path, ws_id: &str, key_id: &str) -> Result<(Arc<Key>, bool)> {
    if let Some(e) = crypt::get(ws_dir).filter(|e| e.key.key_id_hex() == key_id) {
        return Ok((e.key, false));
    }
    match crypt::load_key(crypt::KEYCHAIN_SERVICE, ws_id, key_id) {
        Ok(Some(key)) => Ok((key, true)),
        _ => Err(crypt::key_required()),
    }
}

/// 끄기가 인증된 뒤 이 기기의 키를 지운다 (키체인 정리 실패는 무시한다)
fn forget_key(ws_dir: &Path, ws_id: &str, key_id: &str) {
    let _ = crypt::delete_key(crypt::KEYCHAIN_SERVICE, ws_id, key_id);
    crypt::clear(ws_dir);
}

/// 사이클·연결 전에 호출한다 (설계 §18). 원격 기록을 키로 인증한 뒤에만 그 상태를 따른다.
/// - 암호화가 켜졌거나 끄는 중이면 키를 등록한다(없으면 키체인). 이 기기 표시(`st.encryption`)를 맞춘다.
/// - 이 기기가 암호화를 안다고 적어 둔 상태에서 원격이 다른 키이거나 평문이면, 그 키로 인증된 끄기 기록이 있을 때만 받아들인다.
/// - 키가 없으면 아무것도 쓰기 전에 `sync_key_required`. 인증이 맞지 않으면 `sync_encryption_tampered`.
/// 반환: `st`의 암호화 표시가 바뀌었는가 (호출한 쪽이 로컬 상태를 저장한다)
pub fn ensure_key(ws_dir: &Path, st: &mut LocalState) -> Result<bool> {
    let root = read_sync_json(ws_dir)?;
    let remote = crypt::parse_sync_encryption(&root)?.filter(|e| e.state != State::Off);
    let mut changed = false;
    if let Some(known) = st.encryption.clone()
        && remote
            .as_ref()
            .is_none_or(|e| e.params.key_id != known.key_id)
    {
        let (key, _) = key_for(ws_dir, &st.workspace_id, &known.key_id)?;
        if !crypt::verify_off(&key, &root, &known.key_id) {
            return Err(crypt::tampered());
        }
        if off_gen(&root) < known.generation {
            return Err(crypt::tampered());
        }
        forget_key(ws_dir, &st.workspace_id, &known.key_id);
        st.encryption = None;
        changed = true;
    }
    let Some(enc) = remote else {
        crypt::clear(ws_dir);
        return Ok(changed);
    };
    let (key, from_keychain) = key_for(ws_dir, &st.workspace_id, &enc.params.key_id)?;
    if !crypt::verify_encryption(&key, &root) {
        return Err(crypt::tampered());
    }
    // 되돌리기 방지: 이 기기가 본 세대보다 낮은 기록은 받지 않는다 (쓰기 전에 멈춘다)
    let seen = st.encryption.as_ref().map_or(0, |k| k.generation);
    if enc.generation < seen {
        return Err(crypt::tampered());
    }
    let write = enc.state == State::On;
    let registered = crypt::get(ws_dir).filter(|e| e.key.key_id_hex() == enc.params.key_id);
    if registered
        .as_ref()
        .is_none_or(|e| e.write_encrypted != write)
    {
        let saved = from_keychain || registered.as_ref().is_some_and(|e| e.keychain_saved);
        crypt::set_key(ws_dir, key, write);
        crypt::set_keychain_saved(ws_dir, saved);
    }
    if st
        .encryption
        .as_ref()
        .is_none_or(|k| k.key_id != enc.params.key_id || k.generation != enc.generation)
    {
        st.encryption = Some(LocalEncryption {
            key_id: enc.params.key_id.clone(),
            generation: enc.generation,
        });
        changed = true;
    }
    Ok(changed)
}

/// 연결 중 키 처리: 암호화된 원격이고 암호가 있으면 풀어 등록한 뒤, `ensure_key`로 기록을 확인한다.
pub fn join_key(ws_dir: &Path, st: &mut LocalState, passphrase: Option<&str>) -> Result<bool> {
    if let Some(p) = passphrase
        && encryption_of(ws_dir)?.is_some()
    {
        unlock(ws_dir, &st.workspace_id, p)?;
    }
    ensure_key(ws_dir, st)
}

/// 암호화 끄기 시작: state를 disabling으로 바꾸고 새 쓰기는 평문으로 한다. 키는 변환이 끝날 때까지 둔다.
pub fn begin_disable(ws_dir: &Path) -> Result<()> {
    let enc = encryption_of(ws_dir)?.ok_or_else(not_encrypted)?;
    match enc.state {
        State::On => {}
        State::Disabling => return Ok(()),
        State::Off => return Err(not_encrypted()),
    }
    let key = crypt::get(ws_dir).ok_or_else(crypt::key_required)?.key;
    rewrite_sync_json(ws_dir, &key, |v, _| {
        let e = v
            .get_mut("encryption")
            .and_then(Value::as_object_mut)
            .ok_or_else(bad)?;
        e.insert("state".to_owned(), json!("disabling"));
        Ok(())
    })?;
    crypt::set_key(ws_dir, key, false);
    Ok(())
}

/// 암호 바꾸기: 같은 DEK를 새 암호로 감싸 `sync.json`만 다시 쓴다. 파일은 건드리지 않는다.
pub fn change_passphrase(ws_dir: &Path, passphrase: &str) -> Result<()> {
    check_passphrase(passphrase)?;
    let mut enc = encryption_of(ws_dir)?.ok_or_else(not_encrypted)?;
    let key = crypt::get(ws_dir).ok_or_else(crypt::key_required)?.key;
    if key.key_id_hex() != enc.params.key_id {
        return Err(crypt::key_required());
    }
    enc.params = crypt::wrap(&key, passphrase)?;
    rewrite_sync_json(ws_dir, &key, |v, _| {
        obj(v)?.insert("encryption".to_owned(), crypt::encryption_json(&enc));
        Ok(())
    })
}

/// 끄기 완료: 이름을 평문으로 되돌리고 `format 1.0`, `encryption: null`과 인증된 `encryptionOff`를 쓴다.
/// 키체인 항목은 이 기기의 표시가 지워질 때(`ensure_key`) 지운다. 그때까지 끄기 기록을 확인하는 데 쓴다.
fn finish_disable(ws_dir: &Path, key: &Key, enc: &SyncEncryption) -> Result<()> {
    let name = match &enc.name {
        Some(sealed) => crypt::open_name(key, sealed)?,
        None => String::new(),
    };
    rewrite_sync_json(ws_dir, key, |v, g| {
        let o = obj(v)?;
        o.insert("format".to_owned(), json!(PLAIN_FORMAT));
        o.insert("name".to_owned(), json!(name));
        o.insert("encryption".to_owned(), Value::Null);
        o.insert(
            "encryptionOff".to_owned(),
            json!({"keyId": key.key_id_hex(), "gen": g}),
        );
        crypt::sign_off(key, v)
    })?;
    // 원격은 이제 평문이다. 등록부는 지우고, 키체인은 이 기기 표시가 지워질 때 지운다
    crypt::clear(ws_dir);
    Ok(())
}

/// 원격 안의 파일 (`/` 구분 상대 경로, 실제 경로). `sync.json`·숨김 파일·링크는 뺀다.
/// `own`이 Some이면 `devices/`는 그 기기 파일만, None이면 모든 기기 파일을 넣는다.
fn candidates(ws_dir: &Path, own: Option<&str>) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    walk(ws_dir, ws_dir, own, &mut out);
    out.sort();
    out
}

fn walk(ws_dir: &Path, dir: &Path, own: Option<&str>, out: &mut Vec<(String, PathBuf)>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = ent.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            walk(ws_dir, &path, own, out);
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let Ok(rel) = path.strip_prefix(ws_dir) else {
            continue;
        };
        let rel = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        if rel == SYNC_JSON {
            continue;
        }
        let other_device = match (rel.strip_prefix("devices/"), own) {
            (Some(dev), Some(o)) => dev != format!("{o}.json"),
            _ => false,
        };
        if !other_device {
            out.push((rel, path));
        }
    }
}

/// 파일 머리글이 `CNE1`인가 (내용으로 판단한다)
fn is_enc_file(path: &Path) -> bool {
    let mut head = [0u8; 4];
    fs::File::open(path)
        .and_then(|mut f| f.read(&mut head))
        .map(|n| crypt::is_encrypted(&head[..n]))
        .unwrap_or(false)
}

/// 아직 바뀌지 않은 파일 수. `to_enc`면 평문이 남은 수, 아니면 암호문이 남은 수.
/// 켜는 중에는 최근에 쓰인 기기 파일을 세지 않는다 — 주인 기기가 다음 주기에 직접 바꾸고, 쉬고 있으면
/// `OTHER_DEVICE_IDLE` 뒤 이 기기가 바꾼다. 화면이 「암호화하는 중」에 머물지 않게 한다.
/// 끄는 중에는 모두 센다(암호문이 하나도 없어야 끝난다).
pub fn count_left(ws_dir: &Path, to_enc: bool) -> u64 {
    candidates(ws_dir, None)
        .iter()
        .filter(|(rel, p)| {
            is_enc_file(p) != to_enc
                && !(to_enc && rel.starts_with("devices/") && !idle_for(p, OTHER_DEVICE_IDLE))
        })
        .count() as u64
}

/// 상태 화면용: 암호화 상태와 남은 변환 수. 암호화 설정이 없으면 None
pub fn status_of(ws_dir: &Path) -> Result<Option<(State, u64)>> {
    let Some(enc) = encryption_of(ws_dir)? else {
        return Ok(None);
    };
    let left = match enc.state {
        State::Off => 0,
        State::On => count_left(ws_dir, true),
        State::Disabling => count_left(ws_dir, false),
    };
    Ok(Some((enc.state, left)))
}

/// 파일 하나를 목표 상태로 바꾼다. 이미 그러면 Ok(false). 같은 이름에 원자적으로 교체한다.
fn convert_file(key: &Key, rel: &str, path: &Path, to_enc: bool) -> Result<bool> {
    let raw = fs::read(path)?;
    if crypt::is_encrypted(&raw) == to_enc {
        return Ok(false);
    }
    let new = if to_enc {
        let sealed = crypt::encrypt_file(key, rel, &raw)?;
        // 바꾸기 전에 평문이 그대로 나오는지 확인한다
        if crypt::decrypt_file(key, rel, &sealed)? != raw {
            return Err(bad());
        }
        sealed
    } else {
        crypt::decrypt_file(key, rel, &raw)?
    };
    storage::atomic_write(path, &new)?;
    Ok(true)
}

/// 기기 파일(이 기기 것만): 형식 판을 맞추고 등록된 쓰기 모드로 다시 쓴다
fn convert_device(key: &Key, rel: &str, path: &Path, to_enc: bool) -> Result<bool> {
    let raw = fs::read(path)?;
    let was_enc = crypt::is_encrypted(&raw);
    let plain = if was_enc {
        crypt::decrypt_file(key, rel, &raw)?
    } else {
        raw
    };
    let mut v: Value = serde_json::from_slice(&plain).map_err(|_| bad())?;
    let want = if to_enc { ENC_FORMAT } else { PLAIN_FORMAT };
    if was_enc == to_enc && v.get("format").and_then(Value::as_str) == Some(want) {
        return Ok(false);
    }
    obj(&mut v)?.insert("format".to_owned(), json!(want));
    remote::write_mutable_json(path, &v)?;
    Ok(true)
}

/// 파일이 `idle` 이상 수정되지 않았는가
fn idle_for(path: &Path, idle: Duration) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age >= idle)
}

/// 변환 한 걸음 (`budget`개까지). 남은 수를 돌려준다. 암호화가 없거나 꺼졌으면 0.
/// 먼저 이 기기 파일을, 남은 예산으로 다른 기기의 기기 파일 중 `OTHER_DEVICE_IDLE` 이상 수정되지 않은 것을 바꾼다.
/// 끄기 중이고 암호문이 하나도 없으면 `sync.json`을 평문 1.0으로 되돌리고 키를 지운다.
pub fn step(ws_dir: &Path, ws_id: &str, device_id: &str, budget: usize) -> Result<u64> {
    step_with(ws_dir, ws_id, device_id, budget, OTHER_DEVICE_IDLE)
}

/// `step`과 같되 다른 기기 파일의 유휴 기준을 정한다 (테스트는 0을 넣는다)
pub fn step_with(
    ws_dir: &Path,
    _ws_id: &str,
    device_id: &str,
    budget: usize,
    idle: Duration,
) -> Result<u64> {
    let Some(enc) = encryption_of(ws_dir)? else {
        return Ok(0);
    };
    let to_enc = match enc.state {
        State::On => true,
        State::Disabling => false,
        State::Off => return Ok(0),
    };
    let entry = crypt::get(ws_dir).ok_or_else(crypt::key_required)?;
    if entry.write_encrypted != to_enc || entry.key.key_id_hex() != enc.params.key_id {
        return Err(crypt::key_required());
    }
    let key = entry.key;
    let own_file = format!("devices/{device_id}.json");
    let mut todo = budget;
    let all = candidates(ws_dir, None);
    // 이 기기 파일·자산·일지 등을 먼저 바꾸고, 남은 예산으로 다른 기기의 기기 파일을 바꾼다
    let own = all
        .iter()
        .filter(|(rel, _)| !rel.starts_with("devices/") || *rel == own_file);
    let others = all.iter().filter(|(rel, path)| {
        rel.starts_with("devices/") && *rel != own_file && idle_for(path, idle)
    });
    for (rel, path) in own.chain(others) {
        if todo == 0 {
            break;
        }
        let res = if rel.starts_with("devices/") {
            convert_device(&key, rel, path, to_enc)
        } else {
            convert_file(&key, rel, path, to_enc)
        };
        // 읽지 못하는 파일(변조·사라짐)은 건너뛰고 다음 주기에 다시 본다
        if let Ok(true) = res {
            todo -= 1;
        }
    }
    if !to_enc
        && candidates(ws_dir, None)
            .iter()
            .all(|(_, p)| !is_enc_file(p))
    {
        finish_disable(ws_dir, &key, &enc)?;
        return Ok(0);
    }
    Ok(count_left(ws_dir, to_enc))
}
