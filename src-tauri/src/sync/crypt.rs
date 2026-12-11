//! 원격 파일 암호화 (SYNC-09, docs/product/sync.md §18).
//! 암호 → Argon2id → KEK가 무작위 DEK를 감싼다(`sync.json.encryption`). 파일마다 DEK에서 HKDF로
//! 키를 따로 만들고 ChaCha20-Poly1305로 봉한다. 호출하는 쪽은 워크스페이스별 키를 `set_key`로 등록해 두고,
//! `remote.rs`의 읽기·쓰기 함수가 경로로 키를 찾는다(호출 시그니처를 바꾸지 않는다).
//! 키·암호는 로그나 오류 문구에 넣지 않는다.

// 일부 항목(키체인·설정 커맨드)은 part B(SYNC-09 설정 화면)에서 쓴다
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::hkdf::{self, HKDF_SHA256};
use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::remote::Problem;
use crate::storage::{Result, StorageError};

/// 암호화된 파일의 머리글 (`CNE1`)
pub const MAGIC: &[u8; 4] = b"CNE1";
const VERSION: u8 = 1;
const KEY_ID_LEN: usize = 8;
/// 머리글 = 매직 4 · 판 1 · keyId 8 · nonce 12
const HEADER_LEN: usize = 4 + 1 + KEY_ID_LEN + NONCE_LEN;
const TAG_LEN: usize = 16;
/// 암호문이 평문보다 긴 바이트 수 (머리글 + 태그). 읽기 상한 계산에 쓴다
pub const OVERHEAD: usize = HEADER_LEN + TAG_LEN;
const DEK_LEN: usize = 32;
const SALT_LEN: usize = 16;
/// 감싼 DEK = nonce 12 + (DEK 32 + 태그 16)
const WRAPPED_LEN: usize = NONCE_LEN + DEK_LEN + TAG_LEN;
/// `sync.json`은 항상 평문이다 (형식·워크스페이스 id·암호화 설정을 담는다)
const SYNC_JSON: &str = "sync.json";

/// Argon2id 매개변수. 저장 형식에 함께 적으므로 나중에 바꿔도 기존 원격을 읽을 수 있다.
/// 테스트는 빠르게 하려고 작은 값을 쓴다(§18: 실제 값 64MiB · 3회 · 1레인).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfParams {
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

#[cfg(not(test))]
pub const DEFAULT_KDF: KdfParams = KdfParams {
    m_kib: 64 * 1024,
    t: 3,
    p: 1,
};
#[cfg(test)]
pub const DEFAULT_KDF: KdfParams = KdfParams {
    m_kib: 8,
    t: 1,
    p: 1,
};

/// 데이터 키(DEK)와 그 keyId. 드롭될 때 DEK를 지운다.
pub struct Key {
    dek: Zeroizing<[u8; DEK_LEN]>,
    key_id: [u8; KEY_ID_LEN],
}

impl Key {
    pub fn from_dek(dek: [u8; DEK_LEN]) -> Result<Self> {
        let dek = Zeroizing::new(dek);
        let id = hkdf32(&dek[..], b"cne:keyid")?;
        let mut key_id = [0u8; KEY_ID_LEN];
        key_id.copy_from_slice(&id[..KEY_ID_LEN]);
        Ok(Self { dek, key_id })
    }

    /// keyId의 16자리 소문자 hex
    pub fn key_id_hex(&self) -> String {
        hex(&self.key_id)
    }

    /// 파일 하나의 키 = HKDF-SHA256(DEK, info = 워크스페이스 기준 상대 경로)
    fn file_key(&self, rel: &str) -> Result<Zeroizing<[u8; DEK_LEN]>> {
        hkdf32(&self.dek[..], rel.as_bytes())
    }

    /// 자산 이름용 키 (DEK에서 HKDF로 따로 만든다)
    fn asset_key(&self) -> Result<Zeroizing<[u8; DEK_LEN]>> {
        hkdf32(&self.dek[..], b"cne:asset")
    }

