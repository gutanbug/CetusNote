import { useStore } from "zustand";
import { toast } from "@/components/ui/toast";
import { msg } from "@/lib/i18n";
import { pagesStore } from "@/features/pages";
import { metaStore } from "@/features/meta";
import { remindersStore } from "@/features/reminders";
import { getStorage } from "@/lib/storage/default";
import { APPLY_FAILED, createSyncStore } from "./sync-store";
import { createEditingHint } from "./editing-hint";
import { findPageHint } from "./page-hint";
import { createConflictStore } from "./conflict-store";
import type { ConflictState } from "./conflict-store";
import type { SyncState, SyncWrites } from "./sync-store";
import { flushBeforeSync, reloadAfterSync } from "./reload";

export {
  APPLY_FAILED,
  createSyncStore,
  type SyncHooks,
  type SyncState,
  type SyncWrites,
} from "./sync-store";
export { createAutoSync, type AutoSync, type AutoReason } from "./auto";
export { createEditingHint, type EditingHint } from "./editing-hint";
export { syncIndicator, type SyncIndicator, type SyncIndicatorState } from "./indicator";
export {
  createConflictStore,
  picksOf,
  type ConflictDeps,
  type ConflictHooks,
  type ConflictState,
  type ConflictView,
} from "./conflict-store";
export {
  allPicked,
  applyPicks,
  defaultPicks,
  nextConflict,
  pickAll,
  prevConflict,
} from "./conflict-picks";
export { conflictedPages } from "./conflict-pages";
export { alignBlocks, type DiffCell, type DiffRow, type DiffSegment } from "./diff-align";

/** 앱 단위 동기화 스토어. 설정 › 동기화 탭이 읽는다. 처음 맞추기·지금 동기화는 저장 → 실행 → 바깥 변경 반영 순서로 한다 */
export const syncStore = createSyncStore(getStorage(), {
  // 동기화 전에 페이지·메타·알림 저장 대기분을 모두 쓴다 (오래된 내용을 올리지 않게)
  flush: () =>
    flushBeforeSync({
      pages: () => pagesStore.getState().flushAll(),
      meta: () => metaStore.getState().flushPending(),
      reminders: async () => {
        await remindersStore.getState().flush();
        return !remindersStore.getState().saveError;
      },
    }),
  applyOutside: (result) => applySyncWrites(result),
});

/**
 * 동기화(처음 맞추기·지금 동기화)가 쓴 페이지를 읽어 바깥 변경과 같은 경로(applyExternal)로 반영한다 (sync.md §8).
 * 동기화가 쓴 파일은 자기 쓰기로 기록돼 바깥 변경 확인(scanChanges)이 다시 잡지 않는다.
 * 이어서 메타·알림 파일을 다시 읽는다. 페이지 반영이 실패해도 메타·알림은 다시 읽는다.
 */
async function applySyncWrites(result: SyncWrites): Promise<void> {
  try {
    if (!result.written.length && !result.removed.length) return;
    const base = pagesStore.getState().pages;
    const read = result.written.length
      ? await getStorage().readPages(result.written)
      : { pages: [], errors: [] };
    pagesStore.getState().applyExternal({ pages: read.pages, removed: result.removed, base });
  } finally {
    await reloadAfterSync(result, metaStore.getState(), remindersStore.getState());
  }
}

/**
 * 충돌 해결 스토어 (SYNC-07). 해결로 바뀐 페이지를 바깥 변경과 같은 경로로 반영한다.
 * 사본을 휴지통으로 옮겼을 수 있어 바뀐 파일 목록도 함께 확인한다
 */
export const conflictStore = createConflictStore(getStorage(), {
  refreshSync: () => syncStore.getState().load(),
  applyOutside: (pageIds) => applyResolvedPages(pageIds),
});

async function applyResolvedPages(pageIds: string[]): Promise<void> {
  const storage = getStorage();
  const base = pagesStore.getState().pages;
  const changes = await storage.scanChanges();
  const ids = [...new Set([...pageIds, ...changes.changed])];
  const read = await storage.readPages(ids);
  pagesStore.getState().applyExternal({ pages: read.pages, removed: changes.removed, base });
}

/**
 * 편집 중 힌트 쓰기 (SYNC-05 §6.3). 연결·처음 맞추기 뒤에만 불러야 한다. 아니면 Rust가 조용히 무시한다
 */
export const editingHint = createEditingHint({
  send: (pageId) => getStorage().syncSetEditing(pageId),
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/**
 * 이 페이지를 다른 기기가 최근 3분 안에 편집했는지 (SYNC-05 §6.3). 페이지를 열 때 부른다.
 * 저장소에 이미 읽어 둔 기기 목록만 보므로 파일을 읽지 않는다. 오류는 삼키고 null을 준다.
 * 목록은 동기화 상태를 다시 읽을 때 갱신된다.
 */
export function pageHint(pageId: string): { deviceName: string } | null {
  try {
    return findPageHint(syncStore.getState().status, pageId, Date.now());
  } catch {
    return null;
  }
}

export function useSync<T>(selector: (s: SyncState) => T): T {
  return useStore(syncStore, selector);
}

/** 충돌 해결 스토어 구독 (화면이 세션을 읽을 때만 쓴다) */
export function useConflict<T>(selector: (s: ConflictState) => T): T {
  return useStore(conflictStore, selector);
}

/** 오류 코드를 문구로. 모르는 코드는 일반 문구 */
export function syncErrorText(code: string | null): string {
  const t = msg().settings.sync;
  return code && code in t.errors ? t.errors[code as keyof typeof t.errors] : t.errors.io;
}

/**
 * 지금 동기화 (SYNC-03 버튼 · SYNC-04 ⌘K 명령): 결과와 오류를 토스트로 알린다.
 * 이미 도는 중이면 아무것도 알리지 않는다
 */
export async function syncNowAndNotify(): Promise<void> {
  const t = msg().settings.sync;
  if (syncStore.getState().syncing) return;
  const result = await syncStore.getState().syncNow(t.conflictSuffix);
  const code = syncStore.getState().errorCode;
  if (result) toast(t.nowDone(result));
  // 동기화가 끝났어도 화면 반영에 실패했으면 함께 알린다
  if (code && (!result || code === APPLY_FAILED)) toast.error(syncErrorText(code));
}

/** 동기화를 시작해도 되는 연결 상태인가 (연결 · 처음 맞추기 끝남) */
export function syncReady(): boolean {
  const s = syncStore.getState().status;
  return !!s?.connected && s.initialized;
}

/**
 * 자동 동기화 한 번 (SYNC-04). 조용히 돈다 — 연결이 끊긴 것 등은 설정 › 동기화가 보여 주고,
 * 사용자가 알아야 하는 결과(충돌 사본 · 새 버전 보류 · 화면 반영 실패)만 알린다
 */
export async function runAutoSync(): Promise<void> {
  const t = msg().settings.sync;
  const result = await syncStore.getState().syncNow(t.conflictSuffix);
  if (!result) return;
  if (result.conflictCopies || result.blocked) toast(t.nowDone(result));
  if (syncStore.getState().errorCode === APPLY_FAILED) toast.error(syncErrorText(APPLY_FAILED));
}
