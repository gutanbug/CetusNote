/**
 * 편집 중 힌트 쓰기 (SYNC-05, sync.md §6.3). 편집이 있을 때 이 기기 파일에 `{ pageId, at }`을 적고,
 * 60초에 한 번만 다시 적으며, 2분 동안 입력이 없거나 페이지를 떠나면 지운다.
 * 시계·타이머·전송을 주입받아 단위 테스트한다. 전송 실패는 삼킨다(힌트는 부가 기능이다).
 */
export const EDIT_HINT_REFRESH_MS = 60_000;
export const EDIT_HINT_IDLE_MS = 120_000;

export type EditingHintDeps = {
  /** pageId를 적거나 null로 지운다 (sync_set_editing) */
  send: (pageId: string | null) => unknown;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type EditingHint = {
  /** 편집 입력이 있었다. 다른 페이지의 입력이면 이전 페이지 힌트를 먼저 지운다 */
  noteEdit(pageId: string): void;
  /** 활성 페이지가 바뀌었거나 종료한다. 적어 둔 힌트가 있으면 지운다. 전송이 끝나면 풀리는 Promise */
  clear(): Promise<void>;
};

export function createEditingHint(deps: EditingHintDeps): EditingHint {
  /** 힌트를 적어 둔 페이지 (지금 편집 중) */
  let page: string | null = null;
  let lastSent = -Infinity;
  let idle: unknown = null;
  /** 보낸 순서를 지킨다 (null 다음에 새 id가 오도록) */
  let queue: Promise<void> = Promise.resolve();

  const push = (pageId: string | null): Promise<void> => {
    queue = queue
      .then(() => deps.send(pageId))
      .then(
        () => undefined,
        () => undefined,
      );
    return queue;
  };

  const stopIdle = () => {
    if (idle !== null) deps.clearTimer(idle);
    idle = null;
  };

  const armIdle = () => {
    stopIdle();
    idle = deps.setTimer(() => {
      idle = null;
      void clear();
    }, EDIT_HINT_IDLE_MS);
  };

  const clear = (): Promise<void> => {
    stopIdle();
    if (page === null) return queue;
    page = null;
    lastSent = -Infinity;
    return push(null);
  };

  return {
    noteEdit(pageId) {
      if (page !== null && page !== pageId) void clear();
      page = pageId;
      armIdle();
      const t = deps.now();
      if (t - lastSent >= EDIT_HINT_REFRESH_MS) {
        lastSent = t;
        void push(pageId);
      }
    },
    clear,
  };
}
