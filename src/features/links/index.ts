import { useStore } from "zustand";
import { toast } from "@/components/ui/toast";
import { msg } from "@/lib/i18n";
import { getStorage } from "@/lib/storage/default";
import { openLink } from "@/lib/storage/open-link";
import { useMainUi } from "@/screens/main/ui-store";
import { createLinkHub } from "./hub";
import type { EmbedHost } from "@/components/editor/embed-node";
import { snapshotLabel } from "@/lib/links/snapshot";
import type { ConnectionsState } from "./connections-store";
import type { LinkReaderState } from "./hub";

/**
 * 외부 링크 기능의 앱 단위 인스턴스 (EDIT-39 · EDIT-40 · SET-08). 화면은 여기서만 가져온다.
 * - `linkPreviewHost`: 에디터(`NoteEditor.linkPreview`)에 넘기는 안정된 객체
 * - `registerLinkEditor`: 페이지 화면이 본문 편집기를 등록한다 (스냅숏 갱신이 자동 저장을 탄다)
 * - `useConnections`: 설정 › 연결 탭이 읽는 목록·확인 상태
 */

const copyUrl = (url: string) => {
  navigator.clipboard
    .writeText(url)
    .then(() => toast(msg().features.links.copied))
    .catch(() => toast.error(msg().features.links.copyFailed));
};

const hub = createLinkHub({
  storage: getStorage(),
  open: (url) => void openLink(url),
  copy: copyUrl,
  openSettings: () => useMainUi.getState().openSettings("connections"),
});

export const linkPreviewHost = hub.host;

// YouTube 틀 서버 주소는 한 번만 묻고 기억한다 (EDIT-46, ADR-033). 실패도 null로 기억한다(직접 주소로 간다)
let frameOriginPromise: Promise<string | null> | null = null;

/**
 * 웹 임베드 호스트 (EDIT-46, ADR-033). 원본 열기 · 주소 복사는 링크와 같다.
 * 넣을 때 제목은 웹 링크 스냅숏에서 한 번 가져온다. 실패하면 null(노드가 도메인을 쓴다).
 */
export const embedHost: EmbedHost = {
  open: (url) => void openLink(url),
  copy: copyUrl,
  frameOrigin: () => {
    frameOriginPromise ??= getStorage().embedFrameOrigin();
    return frameOriginPromise;
  },
  fetchTitle: async (url) => {
    const result = await getStorage().fetchLink(url);
    if (!result.ok) return null;
    const { snapshot } = result;
    return snapshot.provider === "web" ? snapshot.title : snapshotLabel(snapshot);
  },
  isAvailable: () => true,
};
export const linkLoader = hub.loader;
export const linkConnections = hub.connections;
export const registerLinkEditor = hub.registerEditor;

// 앱 시작 때 목록을 읽는다 (설정 › 연결이 열리기 전에 끝나 있도록)
void linkConnections.getState().load();

export const linkReader = hub.reader;
export function useLinkReader<T>(selector: (s: LinkReaderState) => T): T {
  return useStore(hub.reader, selector);
}

export function useConnections<T>(selector: (s: ConnectionsState) => T): T {
  return useStore(hub.connections, selector);
}