    /// 새 자산의 이름 hex = HMAC-SHA256(자산 키, 평문). 키가 없으면 내용을 추측할 수 없다
    pub fn asset_id(&self, plain: &[u8]) -> Result<String> {
        let ak = self.asset_key()?;
        let k = hmac::Key::new(hmac::HMAC_SHA256, &ak[..]);
        Ok(hex(hmac::sign(&k, plain).as_ref()))
    }
}

/// `sync.json.encryption`의 감싸기 정보 (DEK를 KEK로 감싼 결과 포함)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptionParams {
    /// 16자리 hex
    pub key_id: String,
    pub kdf: KdfParams,
    pub salt: Vec<u8>,
    pub wrapped: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Off,
    On,
    Disabling,
}

/// `sync.json.encryption` 전체 (설정 · 상태 · 워크스페이스 이름 암호문 · 세대)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncEncryption {
    pub state: State,
    pub params: EncryptionParams,
    /// DEK로 암호화한 워크스페이스 이름 (hex). 이 모듈은 내용을 풀지 않는다
    pub name: Option<String>,
    pub generation: u64,
}

// ---------------------------------------------------------------------------
// 오류 (메시지에 키·암호를 넣지 않는다)
// ---------------------------------------------------------------------------

pub fn key_wrong() -> StorageError {
    StorageError::new("sync_key_wrong", "암호가 맞지 않아요")
}

pub fn key_required() -> StorageError {
    StorageError::new(
        "sync_key_required",
        "암호를 입력해야 이 동기화 폴더를 읽을 수 있어요",
    )
}

fn crypto_failed() -> StorageError {
    StorageError::new("sync_key_failed", "암호 처리에 실패했어요")
}

// ---------------------------------------------------------------------------
// 원시 함수 (Argon2id · HKDF · ChaCha20-Poly1305 · 무작위)
// ---------------------------------------------------------------------------

struct Len(usize);

impl hkdf::KeyType for Len {
    fn len(&self) -> usize {
        self.0
    }
}

fn hkdf32(ikm: &[u8], info: &[u8]) -> Result<Zeroizing<[u8; DEK_LEN]>> {
    let prk = hkdf::Salt::new(HKDF_SHA256, &[]).extract(ikm);
    let info = [info];
    let okm = prk
        .expand(&info, Len(DEK_LEN))
        .map_err(|_| crypto_failed())?;
    let mut out = Zeroizing::new([0u8; DEK_LEN]);
    okm.fill(&mut out[..]).map_err(|_| crypto_failed())?;
    Ok(out)
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0u8; N];
    SystemRandom::new()
        .fill(&mut b)
        .map_err(|_| crypto_failed())?;
    Ok(b)
}

fn kek(passphrase: &str, salt: &[u8], kdf: KdfParams) -> Result<Zeroizing<[u8; DEK_LEN]>> {
    let params =
        argon2::Params::new(kdf.m_kib, kdf.t, kdf.p, Some(DEK_LEN)).map_err(|_| crypto_failed())?;
    let ctx = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut out = Zeroizing::new([0u8; DEK_LEN]);
    ctx.hash_password_into(passphrase.as_bytes(), salt, &mut out[..])
        .map_err(|_| crypto_failed())?;
    Ok(out)
}

fn seal(key: &[u8; DEK_LEN], nonce: [u8; NONCE_LEN], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    let k =
        LessSafeKey::new(UnboundKey::new(&CHACHA20_POLY1305, key).map_err(|_| crypto_failed())?);
    let mut buf = plain.to_vec();
    k.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(aad),
        &mut buf,
    )
    .map_err(|_| crypto_failed())?;
    Ok(buf)
}

