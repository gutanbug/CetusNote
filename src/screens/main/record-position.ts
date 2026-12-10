/**
 * 레코드 상세의 "몇 / 몇" 자리 (COLL-07). 지금 보이는 목록(필터·검색 안)에서의 자리다.
 * 열린 레코드가 목록에서 빠지면(필터·검색으로 가려짐) 1로 꾸미지 않고 0을 돌려준다 — 이때 이전·다음도 막힌다.
 */
export function recordPosition(
  shown: readonly { id: string }[],
  openId: string | null,
): { index: number; total: number } {
  const at = openId ? shown.findIndex((p) => p.id === openId) : -1;
  return { index: at + 1, total: Math.max(shown.length, 1) };
}
