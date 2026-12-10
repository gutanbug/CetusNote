import { useStore } from "zustand";
import { getStorage } from "@/lib/storage/default";
import { createSyncStore } from "./sync-store";
import type { SyncState } from "./sync-store";

export { createSyncStore, type SyncState } from "./sync-store";

/** 앱 단위 동기화 스토어. 설정 › 동기화 탭이 읽는다 */
export const syncStore = createSyncStore(getStorage());

export function useSync<T>(selector: (s: SyncState) => T): T {
  return useStore(syncStore, selector);
}