/// 열기 실패(태그 불일치·잘못된 키)는 `()`로만 돌려준다. 호출하는 쪽이 의미를 정한다
fn open(
    key: &[u8; DEK_LEN],
    nonce: [u8; NONCE_LEN],
    aad: &[u8],
    cipher: &[u8],
) -> std::result::Result<Zeroizing<Vec<u8>>, ()> {
    let k = LessSafeKey::new(UnboundKey::new(&CHACHA20_POLY1305, key).map_err(|_| ())?);
    let mut buf = cipher.to_vec();
    let n = k
        .open_in_place(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(aad),
            &mut buf,
        )
        .map_err(|_| ())?
        .len();
    buf.truncate(n);
    Ok(Zeroizing::new(buf))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 소문자 hex만 받는다
fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0
        || !s
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

// ---------------------------------------------------------------------------
// DEK 만들기 · 감싸기 · 풀기
// ---------------------------------------------------------------------------

/// 새 DEK를 만들고 암호로 감싼다 (암호 정하기).
pub fn create(passphrase: &str) -> Result<(Arc<Key>, EncryptionParams)> {
    let key = Key::from_dek(random::<DEK_LEN>()?)?;
    let params = wrap(&key, passphrase)?;
    Ok((Arc::new(key), params))
}

/// 이미 있는 DEK를 새 암호로 감싼다 (암호 바꾸기 · 새 기기에서 정하기). 새 salt를 쓴다.
pub fn wrap(key: &Key, passphrase: &str) -> Result<EncryptionParams> {
    let salt = random::<SALT_LEN>()?;
    let kek = kek(passphrase, &salt, DEFAULT_KDF)?;
    let nonce = random::<NONCE_LEN>()?;
    let aad = wrap_aad(&key.key_id_hex());
    let ct = seal(&kek, nonce, &aad, &key.dek[..])?;
    Ok(EncryptionParams {
        key_id: key.key_id_hex(),
        kdf: DEFAULT_KDF,
        salt: salt.to_vec(),
        wrapped: [nonce.as_slice(), ct.as_slice()].concat(),
    })
}

/// 암호로 DEK를 푼다. 암호가 틀리면 `sync_key_wrong`, 감싼 값이 깨졌으면 `sync_bad_remote`.
pub fn unlock(passphrase: &str, params: &EncryptionParams) -> Result<Arc<Key>> {
    let bad = || Problem::BadRemote.error();
    if params.salt.len() != SALT_LEN || params.wrapped.len() != WRAPPED_LEN {
        return Err(bad());
    }
    let kek = kek(passphrase, &params.salt, params.kdf)?;
    let nonce: [u8; NONCE_LEN] = params.wrapped[..NONCE_LEN].try_into().map_err(|_| bad())?;
    let aad = wrap_aad(&params.key_id);
    let dek = open(&kek, nonce, &aad, &params.wrapped[NONCE_LEN..]).map_err(|_| key_wrong())?;
    let dek: [u8; DEK_LEN] = dek.as_slice().try_into().map_err(|_| bad())?;
    let key = Key::from_dek(dek)?;
    if key.key_id_hex() != params.key_id {
        return Err(bad());
    }
    Ok(Arc::new(key))
}

fn wrap_aad(key_id: &str) -> Vec<u8> {
    [b"cne:dek:".as_slice(), key_id.as_bytes()].concat()
}

// ---------------------------------------------------------------------------
// 파일 봉투: CNE1 · 판 · keyId · nonce · 암호문+태그
// ---------------------------------------------------------------------------

/// 평문이 아니라 `CNE1` 머리글로 시작하는가 (읽을 때 암호화 여부를 내용으로 가린다)
pub fn is_encrypted(bytes: &[u8]) -> bool {
    bytes.len() >= MAGIC.len() && &bytes[..MAGIC.len()] == MAGIC
}

/// `rel`은 원격 워크스페이스 기준 `/` 구분 상대 경로. 머리글과 함께 AAD로 묶어 이름 바꿔치기를 막는다.
pub fn encrypt_file(key: &Key, rel: &str, plain: &[u8]) -> Result<Vec<u8>> {
    let nonce = random::<NONCE_LEN>()?;
    let mut out = Vec::with_capacity(HEADER_LEN + plain.len() + TAG_LEN);
    out.extend_from_slice(MAGIC);
    out.push(VERSION);
    out.extend_from_slice(&key.key_id);
    out.extend_from_slice(&nonce);
    let fk = key.file_key(rel)?;
    let aad = [out.as_slice(), rel.as_bytes()].concat();
    let ct = seal(&fk, nonce, &aad, plain)?;
    out.extend_from_slice(&ct);
    Ok(out)
}

/// 복호화. 형식·keyId·태그가 맞지 않으면 모두 `sync_bad_remote` (그 파일만 건너뛴다).
pub fn decrypt_file(key: &Key, rel: &str, bytes: &[u8]) -> Result<Vec<u8>> {
    let bad = || Problem::BadRemote.error();
    if !is_encrypted(bytes) || bytes.len() < OVERHEAD || bytes[4] != VERSION {
        return Err(bad());
    }
    if bytes[5..5 + KEY_ID_LEN] != key.key_id {
        return Err(bad());
    }
    let nonce: [u8; NONCE_LEN] = bytes[5 + KEY_ID_LEN..HEADER_LEN]
        .try_into()
        .map_err(|_| bad())?;
    let fk = key.file_key(rel)?;
    let aad = [&bytes[..HEADER_LEN], rel.as_bytes()].concat();
    let plain = open(&fk, nonce, &aad, &bytes[HEADER_LEN..]).map_err(|_| bad())?;
    Ok(plain.to_vec())
}

// ---------------------------------------------------------------------------
// sync.json.encryption 읽기 · 쓰기
// ---------------------------------------------------------------------------

/// `sync.json`의 `encryption` 항목을 읽는다. 없거나 null이면 None (평문 원격).
/// 모양이 틀리면 `sync_bad_remote`.
pub fn parse_sync_encryption(v: &Value) -> Result<Option<SyncEncryption>> {
    let bad = || Problem::BadRemote.error();
    let Some(e) = v.get("encryption").filter(|e| !e.is_null()) else {
        return Ok(None);
    };
    let state = match e.get("state").and_then(Value::as_str) {
        Some("off") => State::Off,
        Some("on") => State::On,
        Some("disabling") => State::Disabling,
        _ => return Err(bad()),
    };
    let key_id = e
        .get("keyId")
        .and_then(Value::as_str)
        .filter(|s| s.len() == KEY_ID_LEN * 2 && unhex(s).is_some())
        .ok_or_else(bad)?
        .to_owned();
    let kdf = e.get("kdf").ok_or_else(bad)?;
    if kdf.get("alg").and_then(Value::as_str) != Some("argon2id") {
        return Err(bad());
    }
    let num = |k: &str| {
        kdf.get(k)
            .and_then(Value::as_u64)
            .and_then(|x| u32::try_from(x).ok())
    };
    let kdf = KdfParams {
        m_kib: num("m").ok_or_else(bad)?,
        t: num("t").ok_or_else(bad)?,
        p: num("p").ok_or_else(bad)?,
    };
    let salt = e
        .get("salt")
        .and_then(Value::as_str)
        .and_then(unhex)
        .ok_or_else(bad)?;
    let wrapped = e
        .get("wrapped")
        .and_then(Value::as_str)
        .and_then(unhex)
        .ok_or_else(bad)?;
    let name = match e.get("name") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => return Err(bad()),
    };
    let generation = e.get("gen").and_then(Value::as_u64).ok_or_else(bad)?;
    Ok(Some(SyncEncryption {
        state,
        params: EncryptionParams {
            key_id,
            kdf,
            salt,
            wrapped,
        },
        name,
        generation,
    }))
}

