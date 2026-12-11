/**
 * 충돌이 남은 페이지를 목록 순서대로 찾는다 (SYNC-07 · SY-SyncStatus 목록).
 * 상태에 든 id 중 페이지 저장소에 없는 것(지워진 페이지)은 건너뛴다.
 */
export function conflictedPages<T extends { id: string }>(
  conflicts: readonly string[],
  pages: Readonly<Record<string, T | undefined>>,
): T[] {
  return conflicts.flatMap((id) => {
    const page = pages[id];
    return page ? [page] : [];
  });
}
