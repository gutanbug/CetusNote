import { createStore } from "zustand/vanilla";
import { PAGE_SCHEMA_VERSION } from "@/lib/storage/schema";
import { nextConvertTotal } from "./encryption";
import {
  StorageError,
  type Storage,
  type SyncFirstPlan,
  type SyncFirstResult,
  type SyncNowResult,
  type SyncProbe,
  type SyncStatus,
} from "@/lib/storage/types";

/**
 * 폴더 동기화 스토어 (SYNC-01, docs/product/sync.md §9). 설정 › 동기화 탭이 읽는다.
 * 실패하면 `errorCode`에 sync_* 코드(또는 "io")를 남기고, 화면이 문구로 바꾼다.
 */

export type SyncState = {
  /** 처음 읽기 전에는 null */
  status: SyncStatus | null;
  /** 마지막으로 고른 폴더의 검사 결과 (연결하지 않은 상태에서 쓴다) */
  probe: SyncProbe | null;
  /** 처음 맞추기 계획 (SYNC-02). 확인 창을 열 때 다시 읽는다 */
  firstPlan: SyncFirstPlan | null;
  loading: boolean;
  errorCode: string | null;
  /** 암호화 변환의 전체 파일 수 (진행률용). 변환이 끝나면 0 (SYNC-09) */
  convertTotal: number;
  load(): Promise<void>;
  /** 폴더 고르기. 취소하면 이전 검사 결과를 그대로 둔다 */
  pick(): Promise<void>;
  /**
   * 고른 폴더에 연결한다. 검사를 통과한 폴더만 쓴다.
   * workspaceId가 있으면 그 워크스페이스에 합류하고, 없으면 새 워크스페이스를 만든다
   */
  connect(
    deviceName: string,
    workspaceId?: string | null,
    passphrase?: string | null,
  ): Promise<boolean>;
  /** 암호로 원격을 푼다 (SYNC-09). 틀리면 false와 sync_key_wrong */
  unlock(passphrase: string): Promise<boolean>;
  /** 원격 암호화를 켠다 (SYNC-09). 짧으면 sync_passphrase_short */
  enableEncryption(passphrase: string): Promise<boolean>;
  /** 원격 암호화를 끈다 (SYNC-09) */
  disableEncryption(): Promise<boolean>;
  /** 암호를 바꾼다 (SYNC-09) */
  changePassphrase(passphrase: string): Promise<boolean>;
  rename(name: string): Promise<boolean>;
  /** 원격 기기 목록에서 기기 한 대를 뺀다 (SYNC-08). 실패하면 errorCode를 남긴다 */
  removeDevice(deviceId: string): Promise<boolean>;
  disconnect(): Promise<boolean>;
  /** 처음 맞추기 계획을 읽는다 (쓰지 않는다). 실패하면 null */
  plan(): Promise<SyncFirstPlan | null>;
  /**
   * 처음 맞추기를 실행한다 (SYNC-02). 먼저 페이지 저장을 모두 쓰고, 끝나면 바깥 변경 확인으로 화면에 반영한다.
   * 성공하면 결과를 돌려주고 연결 상태를 다시 읽는다(initialized). 실패하면 null
   */
  runFirst(conflictSuffix: string): Promise<SyncFirstResult | null>;
  /** 지금 동기화가 도는 중인가 (SYNC-03). 설정 버튼과 다른 동작을 따로 막는다 */
  syncing: boolean;
  /**
   * 지금 동기화 (SYNC-03): 저장을 모두 쓴 뒤 받기·올리기를 하고, 받은 페이지를 바깥 변경 경로로 반영한다.
   * 이미 도는 중이면 null. 실패하면 null과 errorCode
   */
  syncNow(conflictSuffix: string): Promise<SyncNowResult | null>;
  clearError(): void;
};

/** 동기화가 페이지 폴더에 쓰거나 지운 페이지 id (처음 맞추기·지금 동기화 공통) */
export type SyncWrites = Pick<SyncFirstResult, "written" | "removed"> &
  Partial<Pick<SyncNowResult, "metaChanged" | "remindersChanged">>;

export type SyncDeps = Pick<
  Storage,
  | "syncStatus"
  | "syncPickRemote"
  | "syncConnect"
  | "syncRenameDevice"
  | "syncRemoveDevice"
  | "syncDisconnect"
  | "syncFirstPlan"
  | "syncFirstRun"
  | "syncNow"
  | "syncUnlock"
  | "syncEncryptionEnable"
  | "syncEncryptionDisable"
  | "syncChangePassphrase"
>;

/** 화면이 넘기는 연결점. 앱에서는 페이지 저장과 바깥 변경 확인(features/app)을 잇는다 */
export type SyncHooks = {
  /** 남은 페이지 저장을 모두 쓴다. false면 처음 맞추기를 시작하지 않는다 */
  flush: () => Promise<boolean>;
  /** 동기화가 새로 쓰거나 지운 페이지를 화면(페이지 스토어)에 반영한다 */
  applyOutside: (result: SyncWrites) => Promise<unknown>;
};

const noHooks: SyncHooks = {
  flush: async () => true,
  applyOutside: async () => undefined,
};