/// `sync.json.encryption` 값 만들기 (`parse_sync_encryption`의 반대)
pub fn encryption_json(e: &SyncEncryption) -> Value {
    let state = match e.state {
        State::Off => "off",
        State::On => "on",
        State::Disabling => "disabling",
    };
    json!({
        "state": state,
        "keyId": e.params.key_id,
        "kdf": {"alg": "argon2id", "m": e.params.kdf.m_kib, "t": e.params.kdf.t, "p": e.params.kdf.p},
        "salt": hex(&e.params.salt),
        "wrapped": hex(&e.params.wrapped),
        "name": e.name,
        "gen": e.generation,
    })
}

// ---------------------------------------------------------------------------
// 암호화 기록의 인증 (encryption.mac · encryptionOff.mac, 설계 §18)
// 원격 폴더에 쓸 수 있는 누구나 state를 고칠 수 있으므로, DEK에서 만든 키로 기록을 묶는다.
// ---------------------------------------------------------------------------

/// 기록이 바뀌었거나 인증이 맞지 않는다. 키가 있는 기기는 아무것도 쓰지 않고 멈춘다
pub fn tampered() -> StorageError {
    StorageError::new(
        "sync_encryption_tampered",
        "원격 폴더의 암호화 설정이 바뀌었어요 · 동기화를 멈췄어요",
    )
}

