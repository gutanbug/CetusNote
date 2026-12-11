import type { SyncStatus } from "@/lib/storage/types";

/** 다른 기기의 편집 힌트를 보여 주는 기간 (sync.md §6.3) */
export const EDIT_HINT_WINDOW_MS = 3 * 60_000;

/**
 * 이 페이지를 다른 기기가 최근 3분 안에 편집했는가. 이 기기는 제외한다.
 * 기기 시계가 조금 어긋날 수 있어 미래 시각도 3분 안이면 최근으로 본다. 힌트는 정확하다고 약속하지 않는다.
 */
export function findPageHint(
  status: SyncStatus | null,
  pageId: string,
  now: number,
): { deviceName: string } | null {
  if (!status?.connected) return null;
  for (const d of status.devices) {
    if (d.current || d.editing !== pageId || d.editingAt === null) continue;
    const at = Date.parse(d.editingAt);
    if (Number.isNaN(at)) continue;
    if (Math.abs(now - at) <= EDIT_HINT_WINDOW_MS) return { deviceName: d.name };
  }
  return null;
}
