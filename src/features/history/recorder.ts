import type { Page, Storage } from "@/lib/storage";
import { currentWorkspaceGeneration } from "@/features/workspace/generation";

/** 자동 스냅샷 간격 (DATA-09): 페이지마다 최대 10분에 한 번 */
export const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

/** 시간 — 테스트에서 가짜 시계로 바꾼다 */
export type HistoryClock = {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const systemClock: HistoryClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * 내용이 아닌 속성은 "내용이 바뀜"으로 치지 않는다. JSON 직렬화 대치 함수로 해당 속성만 null로 본다.
 * - 외부 링크 칩·카드의 스냅숏 · 가져온 시각 (external-links §4)
 * - 코드 블록의 그림 보기(`view`) — 글자가 같으면 보기만 바꿔도 버전이 늘지 않는다 (embeds §4)
 */
function volatileLinkAttrs(_key: string, value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const node = value as { type?: unknown; attrs?: Record<string, unknown> };
  if (!node.attrs) return value;
  if (node.type === "codeBlock") return { ...node, attrs: { ...node.attrs, view: null } };
  // 웹 임베드(EDIT-46): 주소와 서비스만 비교한다. 제목 · 높이 · 불러온 상태는 버전을 늘리지 않는다
  if (node.type === "embed")
    return { ...node, attrs: { url: node.attrs.url, provider: node.attrs.provider } };
  if (node.type !== "linkChip" && node.type !== "linkCard") return value;
  return { ...node, attrs: { ...node.attrs, snapshot: null, fetchedAt: null } };
}

/**
 * 내용 지문: 제목·아이콘·본문 JSON의 cyrb53 해시 + 길이.
 * 바뀌었는지만 보는 용도라 충돌하면 스냅샷 한 번을 건너뛸 뿐이다.
 */
export function fingerprint(page: Pick<Page, "title" | "icon" | "content">): string {
  const s = JSON.stringify([page.title, page.icon, page.content], volatileLinkAttrs);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `${hash.toString(36)}:${s.length}`;
}

export type HistoryRecorder = {
  /** 저장된 페이지를 본다. 내용이 바뀌었고 10분이 지났으면 바로, 아니면 그 시각에 맞춰 한 번 남긴다 */
  observe(page: Page): void;
  /** 지금 남긴다(되돌리기·휴지통 전). 마지막 스냅샷과 같으면 건너뛴다. 남겼거나 같으면 true */
  snapshot(page: Page): Promise<boolean>;
  /** 이 내용을 방금 되돌렸다 — 되돌린 버전을 기준으로 삼아 바로 다시 남기지 않는다 */
  markSaved(page: Page): void;
  /** 페이지를 영구 삭제했다 — 예약된 스냅샷을 지운다 */
  cancel(pageId: string): void;
};

type Track = {
  /** 마지막으로 남긴 내용의 지문 */
  hash: string | null;
  /** 마지막으로 남긴 시각 */
  at: number | null;
  timer: unknown;
  /** 한 페이지의 스냅샷은 차례로 — 같은 내용이면 뒤의 것은 건너뛴다 */
  chain: Promise<boolean>;
  /** 마지막으로 파일에 쓴 내용 (observe로 받은 것). 예약 스냅샷은 이것만 남긴다 */
  written: Page | null;
};

/** 스냅샷 정책 (DATA-09). 페이지 파일을 쓸 때마다 observe를 부른다 */
export function createHistoryRecorder({
  storage,
  latest,
  clock = systemClock,
  intervalMs = SNAPSHOT_INTERVAL_MS,
  generation = currentWorkspaceGeneration,
}: {
  storage: Pick<Storage, "saveVersion">;
  /** 지금 메모리의 페이지. 예약된 스냅샷은 이 페이지가 아직 있는지만 본다 (내용은 쓴 것을 쓴다) */
  latest: (pageId: string) => Page | undefined;
  clock?: HistoryClock;
  intervalMs?: number;
  /** 워크스페이스 세대 (DATA-03). 예약 시점과 기록 시점의 세대가 다르면 남기지 않는다 */
  generation?: () => number;
}): HistoryRecorder {
  const tracks = new Map<string, Track>();
  const track = (id: string): Track => {
    let t = tracks.get(id);
    if (!t) {
      t = {
        hash: null,
        at: null,
        timer: undefined,
        chain: Promise.resolve(true),
        written: null,
      };
      tracks.set(id, t);
    }
    return t;
  };
  const clearTimer = (t: Track) => {
    if (t.timer !== undefined) clock.clearTimeout(t.timer);
    t.timer = undefined;
  };
  /** 문서만 남긴다 — 폴더·컬렉션은 본문이 없어 뺀다 */
  const eligible = (p: Page) => p.kind === "page";

  const take = (id: string, page: Page, fp: string): Promise<boolean> => {
    const t = track(id);
    // 요청한 시점의 워크스페이스에 남긴다. 기다리는 사이 워크스페이스가 바뀌었으면 옛 폴더에 쓰지 않는다
    const gen = generation();
    t.chain = t.chain.then(async () => {
      if (gen !== generation()) return false;
      if (fp === t.hash) return true;
      try {
        await storage.saveVersion(page);
        t.hash = fp;
        t.at = clock.now();
        // 방금 남겼으니 예약은 다시 계산한다
        clearTimer(t);
        return true;
      } catch {
        return false;
      }
    });
    return t.chain;
  };

  return {
    observe(page) {
      if (!eligible(page) || page.trashedAt) return;
      const t = track(page.id);
      // 방금 쓴 내용이다 — 예약 시각에 이 내용을 남긴다
      t.written = page;
      const fp = fingerprint(page);
      if (fp === t.hash) return;
      const now = clock.now();
      if (t.at === null || now - t.at >= intervalMs) {
        void take(page.id, page, fp);
        return;
      }
      if (t.timer === undefined) {
        const gen = generation();
        t.timer = clock.setTimeout(
          () => {
            t.timer = undefined;
            // 예약한 뒤 워크스페이스가 바뀌었으면 옛 워크스페이스의 내용이므로 버린다
            if (gen !== generation() || !latest(page.id)) return;
            const w = t.written;
            if (w && eligible(w) && !w.trashedAt) void take(page.id, w, fingerprint(w));
          },
          t.at + intervalMs - now,
        );
      }
    },
    snapshot(page) {
      if (!eligible(page)) return Promise.resolve(true);
      return take(page.id, page, fingerprint(page));
    },
    markSaved(page) {
      const t = track(page.id);
      t.hash = fingerprint(page);
      t.at = clock.now();
      clearTimer(t);
    },
    cancel(pageId) {
      const t = tracks.get(pageId);
      if (t) clearTimer(t);
      tracks.delete(pageId);
    },
  };
}