/// 기록 인증 키 = HKDF-SHA256(DEK, "cetusnote sync state v1")로 만든 HMAC-SHA256 키
fn record_key(key: &Key) -> Result<hmac::Key> {
    let k = hkdf32(&key.dek[..], b"cetusnote sync state v1")?;
    Ok(hmac::Key::new(hmac::HMAC_SHA256, &k[..]))
}

/// 이름과 값을 길이와 함께 이어 쓴다 (경계가 모호하지 않게)
fn canon(fields: &[(&str, &str)]) -> Vec<u8> {
    let mut out = Vec::new();
    for (name, value) in fields {
        out.extend_from_slice(&(name.len() as u32).to_be_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&(value.len() as u32).to_be_bytes());
        out.extend_from_slice(value.as_bytes());
    }
    out
}

fn text<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k)?.as_str()
}

fn number(v: &Value, k: &str) -> Option<String> {
    v.get(k)?.as_u64().map(|n| n.to_string())
}

/// `encryption` 기록의 표기 (mac 자체는 뺀다). 필드가 없거나 모양이 틀리면 None
fn canon_encryption(root: &Value) -> Option<Vec<u8>> {
    let e = root.get("encryption")?;
    let kdf = e.get("kdf")?;
    let name = match e.get("name") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => return None,
    };
    let rev = number(e, "gen")?;
    let (m, t, p) = (number(kdf, "m")?, number(kdf, "t")?, number(kdf, "p")?);
    Some(canon(&[
        ("record", "encryption"),
        ("format", text(root, "format")?),
        ("workspaceId", text(root, "workspaceId")?),
        ("state", text(e, "state")?),
        ("gen", rev.as_str()),
        ("keyId", text(e, "keyId")?),
        ("kdf.alg", text(kdf, "alg")?),
        ("kdf.m", m.as_str()),
        ("kdf.t", t.as_str()),
        ("kdf.p", p.as_str()),
        ("salt", text(e, "salt")?),
        ("wrapped", text(e, "wrapped")?),
        ("name", name.as_str()),
    ]))
}

/// `encryptionOff` 기록의 표기 (mac 제외)
fn canon_off(root: &Value) -> Option<Vec<u8>> {
    let o = root.get("encryptionOff")?;
    let rev = number(o, "gen")?;
    Some(canon(&[
        ("record", "off"),
        ("format", text(root, "format")?),
        ("workspaceId", text(root, "workspaceId")?),
        ("keyId", text(o, "keyId")?),
        ("gen", rev.as_str()),
    ]))
}

/// `encryption` 기록에 mac을 채운다. 쓰기 직전(gen을 넣은 뒤)에 호출한다
pub fn sign_encryption(key: &Key, root: &mut Value) -> Result<()> {
    let msg = canon_encryption(root).ok_or_else(|| Problem::BadRemote.error())?;
    let tag = hmac::sign(&record_key(key)?, &msg);
    if let Some(e) = root.get_mut("encryption").and_then(Value::as_object_mut) {
        e.insert("mac".to_owned(), json!(hex(tag.as_ref())));
    }
    Ok(())
}

/// `encryptionOff` 기록에 mac을 채운다 (이 기기가 끄기를 마칠 때)
pub fn sign_off(key: &Key, root: &mut Value) -> Result<()> {
    let msg = canon_off(root).ok_or_else(|| Problem::BadRemote.error())?;
    let tag = hmac::sign(&record_key(key)?, &msg);
    if let Some(o) = root.get_mut("encryptionOff").and_then(Value::as_object_mut) {
        o.insert("mac".to_owned(), json!(hex(tag.as_ref())));
    }
    Ok(())
}

