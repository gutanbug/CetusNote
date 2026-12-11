/**
 * 자동 동기화 시점 (SYNC-04, docs/product/sync.md §6.2).
 * 언제 받기·올리기를 할지만 정한다. 실제 동기화(`run`)와 시계·타이머는 주입받아 UI 없이 테스트한다.
 *
 * - 편집이 10초 멈추면 올린다. 계속 편집 중이면 첫 편집부터 60초마다 한 번 올린다.
 * - 페이지를 떠날 때 · 창이 포커스를 잃을 때: 남은 올리기를 바로 한다.
 * - 창 포커스 복귀 · 60초마다: 받는다(받기와 올리기는 한 사이클이라 남은 편집도 함께 올라간다).
 * - 페이지를 열 때: 마지막 동기화가 조금 지났으면 받는다.
 * - 한 번에 하나만 돈다. 도는 중에 또 요청이 오면 끝난 뒤 한 번 더 돈다.
 */

/** 편집이 멈춘 뒤 올리기까지 */
export const AUTO_IDLE_MS = 10_000;
/** 계속 편집 중일 때 올리는 간격의 상한 */
export const AUTO_MAX_WAIT_MS = 60_000;
/** 보이는 동안 받는 간격 */
export const AUTO_POLL_MS = 60_000;
/** 페이지 열기·포커스 복귀로 받기 전에, 마지막 동기화에서 지나야 하는 시간 (연달아 도는 것을 막는다) */
export const AUTO_RECENT_MS = 5_000;

export type AutoReason = "start" | "idle" | "max-wait" | "leave" | "focus" | "poll" | "open";

export type AutoSyncDeps = {
  /** 지금 자동 동기화를 해도 되는가 (연결 · 처음 맞추기 끝남 · 워크스페이스 준비) */
  canSync: () => boolean;
  /** 동기화 한 번 (저장 → 받기 → 올리기 → 화면 반영). 던져도 스케줄러는 계속 돈다 */
  run: (reason: AutoReason) => Promise<unknown>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

export type AutoSync = {
  /** 앱 시작 · 워크스페이스 열기 */
  start(): Promise<void>;
  /** 이 기기에서 페이지가 바뀌었다 */
  noteEdit(): void;
  /** 페이지를 떠남 · 창이 포커스를 잃음: 남은 올리기를 바로 */
  noteLeave(): Promise<void>;
  /** 창 포커스 복귀 */
  noteFocus(): Promise<void>;
  /** 보이는 동안 주기적으로 */
  notePoll(): Promise<void>;
  /** 페이지를 열었다 */
  noteOpen(): Promise<void>;
  /** 종료 전: 남은 올리기가 있으면 한 번 (도는 중이면 그것을 기다린다) */
  flushForQuit(): Promise<void>;
  /** 남은 올리기가 있는가 (테스트·종료용) */
  isDirty(): boolean;
  dispose(): void;
};

export function createAutoSync(deps: AutoSyncDeps): AutoSync {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));

  /** 마지막 동기화 이후 첫 편집 시각. 편집이 없으면 null */
  let dirtySince: number | null = null;
  let idleTimer: unknown = null;
  let lastRunAt = -Infinity;
  let running: Promise<void> | null = null;
  /** 도는 중에 들어온 요청 — 끝나면 한 번 더 돈다 */
  let again: AutoReason | null = null;
  let disposed = false;

  const stopIdle = () => {
    if (idleTimer !== null) clearTimer(idleTimer);
    idleTimer = null;
  };

  const trigger = (reason: AutoReason): Promise<void> => {
    if (disposed || !deps.canSync()) return running ?? Promise.resolve();
    if (running) {
      again = reason;
      return running;
    }
    stopIdle();
    // 이 사이클이 지금까지의 편집을 올린다. 도는 중 편집은 다시 표시된다
    dirtySince = null;
    running = (async () => {
      try {
        await deps.run(reason);
      } catch {
        // 다음 시점에 다시 한다
      } finally {
        lastRunAt = now();
        running = null;
      }
      if (again && !disposed) {
        const next = again;
        again = null;
        await trigger(next);
      }
    })();
    return running;
  };

  const recent = () => now() - lastRunAt < AUTO_RECENT_MS;

  return {
    start: () => trigger("start"),
    noteEdit() {
      if (disposed) return;
      const t = now();
      dirtySince ??= t;
      stopIdle();
      // 계속 편집 중이어도 첫 편집에서 60초가 지나면 올린다
      if (t - dirtySince >= AUTO_MAX_WAIT_MS) {
        void trigger("max-wait");
        return;
      }
      const wait = Math.min(AUTO_IDLE_MS, dirtySince + AUTO_MAX_WAIT_MS - t);
      idleTimer = setTimer(() => {
        idleTimer = null;
        void trigger("idle");
      }, wait);
    },
    noteLeave() {
      return dirtySince === null ? (running ?? Promise.resolve()) : trigger("leave");
    },
    noteFocus() {
      return recent() ? Promise.resolve() : trigger("focus");
    },
    notePoll() {
      return recent() ? Promise.resolve() : trigger("poll");
    },
    noteOpen() {
      return recent() ? Promise.resolve() : trigger("open");
    },
    async flushForQuit() {
      if (running) await running;
      if (dirtySince !== null) await trigger("leave");
    },
    isDirty: () => dirtySince !== null,
    dispose() {
      disposed = true;
      stopIdle();
    },
  };
}
