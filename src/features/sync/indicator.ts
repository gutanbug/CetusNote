import type { SyncStatus } from "@/lib/storage/types";

/**
 * 상태 막대 상태 (SYNC-05 · SYNC-07, sync.md §14).
 */
export type SyncIndicatorState = "synced" | "syncing" | "offline" | "conflict" | "held" | "error";

/** count는 conflict면 충돌 남은 페이지 수, held면 보류 페이지 수, 그 밖에는 0 */
export type SyncIndicator = { state: SyncIndicatorState; count: number };

export type SyncIndicatorInput = {
  status: SyncStatus | null;
  syncing: boolean;
  errorCode: string | null;
};

const OFFLINE_CODES = new Set(["sync_unreachable", "sync_timeout"]);

/**
 * 연결·처음 맞추기 전이면 null(숨김).
 * 순서: 맞추는 중 → 끊김 → 충돌 → 보류 → 기타 오류 → 동기화됨
 */
export function syncIndicator({
  status,
  syncing,
  errorCode,
}: SyncIndicatorInput): SyncIndicator | null {
  if (!status?.connected || !status.initialized) return null;
  if (syncing) return { state: "syncing", count: 0 };
  if ((errorCode !== null && OFFLINE_CODES.has(errorCode)) || !status.reachable) {
    return { state: "offline", count: 0 };
  }
  if (status.conflicts.length > 0) return { state: "conflict", count: status.conflicts.length };
  if (status.blocked.length > 0) return { state: "held", count: status.blocked.length };
  if (errorCode !== null) return { state: "error", count: 0 };
  return { state: "synced", count: 0 };
}