const codeOf = (e: unknown): string => (e instanceof StorageError ? e.code : "io");

/** 받은 상태를 스토어 값으로: 연결 상태와 변환 진행률 전체 수를 함께 갱신한다 */
const withStatus = (prevTotal: number, status: SyncStatus) => ({
  status,
  convertTotal: nextConvertTotal(prevTotal, status.encryption),
});

/**
 * 동기화는 끝났지만 받은 페이지를 화면에 반영하지 못했을 때의 errorCode.
 * 동작은 성공(결과를 돌려준다)이고, 화면이 「다시 열면 보여요」를 알린다
 */
export const APPLY_FAILED = "sync_apply_failed";

export function createSyncStore(storage: SyncDeps, hooks: SyncHooks = noHooks) {
  /** 화면 반영. 실패하면 false (던지지 않는다) */
  const applyQuietly = (result: SyncWrites) =>
    hooks.applyOutside(result).then(
      () => true,
      () => false,
    );

  return createStore<SyncState>()((set, get) => {
    /** 명령 하나를 실행한다. 실패하면 코드만 남기고 false */
    const run = async (task: () => Promise<SyncStatus | null>): Promise<boolean> => {
      set({ loading: true, errorCode: null });
      try {
        const next = await task();
        if (next)
          set({
            ...withStatus(get().convertTotal, next),
            probe: next.connected ? null : get().probe,
          });
        set({ loading: false });
        return !!next;
      } catch (e) {
        set({ loading: false, errorCode: codeOf(e) });
        return false;
      }
    };

    return {
      status: null,
      convertTotal: 0,
      probe: null,
      firstPlan: null,
      loading: false,
      syncing: false,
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
      async connect(deviceName, workspaceId, passphrase) {
        const probe = get().probe;
        if (!probe?.ok) return false;
        return run(() =>
          storage.syncConnect(probe.path, deviceName, workspaceId ?? null, passphrase ?? null),
        );
      },
      async unlock(passphrase) {
        return run(() => storage.syncUnlock(passphrase));
      },
      async enableEncryption(passphrase) {
        return run(() => storage.syncEncryptionEnable(passphrase));
      },
      async disableEncryption() {
        return run(() => storage.syncEncryptionDisable());
      },
      async changePassphrase(passphrase) {
        return run(() => storage.syncChangePassphrase(passphrase));
      },
      async rename(name) {
        return run(() => storage.syncRenameDevice(name));
      },
      async removeDevice(deviceId) {
        return run(() => storage.syncRemoveDevice(deviceId));
      },
      async disconnect() {
        return run(() => storage.syncDisconnect());
      },
      async plan() {
        set({ loading: true, errorCode: null, firstPlan: null });
        try {
          const plan = await storage.syncFirstPlan();
          set({ loading: false, firstPlan: plan });
          return plan;
        } catch (e) {
          set({ loading: false, errorCode: codeOf(e) });
          return null;
        }
      },
      async runFirst(conflictSuffix) {
        // 두 번 눌러도 한 번만 돈다 — 같은 내용을 두 번 올리거나 충돌 사본을 겹쳐 만들지 않게
        if (get().loading) return null;
        set({ loading: true, errorCode: null });
        try {
          // 저장이 남아 있으면 오래된 내용을 올리게 된다. 저장을 끝낸 뒤에만 시작한다
          if (!(await hooks.flush())) {
            set({ loading: false, errorCode: "io" });
            return null;
          }
          const result = await storage.syncFirstRun({
            maxSchema: PAGE_SCHEMA_VERSION,
            conflictSuffix,
          });
          // 받은 내용을 화면에 반영한다. 파일은 이미 맞춰졌으므로 실패해도 결과는 돌려주고 알리기만 한다
          // 처음 맞추기는 메타·알림도 합치므로(SYNC-08) 둘 다 다시 읽는다
          const applied = await applyQuietly({
            ...result,
            metaChanged: true,
            remindersChanged: true,
          });
          const fresh = await storage.syncStatus().catch(() => null);
          set({
            loading: false,
            firstPlan: null,
            errorCode: applied ? null : APPLY_FAILED,
            ...(fresh ? withStatus(get().convertTotal, fresh) : {}),
          });
          return result;
        } catch (e) {
          set({ loading: false, errorCode: codeOf(e) });
          return null;
        }
      },
      async syncNow(conflictSuffix) {
        // 처음 맞추기·다른 동기화와 겹치지 않게 한다
        if (get().syncing || get().loading) return null;
        set({ syncing: true, errorCode: null });
        try {
          if (!(await hooks.flush())) {
            set({ syncing: false, errorCode: "io" });
            return null;
          }
          const result = await storage.syncNow({ maxSchema: PAGE_SCHEMA_VERSION, conflictSuffix });
          const applied = await applyQuietly(result);
          const fresh = await storage.syncStatus().catch(() => null);
          set({
            syncing: false,
            errorCode: applied ? null : APPLY_FAILED,
            ...(fresh ? withStatus(get().convertTotal, fresh) : {}),
          });
          return result;
        } catch (e) {
          set({ syncing: false, errorCode: codeOf(e) });
          return null;
        }
      },
      clearError() {
        set({ errorCode: null });
      },
    };
  });
}