fn verify_tag(key: &Key, msg: Option<Vec<u8>>, mac: Option<&Value>) -> bool {
    let (Some(msg), Some(mac), Ok(k)) = (
        msg,
        mac.and_then(Value::as_str).and_then(unhex),
        record_key(key),
    ) else {
        return false;
    };
    hmac::verify(&k, &msg, &mac).is_ok()
}

/// `encryption` 기록이 이 키로 인증되는가
pub fn verify_encryption(key: &Key, root: &Value) -> bool {
    verify_tag(
        key,
        canon_encryption(root),
        root.get("encryption").and_then(|e| e.get("mac")),
    )
}

/// `encryptionOff` 기록이 `key_id`에 대해 이 키로 인증되는가
pub fn verify_off(key: &Key, root: &Value, key_id: &str) -> bool {
    if root.pointer("/encryptionOff/keyId").and_then(Value::as_str) != Some(key_id) {
        return false;
    }
    verify_tag(
        key,
        canon_off(root),
        root.pointer("/encryptionOff/mac"),
    )
}

// ---------------------------------------------------------------------------
// 키 등록부: 워크스페이스 폴더(ws_dir)별 키. 읽기·쓰기 함수가 경로로 찾는다
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct Entry {
    pub key: Arc<Key>,
    /// true면 새로 쓰는 파일을 암호화한다 (`sync.json`은 제외)
    pub write_encrypted: bool,
    /// 키체인에 DEK를 저장했는가 (실패하면 메모리에만 있다)
    pub keychain_saved: bool,
}

static REGISTRY: LazyLock<Mutex<HashMap<PathBuf, Entry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn registry() -> std::sync::MutexGuard<'static, HashMap<PathBuf, Entry>> {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner())
}

/// 워크스페이스 폴더의 키를 등록한다 (이미 있으면 바꾼다)
pub fn set_key(ws_dir: &Path, key: Arc<Key>, write_encrypted: bool) {
    let mut reg = registry();
    // 같은 키를 다시 등록하면 키체인 저장 여부를 유지한다
    let keychain_saved = reg
        .get(ws_dir)
        .is_some_and(|e| e.keychain_saved && e.key.key_id_hex() == key.key_id_hex());
    reg.insert(
        ws_dir.to_path_buf(),
        Entry {
            key,
            write_encrypted,
            keychain_saved,
        },
    );
}

pub fn set_keychain_saved(ws_dir: &Path, saved: bool) {
    if let Some(e) = registry().get_mut(ws_dir) {
        e.keychain_saved = saved;
    }
}

pub fn keychain_saved(ws_dir: &Path) -> bool {
    get(ws_dir).is_some_and(|e| e.keychain_saved)
}

/// 등록을 지운다 (연결 끊기 · 잠금)
pub fn clear(ws_dir: &Path) {
    registry().remove(ws_dir);
}

pub fn get(ws_dir: &Path) -> Option<Entry> {
    registry().get(ws_dir).cloned()
}

/// 경로가 속한 워크스페이스(가장 깊은 등록 폴더)와 그 안의 `/` 구분 상대 경로
fn resolve(path: &Path) -> Option<(Entry, String)> {
    let reg = registry();
    let mut best: Option<(&PathBuf, &Entry)> = None;
    for (ws, e) in reg.iter() {
        if path.starts_with(ws)
            && best.is_none_or(|(b, _)| ws.components().count() > b.components().count())
        {
            best = Some((ws, e));
        }
    }
    let (ws, e) = best?;
    let rel = path.strip_prefix(ws).ok()?;
    let parts: Option<Vec<&str>> = rel.components().map(|c| c.as_os_str().to_str()).collect();
    Some((e.clone(), parts?.join("/")))
}

/// 쓰기 직전: 암호화 쓰기가 켜진 워크스페이스의 파일이면 봉한다. 나머지는 평문 그대로.
pub(crate) fn seal_for(path: &Path, plain: &[u8]) -> Result<Vec<u8>> {
    match resolve(path) {
        Some((e, rel)) if e.write_encrypted && rel != SYNC_JSON => {
            encrypt_file(&e.key, &rel, plain)
        }
        _ => Ok(plain.to_vec()),
    }
}

