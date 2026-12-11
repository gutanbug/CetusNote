/** 「오래 쓰지 않음」으로 보는 기간 (SYNC-08): 마지막으로 본 뒤 180일 */
export const INACTIVE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 기기가 오래 쓰이지 않았는가. 한 번도 본 적 없으면(null) 아직 판단하지 않는다(false).
 * `now`는 테스트용으로 받는다. 시각을 읽을 수 없는 값도 false다.
 */
export function isInactive(lastSeenAt: string | null, now: number = Date.now()): boolean {
  if (!lastSeenAt) return false;
  const seen = Date.parse(lastSeenAt);
  if (Number.isNaN(seen)) return false;
  return now - seen >= INACTIVE_DAYS * DAY_MS;
}
