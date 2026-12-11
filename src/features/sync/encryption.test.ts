import { describe, expect, it } from "vitest";
import {
  MIN_PASSPHRASE_LENGTH,
  isLocked,
  nextConvertTotal,
  passphraseErrorKey,
  needsPassphrase,
  showKeychainNote,
  validatePassphrase,
} from "./encryption";
import type { SyncStatus } from "@/lib/storage/types";

const enc = (over: Partial<SyncStatus["encryption"]> = {}): SyncStatus["encryption"] => ({
  state: "off",
  unlocked: false,
  convertLeft: 0,
  keychainSaved: false,
  ...over,
});
const status = (over: Partial<SyncStatus> = {}): SyncStatus =>
  ({
    connected: true,
    remotePath: "/r",
    workspaceId: "w",
    deviceId: "d",
    deviceName: "맥북",
    reachable: true,
    devices: [],
    initialized: true,
    lastSyncAt: null,
    blocked: [],
    conflicts: [],
    conflictCounts: {},
    encryption: enc(),
    ...over,
  }) as SyncStatus;

describe("isLocked", () => {
  it("암호화가 켜져 있고 풀지 않았으면 잠겨 있다", () => {
    expect(isLocked(status({ encryption: enc({ state: "on", unlocked: false }) }))).toBe(true);
    expect(isLocked(status({ encryption: enc({ state: "disabling", unlocked: false }) }))).toBe(
      true,
    );
  });
  it("풀었거나 꺼져 있거나 연결하지 않았으면 잠기지 않았다", () => {
    expect(isLocked(status({ encryption: enc({ state: "on", unlocked: true }) }))).toBe(false);
    expect(isLocked(status({ encryption: enc({ state: "off" }) }))).toBe(false);
    expect(isLocked(status({ connected: false, encryption: enc({ state: "on" }) }))).toBe(false);
    expect(isLocked(null)).toBe(false);
  });
});

describe("nextConvertTotal", () => {
  it("변환이 시작되면 본 가장 큰 남은 수를 전체로 기억한다", () => {
    let total = 0;
    total = nextConvertTotal(total, enc({ state: "on", convertLeft: 5 }));
    expect(total).toBe(5);
    total = nextConvertTotal(total, enc({ state: "on", convertLeft: 3 }));
    expect(total).toBe(5);
    // 다른 기기가 더 많이 남겨 두었으면 그 값으로 올린다
    total = nextConvertTotal(total, enc({ state: "on", convertLeft: 8 }));
    expect(total).toBe(8);
  });
  it("끝났거나 꺼져 있으면 0으로 돌아간다", () => {
    expect(nextConvertTotal(5, enc({ state: "on", convertLeft: 0 }))).toBe(0);
    expect(nextConvertTotal(5, enc({ state: "off", convertLeft: 2 }))).toBe(0);
  });
  it("끄는 중에도 진행률을 쓴다", () => {
    expect(nextConvertTotal(0, enc({ state: "disabling", convertLeft: 4 }))).toBe(4);
  });
});

describe("showKeychainNote", () => {
  it("암호화 중이고 키체인에 없을 때만 안내한다", () => {
    expect(showKeychainNote(enc({ state: "on", keychainSaved: false }))).toBe(true);
    expect(showKeychainNote(enc({ state: "on", keychainSaved: true }))).toBe(false);
    expect(showKeychainNote(enc({ state: "off", keychainSaved: false }))).toBe(false);
  });
});

describe("passphraseErrorKey / needsPassphrase", () => {
  it("암호 오류 코드만 창 안 문구 키로 바꾼다", () => {
    expect(passphraseErrorKey("sync_key_wrong")).toBe("wrong");
    expect(passphraseErrorKey("sync_passphrase_short")).toBe("tooShort");
    expect(passphraseErrorKey("sync_timeout")).toBeNull();
    expect(passphraseErrorKey(null)).toBeNull();
  });
  it("처음 연결이 sync_key_required면 암호를 요구한다", () => {
    expect(needsPassphrase("sync_key_required")).toBe(true);
    expect(needsPassphrase("sync_key_wrong")).toBe(false);
  });
});

describe("validatePassphrase", () => {
  const ok = "correct horse";

  it("최소 길이는 10자", () => {
    expect(MIN_PASSPHRASE_LENGTH).toBe(10);
  });

  it("10자 이상이고 두 번 같으면 통과", () => {
    expect(validatePassphrase("abcdefghij", "abcdefghij")).toBeNull();
    expect(validatePassphrase(ok, ok)).toBeNull();
  });

  it("9자 이하이면 short (두 입력이 같아도)", () => {
    expect(validatePassphrase("abcdefghi", "abcdefghi")).toBe("short");
    expect(validatePassphrase("", "")).toBe("short");
  });

  it("글자 수는 코드 포인트로 센다 (한글·이모지)", () => {
    expect(validatePassphrase("가나다라마바사아자", "가나다라마바사아자")).toBe("short");
    expect(validatePassphrase("가나다라마바사아자차", "가나다라마바사아자차")).toBeNull();
    expect(validatePassphrase("🙂".repeat(9), "🙂".repeat(9))).toBe("short");
    expect(validatePassphrase("🙂".repeat(10), "🙂".repeat(10))).toBeNull();
  });

  it("길이가 충분해도 두 입력이 다르면 mismatch", () => {
    expect(validatePassphrase("abcdefghij", "abcdefghiJ")).toBe("mismatch");
    expect(validatePassphrase(ok, "")).toBe("mismatch");
  });

  it("길이 검사가 일치 검사보다 먼저", () => {
    expect(validatePassphrase("short", "other")).toBe("short");
  });
});
