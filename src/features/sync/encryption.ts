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
