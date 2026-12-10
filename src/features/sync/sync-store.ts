import { createStore } from "zustand/vanilla";
import { StorageError, type Storage, type SyncProbe, type SyncStatus } from "@/lib/storage/types";

/**
 * 폴더 동기화 스토어 (SYNC-01, docs/product/sync.md §9). 설정 › 동기화 탭이 읽는다.
 * 실패하면 `errorCode`에 sync_* 코드(또는 "io")를 남기고, 화면이 문구로 바꾼다.
 */

export type SyncState = {
  /** 처음 읽기 전에는 null */
  status: SyncStatus | null;
  /** 마지막으로 고른 폴더의 검사 결과 (연결하지 않은 상태에서 쓴다) */
  probe: SyncProbe | null;
  loading: boolean;
  errorCode: string | null;
  load(): Promise<void>;
  /** 폴더 고르기. 취소하면 이전 검사 결과를 그대로 둔다 */
  pick(): Promise<void>;
  /** 고른 폴더에 연결한다. 검사를 통과한 폴더만 쓴다 */
  connect(deviceName: string): Promise<boolean>;
  rename(name: string): Promise<boolean>;
  disconnect(): Promise<boolean>;
  clearError(): void;
};

export type SyncDeps = Pick<
  Storage,
  "syncStatus" | "syncPickRemote" | "syncConnect" | "syncRenameDevice" | "syncDisconnect"
>;

const codeOf = (e: unknown): string => (e instanceof StorageError ? e.code : "io");

export function createSyncStore(storage: SyncDeps) {
  return createStore<SyncState>()((set, get) => {
    /** 명령 하나를 실행한다. 실패하면 코드만 남기고 false */
    const run = async (task: () => Promise<SyncStatus | null>): Promise<boolean> => {
      set({ loading: true, errorCode: null });
      try {
        const next = await task();
        if (next) set({ status: next, probe: next.connected ? null : get().probe });
        set({ loading: false });
        return !!next;
      } catch (e) {
        set({ loading: false, errorCode: codeOf(e) });
        return false;
      }
    };

    return {
      status: null,
      probe: null,
      loading: false,
      errorCode: null,
      async load() {
        await run(() => storage.syncStatus());
      },
      async pick() {
        set({ loading: true, errorCode: null });
        try {
          const probe = await storage.syncPickRemote();
          set({ loading: false, ...(probe ? { probe } : {}) });
        } catch (e) {
          set({ loading: false, errorCode: codeOf(e) });
        }
      },
      async connect(deviceName) {
        const probe = get().probe;
        if (!probe?.ok) return false;
        return run(() => storage.syncConnect(probe.path, deviceName));
      },
      async rename(name) {
        return run(() => storage.syncRenameDevice(name));
      },
      async disconnect() {
        return run(() => storage.syncDisconnect());
      },
      clearError() {
        set({ errorCode: null });
      },
    };
  });
}
