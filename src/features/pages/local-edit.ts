/**
 * 이 기기의 편집 알림 (SYNC-04). 페이지가 저장 큐에 들어갈 때마다 부른다.
 * 자동 동기화가 「편집이 10초 멈추면 올리기」를 재는 데 쓴다 — 본문 읽어 오기(지연 로드)는 저장 큐에 들어가지 않으므로 빠진다.
 */
type EditListener = (pageId: string) => void;

const listeners = new Set<EditListener>();

export function notifyLocalEdit(pageId: string): void {
  for (const listener of [...listeners]) listener(pageId);
}

/** 알림을 받는다. 돌려주는 함수로 등록을 푼다 */
export function onLocalEdit(listener: EditListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