/// 읽은 뒤: `CNE1`이면 복호화한다. 아니면 평문으로 본다.
/// 등록된 키(keyId가 맞는 것)가 없으면 키체인에서 이 파일의 keyId로 찾아 본다.
/// 그래도 없으면 `sync_bad_remote`: 이 파일만 건너뛰고 나머지 동기화는 계속한다(다음 주기에 다시 본다).
pub(crate) fn open_for(path: &Path, raw: Vec<u8>) -> Result<Vec<u8>> {
    if !is_encrypted(&raw) {
        return Ok(raw);
    }
    let bad = || Problem::BadRemote.error();
    let file_key_id = raw.get(5..5 + KEY_ID_LEN).ok_or_else(bad)?;
    if let Some((e, rel)) = resolve(path)
        && e.key.key_id.as_slice() == file_key_id
    {
        return decrypt_file(&e.key, &rel, &raw);
    }
    let (ws_id, rel) = ws_id_and_rel(path).ok_or_else(bad)?;
    let key_id = hex(file_key_id);
    match load_key(KEYCHAIN_SERVICE, &ws_id, &key_id) {
        Ok(Some(key)) => decrypt_file(&key, &rel, &raw),
        _ => Err(bad()),
    }
}

/// `<원격>/CetusNote-sync/<workspaceId>/<상대 경로>`에서 워크스페이스 id와 `/` 구분 상대 경로를 뽑는다
fn ws_id_and_rel(path: &Path) -> Option<(String, String)> {
    let mut dir = path.parent();
    while let Some(d) = dir {
        let parent_is_root = d
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|n| n == super::remote::REMOTE_DIR);
        if parent_is_root {
            let ws_id = d.file_name()?.to_str()?.to_owned();
            let rel = path.strip_prefix(d).ok()?;
            let parts: Option<Vec<&str>> =
                rel.components().map(|c| c.as_os_str().to_str()).collect();
            return Some((ws_id, parts?.join("/")));
        }
        dir = d.parent();
    }
    None
}

/// 암호화된 자산 이름(hex)을 키로 만든다. 키가 없으면 `sync_key_required`
pub(crate) fn keyed_asset_id(ws_dir: &Path, plain: &[u8]) -> Result<String> {
    let e = get(ws_dir).ok_or_else(key_required)?;
    e.key.asset_id(plain)
}

// ---------------------------------------------------------------------------
// OS 키체인 (DEK만 저장한다. 계정 = sync:<workspaceId>:<keyId>)
// ---------------------------------------------------------------------------

fn keychain_err(_: keyring::Error) -> StorageError {
    StorageError::new("keychain", "키체인에 접근하지 못했어요")
}

fn account(ws_id: &str, key_id: &str) -> String {
    format!("sync:{ws_id}:{key_id}")
}

/// `service`는 앱 식별자(`app.config().identifier`)를 넘긴다 (connections.rs와 같다)
#[cfg(not(test))]
pub fn store_key(service: &str, ws_id: &str, key: &Key) -> Result<()> {
    let e =
        keyring::Entry::new(service, &account(ws_id, &key.key_id_hex())).map_err(keychain_err)?;
    let secret = Zeroizing::new(hex(&key.dek[..]));
    e.set_password(&secret).map_err(keychain_err)
}

/// 키체인에서 DEK를 읽는다. 없으면 None. 읽은 DEK의 keyId가 `key_id`와 다르면 `sync_bad_remote`.
#[cfg(not(test))]
pub fn load_key(service: &str, ws_id: &str, key_id: &str) -> Result<Option<Arc<Key>>> {
    let e = keyring::Entry::new(service, &account(ws_id, key_id)).map_err(keychain_err)?;
    let secret = match e.get_password() {
        Ok(s) => Zeroizing::new(s),
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(err) => return Err(keychain_err(err)),
    };
    let raw = Zeroizing::new(unhex(&secret).ok_or_else(|| Problem::BadRemote.error())?);
    let dek: [u8; DEK_LEN] = raw
        .as_slice()
        .try_into()
        .map_err(|_| Problem::BadRemote.error())?;
    let key = Key::from_dek(dek)?;
    if key.key_id_hex() != key_id {
        return Err(Problem::BadRemote.error());
    }
    Ok(Some(Arc::new(key)))
}

