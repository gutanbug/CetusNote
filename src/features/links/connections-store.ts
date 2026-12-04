import { createStore } from "zustand/vanilla";
import type { Connection, ConnectionInput, ConnectionKind } from "@/lib/links/connections";
import type { Storage } from "@/lib/storage";
import type { VerifyState } from "@/components/page/connection-form";

/**
 * 외부 서비스 연결 스토어 (SET-08, external-links.md §5). 앱 단위 하나.
 * 목록·확인 상태·「연결하기」 요청을 가진다. 토큰은 저장 계층(키체인)에만 있고 여기 들어오지 않는다.
 * 저장·삭제 뒤의 가져오기 갱신은 `onSaved`가 맡는다 (features/links/index.ts).
 */

/** 「연결하기」로 열린 설정 › 연결이 펼칠 폼 */
export type ConnectRequest = { kind: ConnectionKind; site?: string; seq: number };

export type ConnectionsState = {
  list: Connection[];
  loaded: boolean;
  /** 목록을 읽지 못했다 (저장 계층 오류) */
  loadError: boolean;
  /** 추가·수정 폼의 「연결 확인」 상태. 폼 하나만 열리므로 하나만 둔다 */
  verifyState: VerifyState;
  pending: ConnectRequest | null;
  load(): Promise<void>;
  /** 저장하지 않고 확인만 한다 */
  verify(input: ConnectionInput): Promise<VerifyState>;
  /** 확인한 뒤 저장한다. 성공하면 저장된 연결, 실패하면 null (실패 이유는 `verifyState`에 남는다) */
  save(input: ConnectionInput): Promise<Connection | null>;
  remove(id: string): Promise<boolean>;
  resetVerify(): void;
  /** 「연결하기」 요청을 남긴다 — 설정 탭이 읽고 지운다 */
  connect(req: { kind: ConnectionKind; site?: string }): void;
  takeConnect(): ConnectRequest | null;
};

export type ConnectionsDeps = {
  storage: Pick<
    Storage,
    "listConnections" | "verifyConnection" | "saveConnection" | "removeConnection"
  >;
  /** 저장이 끝난 뒤 (추가 · 수정) — 가져오기 재요청에 쓴다 */
  onSaved?: (connection: Connection) => void;
  /** 삭제가 끝난 뒤 — 지금은 아무것도 다시 가져오지 않는다 (§5.2) */
  onRemoved?: (connection: Connection) => void;
};

const IDLE: VerifyState = { status: "idle" };

export function createConnectionsStore(deps: ConnectionsDeps) {
  let seq = 0;
  return createStore<ConnectionsState>()((set, get) => ({
    list: [],
    loaded: false,
    loadError: false,
    verifyState: IDLE,
    pending: null,

    async load() {
      try {
        const list = await deps.storage.listConnections();
        set({ list, loaded: true, loadError: false });
      } catch {
        set({ loaded: true, loadError: true });
      }
    },

    async verify(input) {
      set({ verifyState: { status: "verifying" } });
      const result = await deps.storage.verifyConnection(input);
      const next: VerifyState = result.ok
        ? { status: "verified", account: result.account }
        : { status: "failed", reason: result.reason };
      set({ verifyState: next });
      return next;
    },

    async save(input) {
      // GitHub 연결은 하나만 둔다 (추가일 때만 확인 — 수정은 같은 항목이다)
      const { list } = get();
      if (input.kind === "github" && !input.id && list.some((c) => c.kind === "github")) {
        set({ verifyState: { status: "failed", reason: "invalid" } });
        return null;
      }
      set({ verifyState: { status: "verifying" } });
      const result = await deps.storage.saveConnection(input);
      if (!result.ok) {
        set({ verifyState: { status: "failed", reason: result.reason } });
        return null;
      }
      const saved = result.connection;
      const exists = get().list.some((c) => c.id === saved.id);
      set({
        list: exists
          ? get().list.map((c) => (c.id === saved.id ? saved : c))
          : [...get().list, saved],
        verifyState: IDLE,
      });
      deps.onSaved?.(saved);
      return saved;
    },

    async remove(id) {
      const target = get().list.find((c) => c.id === id);
      try {
        await deps.storage.removeConnection(id);
      } catch {
        return false;
      }
      set({ list: get().list.filter((c) => c.id !== id) });
      if (target) deps.onRemoved?.(target);
      return true;
    },

    resetVerify() {
      set({ verifyState: IDLE });
    },

    connect(req) {
      seq += 1;
      set({ pending: { ...req, seq } });
    },

    takeConnect() {
      const p = get().pending;
      if (p) set({ pending: null });
      return p;
    },
  }));
}

export type ConnectionsStore = ReturnType<typeof createConnectionsStore>;
