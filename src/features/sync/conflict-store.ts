import { createStore } from "zustand/vanilla";
import {
  StorageError,
  type ConflictPick,
  type ConflictSession,
  type ConflictWholePage,
  type Page,
  type Storage,
} from "@/lib/storage/types";

/**
 * 충돌 해결 스토어 (SYNC-07, sync.md §11.2–11.3). 해결 화면과 페이지 보기가 읽는다.
 * 세션은 페이지마다 하나이고, 저장 전 고른 값(picks)은 세션 안에 있다. 「나중에」는 고른 값만 저장하고 닫는다.
 */

export type ConflictView = "merged" | "compare";

export type ConflictDeps = Pick<
  Storage,
  "syncConflictOpen" | "syncConflictSavePicks" | "syncConflictResolve"
>;

/** 화면이 넘기는 연결점. 앱에서는 동기화 상태 다시 읽기와 바깥 변경 반영(페이지 스토어)을 잇는다 */
export type ConflictHooks = {
  /** 충돌 목록(동기화 상태)을 다시 읽는다 */
  refreshSync: () => Promise<unknown>;
  /** 해결 저장으로 바뀐 페이지(원본·휴지통으로 간 사본)를 화면에 반영한다 */
  applyOutside: (pageIds: string[]) => Promise<unknown>;
};

export type ConflictState = {
  /** 해결 화면을 연 페이지 id. 페이지 보기는 여기 든 페이지를 해결 화면으로 그린다 */
  resolving: Set<string>;
  /** 페이지별 세션 (resolving에 든 페이지만) */
  sessions: Record<string, ConflictSession>;
  /** 합친 결과 / 비교 보기 (해결 화면 안에서) */
  view: ConflictView;
  /** 열기·저장·나중에가 도는 중 */
  busy: boolean;
  errorCode: string | null;
  /** 마지막 저장이 이 기기 파일이 바뀌어 낡은 화면을 버렸는가 (새 세션을 보여 준다) */
  localChanged: boolean;
  /** 해결 화면을 연다. 충돌이 없으면 false (목록을 다시 읽는다) */
  open(pageId: string): Promise<boolean>;
  /** 한 충돌에 고른 값을 둔다 (저장하지 않는다) */
  pick(pageId: string, path: string, pick: ConflictPick): void;
  /** 모든 충돌을 같은 쪽으로 고른다 */
  pickAll(pageId: string, choice: "ours" | "theirs"): void;
  setView(view: ConflictView): void;
  /** 고른 값을 저장하고 화면을 닫는다 (충돌은 그대로 남는다) */
  later(pageId: string): Promise<boolean>;
  /**
   * 해결을 저장한다. page는 고른 값을 반영한 최종 페이지, 페이지 전체 충돌이면 wholePage를 준다.
   * 새 충돌이 남으면 화면을 닫지 않고 그 세션으로 바꾼다. 해결되면 닫는다
   */
  save(pageId: string, page: Page | null, wholePage?: ConflictWholePage): Promise<boolean>;
  clearError(): void;
};

const codeOf = (e: unknown): string => (e instanceof StorageError ? e.code : "io");

/** 해결 화면에서 고른 값 (세션의 picks). 세션이 없으면 빈 객체 */
export const picksOf = (state: Pick<ConflictState, "sessions">, pageId: string) =>
  state.sessions[pageId]?.picks ?? {};

export function createConflictStore(storage: ConflictDeps, hooks: ConflictHooks) {
  /** 연결점은 실패해도 해결 결과를 되돌리지 않는다 */
  const safely = (task: () => Promise<unknown>) =>
    task().then(
      () => undefined,
      () => undefined,
    );

  return createStore<ConflictState>()((set, get) => {
    const close = (pageId: string) => {
      const resolving = new Set(get().resolving);
      resolving.delete(pageId);
      const sessions = { ...get().sessions };
      delete sessions[pageId];
      set({ resolving, sessions });
    };

    return {
      resolving: new Set<string>(),
      sessions: {},
      view: "merged",
      busy: false,
      errorCode: null,
      localChanged: false,

      async open(pageId) {
        set({ busy: true, errorCode: null });
        try {
          const session = await storage.syncConflictOpen(pageId);
          if (!session) {
            close(pageId);
            set({ busy: false });
            await safely(hooks.refreshSync);
            return false;
          }
          const resolving = new Set(get().resolving);
          resolving.add(pageId);
          set({
            busy: false,
            resolving,
            sessions: { ...get().sessions, [pageId]: session },
            view: "merged",
          });
          return true;
        } catch (e) {
          set({ busy: false, errorCode: codeOf(e) });
          return false;
        }
      },

      pick(pageId, path, pick) {
        const session = get().sessions[pageId];
        if (!session) return;
        set({
          sessions: {
            ...get().sessions,
            [pageId]: { ...session, picks: { ...session.picks, [path]: pick } },
          },
        });
      },

      pickAll(pageId, choice) {
        const session = get().sessions[pageId];
        if (!session) return;
        const picks = Object.fromEntries(
          session.conflicts.map((c) => [c.path, { choice } as ConflictPick]),
        );
        set({ sessions: { ...get().sessions, [pageId]: { ...session, picks } } });
      },

      setView(view) {
        set({ view });
      },

      async later(pageId) {
        const session = get().sessions[pageId];
        if (!session) {
          close(pageId);
          return true;
        }
        set({ busy: true, errorCode: null });
        try {
          await storage.syncConflictSavePicks(pageId, session.picks);
          close(pageId);
          set({ busy: false });
          return true;
        } catch (e) {
          set({ busy: false, errorCode: codeOf(e) });
          return false;
        }
      },

      async save(pageId, page, wholePage) {
        if (get().busy) return false;
        set({ busy: true, errorCode: null, localChanged: false });
        try {
          const result = await storage.syncConflictResolve({ pageId, page, wholePage });
          if (!result.resolved && result.session) {
            // 원격이 그사이 바뀌어 새 충돌이 남았다. 화면은 닫지 않고 새 세션을 보여 준다
            set({
              busy: false,
              localChanged: result.localChanged,
              sessions: { ...get().sessions, [pageId]: result.session },
            });
            return false;
          }
          close(pageId);
          set({ busy: false });
          await safely(() => hooks.applyOutside([...new Set([pageId, ...result.changed])]));
          await safely(hooks.refreshSync);
          return true;
        } catch (e) {
          set({ busy: false, errorCode: codeOf(e) });
          return false;
        }
      },

      clearError() {
        set({ errorCode: null });
      },
    };
  });
}
