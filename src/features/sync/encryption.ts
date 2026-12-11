import type { SyncStatus } from "@/lib/storage/types";

/** 암호화 (SYNC-09, docs/product/sync.md §18). 이 파일은 순수 함수만 둔다 — 키·저장소 호출은 다른 모듈에서 한다. */

/** 정하는 암호의 최소 길이(글자 수, 코드 포인트 기준) */
export const MIN_PASSPHRASE_LENGTH = 10;

export type PassphraseError = "short" | "mismatch";

/**
 * 새 암호를 검사한다. 길이를 먼저, 그다음 두 번 입력이 같은지 본다.
 * 통과하면 null.
 */
export function validatePassphrase(passphrase: string, confirm: string): PassphraseError | null {
  if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) return "short";
  if (passphrase !== confirm) return "mismatch";
  return null;
}

type Encryption = SyncStatus["encryption"];

/**
 * 암호가 필요한가: 원격이 암호화돼 있는데 이 기기에서 아직 풀지 않았다.
 * 자동 동기화는 이때 돌리지 않고, 상태 막대는 「암호 필요」를 보인다.
 */
export function isLocked(status: SyncStatus | null): boolean {
  return !!status?.connected && status.encryption.state !== "off" && !status.encryption.unlocked;
}

/**
 * 변환 진행률의 전체 수. 변환이 시작된 뒤 본 가장 큰 남은 수를 기억한다(진행률 = (전체 − 남은 수) / 전체).
 * 변환이 끝나거나 꺼져 있으면 0으로 돌아간다.
 */
export function nextConvertTotal(prev: number, encryption: Encryption): number {
  if (encryption.state === "off" || encryption.convertLeft === 0) return 0;
  return Math.max(prev, encryption.convertLeft);
}

/** 키체인에 암호를 저장하지 못했을 때 조용히 보일 안내 (§18: 실행할 때마다 다시 묻는다) */
export function showKeychainNote(encryption: Encryption): boolean {
  return encryption.state !== "off" && !encryption.keychainSaved;
}

/** 암호 입력 창에 보일 오류 키 (page.passphraseDialog의 키). 암호 관련 코드가 아니면 null */
export function passphraseErrorKey(code: string | null): "wrong" | "tooShort" | null {
  if (code === "sync_key_wrong") return "wrong";
  if (code === "sync_passphrase_short") return "tooShort";
  return null;
}

/** 처음 연결이 암호를 요구하는가 (sync_connect가 sync_key_required를 돌려줌) */
export const needsPassphrase = (code: string | null): boolean => code === "sync_key_required";
