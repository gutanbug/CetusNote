import { useStore } from "zustand";
import { pagesStore } from "@/features/pages";
import { getStorage } from "@/lib/storage/default";
import { createSyncStore } from "./sync-store";
import type { SyncState, SyncWrites } from "./sync-store";

export {
  APPLY_FAILED,
  createSyncStore,
  type SyncHooks,
  type SyncState,
  type SyncWrites,
} from "./sync-store";

/** 앱 단위 동기화 스토어. 설정 › 동기화 탭이 읽는다. 처음 맞추기·지금 동기화는 저장 → 실행 → 바깥 변경 반영 순서로 한다 */
export const syncStore = createSyncStore(getStorage(), {
  flush: () => pagesStore.getState().flushAll(),
  applyOutside: (result) => applySyncWrites(result),
});

/**
 * 동기화(처음 맞추기·지금 동기화)가 쓴 페이지를 읽어 바깥 변경과 같은 경로(applyExternal)로 반영한다 (sync.md §8).
 * 동기화가 쓴 파일은 자기 쓰기로 기록돼 바깥 변경 확인(scanChanges)이 다시 잡지 않는다.
 */
async function applySyncWrites(result: SyncWrites): Promise<void> {
  if (!result.written.length && !result.removed.length) return;
  const base = pagesStore.getState().pages;
  const read = result.written.length
    ? await getStorage().readPages(result.written)
    : { pages: [], errors: [] };
  pagesStore.getState().applyExternal({ pages: read.pages, removed: result.removed, base });
}

export function useSync<T>(selector: (s: SyncState) => T): T {
  return useStore(syncStore, selector);
}