#[cfg(not(test))]
pub fn delete_key(service: &str, ws_id: &str, key_id: &str) -> Result<()> {
    let e = keyring::Entry::new(service, &account(ws_id, key_id)).map_err(keychain_err)?;
    match e.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(keychain_err(err)),
    }
}

/// 키체인 서비스 이름 (`tauri.conf.json`의 identifier)
pub const KEYCHAIN_SERVICE: &str = "dev.cetusnote.app";

const NAME_REL: &str = "sync.json#name";

/// 워크스페이스 이름을 DEK로 봉한다 (hex). `sync.json.encryption.name`에 쓴다
pub fn seal_name(key: &Key, name: &str) -> Result<String> {
    Ok(hex(&encrypt_file(key, NAME_REL, name.as_bytes())?))
}

/// `seal_name`의 역연산
pub fn open_name(key: &Key, sealed: &str) -> Result<String> {
    let raw = unhex(sealed).ok_or_else(|| Problem::BadRemote.error())?;
    let plain = decrypt_file(key, NAME_REL, &raw)?;
    String::from_utf8(plain).map_err(|_| Problem::BadRemote.error())
}

// 테스트는 실제 키체인을 건드리지 않는다. 메모리 흉내를 쓰고, `test_keychain::set_failing`으로 저장 실패를 만든다
#[cfg(test)]
pub mod test_keychain {
    use std::collections::{HashMap, HashSet};
    use std::sync::{LazyLock, Mutex};

    pub(super) static STORE: LazyLock<Mutex<HashMap<String, String>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    pub(super) static FAILING: LazyLock<Mutex<HashSet<String>>> =
        LazyLock::new(|| Mutex::new(HashSet::new()));

    /// 워크스페이스 `ws_id`의 `store_key`를 실패시킨다 (키체인을 못 쓰는 기기 흉내)
    pub fn set_failing(ws_id: &str, on: bool) {
        let mut set = FAILING.lock().unwrap_or_else(|e| e.into_inner());
        if on {
            set.insert(ws_id.to_owned());
        } else {
            set.remove(ws_id);
        }
    }

    /// 이 워크스페이스의 키체인 항목을 모두 지운다 (키 없는 기기 흉내)
    pub fn forget(ws_id: &str) {
        let prefix = format!("sync:{ws_id}:");
        STORE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|k, _| !k.starts_with(&prefix));
    }

    pub fn has(ws_id: &str, key_id: &str) -> bool {
        STORE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(&super::account(ws_id, key_id))
    }
}

#[cfg(test)]
pub fn store_key(_service: &str, ws_id: &str, key: &Key) -> Result<()> {
    let failing = test_keychain::FAILING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(ws_id);
    if failing {
        return Err(StorageError::new("keychain", "키체인에 접근하지 못했어요"));
    }
    let mut store = test_keychain::STORE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    store.insert(account(ws_id, &key.key_id_hex()), hex(&key.dek[..]));
    Ok(())
}

#[cfg(test)]
pub fn load_key(_service: &str, ws_id: &str, key_id: &str) -> Result<Option<Arc<Key>>> {
    let store = test_keychain::STORE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let Some(secret) = store.get(&account(ws_id, key_id)).cloned() else {
        return Ok(None);
    };
    drop(store);
    let raw = unhex(&secret).ok_or_else(|| Problem::BadRemote.error())?;
    let dek: [u8; DEK_LEN] = raw
        .as_slice()
        .try_into()
        .map_err(|_| Problem::BadRemote.error())?;
    Ok(Some(Arc::new(Key::from_dek(dek)?)))
}

#[cfg(test)]
pub fn delete_key(_service: &str, ws_id: &str, key_id: &str) -> Result<()> {
    test_keychain::STORE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&account(ws_id, key_id));
    Ok(())
}

#[cfg(test)]
#[path = "crypt_tests.rs"]
mod tests;
