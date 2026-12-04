// 외부 링크 가져오기 스케줄러 (external-links.md §4). 프레임워크·저장소 없이 fetch와 시계를 주입받는다.
// 에디터 노드 뷰는 get/subscribe로 읽고, request로 요청한다. 저장은 onSnapshot이 맡는다.

import type { LinkSnapshot, LinkState } from "./types";

export type LinkFailReasonLike =
  "unauthorized" | "forbidden" | "notFound" | "network" | "rateLimited" | "unsupported" | "invalid";

/** lib/storage의 LinkFetchResult와 같은 모양 (구조적으로 호환) */
export type LinkFetchOutcome =
  | { ok: true; snapshot: LinkSnapshot }
  | { ok: false; reason: LinkFailReasonLike; retryAfter?: number };

export type LinkRuntime = { state: LinkState; refreshing: boolean };

/**
 * §4 결과 → 상태 표. 스냅숏이 있으면 실패는 stale(네트워크 계열) 또는 같은 권한 상태,
 * 없으면 error. 표에 없는 unsupported · invalid는 네트워크 계열처럼 본다(결정: 다시 시도 가능한 쪽).
 */
export function stateFromOutcome(outcome: LinkFetchOutcome, hasSnapshot: boolean): LinkState {
  if (outcome.ok) return "resolved";
  switch (outcome.reason) {
    case "unauthorized":
      return "unauthorized";
    case "forbidden":
      return "forbidden";
    case "notFound":
      return "notFound";
    default:
      return hasSnapshot ? "stale" : "error";
  }
}

export type LinkLoaderOptions = {
  fetch: (url: string) => Promise<LinkFetchOutcome>;
  /** 스냅숏 저장 등록. fetchedAt은 ISO 문자열 */
  onSnapshot: (url: string, snapshot: LinkSnapshot, fetchedAt: string) => void;
  /** 페이지에 이미 있는 스냅숏 (상태 계산용). 없으면 null */
  knownSnapshot?: (url: string) => LinkSnapshot | null;
  /** 현재 시각 (ms). 테스트에서 주입 */
  now?: () => number;
  /** 429 재시도 대기. 기본은 setTimeout */
  sleep?: (ms: number) => Promise<void>;
  /** Retry-After가 없을 때 기다릴 시간 (ms) */
  defaultRetryMs?: number;
  /** 동시 요청 상한 (§4: 4) */
  maxConcurrent?: number;
};

export type LinkLoader = {
  get(url: string): LinkRuntime | undefined;
  subscribe(listener: () => void): () => void;
  /** 가져오기 요청. 같은 URL이 진행 중이면 합치고, force가 아니면 이미 본 URL은 건너뛴다 */
  request(url: string, opts?: { force?: boolean }): void;
  /** 테스트·정리용: 대기 중인 요청을 버린다 (진행 중 요청은 끝까지 간다) */
  readonly pendingCount: number;
};

type Entry = LinkRuntime;

export function createLinkLoader(opts: LinkLoaderOptions): LinkLoader {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxConcurrent = opts.maxConcurrent ?? 4;
  const defaultRetryMs = opts.defaultRetryMs ?? 1000;

  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const inFlight = new Set<string>();
  const queue: string[] = [];
  const localSnapshots = new Map<string, LinkSnapshot>();
  let active = 0;

  const emit = () => listeners.forEach((l) => l());

  const hasSnapshot = (url: string) =>
    localSnapshots.has(url) || (opts.knownSnapshot?.(url) ?? null) !== null;

  const setEntry = (url: string, next: Entry) => {
    const prev = entries.get(url);
    if (prev && prev.state === next.state && prev.refreshing === next.refreshing) return;
    entries.set(url, next);
    emit();
  };

  async function run(url: string) {
    const prev = entries.get(url);
    setEntry(url, {
      state: prev?.state ?? (hasSnapshot(url) ? "resolved" : "loading"),
      refreshing: true,
    });
    let outcome: LinkFetchOutcome;
    try {
      outcome = await opts.fetch(url);
      if (!outcome.ok && outcome.reason === "rateLimited") {
        await sleep(outcome.retryAfter !== undefined ? outcome.retryAfter * 1000 : defaultRetryMs);
        outcome = await opts.fetch(url);
      }
    } catch {
      outcome = { ok: false, reason: "network" };
    }
    if (outcome.ok) {
      const fetchedAt = new Date(now()).toISOString();
      localSnapshots.set(url, outcome.snapshot);
      opts.onSnapshot(url, outcome.snapshot, fetchedAt);
    }
    setEntry(url, { state: stateFromOutcome(outcome, hasSnapshot(url)), refreshing: false });
  }

  function pump() {
    while (active < maxConcurrent && queue.length > 0) {
      const url = queue.shift()!;
      active += 1;
      run(url).finally(() => {
        active -= 1;
        inFlight.delete(url);
        pump();
      });
    }
  }

  return {
    get: (url) => entries.get(url),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    request(url, { force = false } = {}) {
      if (inFlight.has(url)) return;
      if (!force && entries.has(url)) return;
      inFlight.add(url);
      queue.push(url);
      pump();
    },
    get pendingCount() {
      return queue.length;
    },
  };
}
