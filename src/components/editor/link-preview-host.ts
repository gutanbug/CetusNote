// 외부 링크 노드(ED-LinkChip · ED-LinkCard)가 바깥과 주고받는 계약 (external-links.md §4).
// 에디터 계층은 저장·Tauri·스토어를 모른다. 가져오기 · 열기 · 복사 · 연결은 모두 위 계층이 준다.

import type { JSONContent } from "@tiptap/core";
import type { LinkRuntime } from "@/lib/links/link-loader";
import type { LinkSearchFailReason } from "@/lib/links/search";
import type { LinkSnapshot } from "@/lib/links/types";
import type { LinkSearchResult, LinkSearchSource, LinkSearchSourceInfo } from "@/lib/links/search";

export type { LinkRuntime };

export interface LinkPreviewHost {
  /** URL별 실행 상태. 같은 URL이면 같은 객체를 돌려준다(useSyncExternalStore용) */
  get(url: string): LinkRuntime | undefined;
  subscribe(listener: () => void): () => void;
  /** 가져오기 요청(삽입 · 열 때 · 새로 고침 · 재시도). 호스트가 중복을 합친다 */
  request(url: string, opts?: { force?: boolean }): void;
  /** 호스트가 붙어 있는지. 없으면(읽기 전용 · 견본) 노드는 요청하지 않고 스냅숏만 그린다 */
  isAvailable?(): boolean;
  /** 원본 열기 (외부 브라우저) */
  open(url: string): void;
  /** 링크 글자 복사 */
  copy(url: string): void;
  /** 설정 › 연결 화면을 연다 */
  connect(url: string): void;
  /** 검색해서 넣기 (EDIT-41, §2.4). 없으면 슬래시 「외부 링크」는 주소 입력만 보인다 */
  searchSources?(): LinkSearchSourceInfo[];
  /** 검색 출처 연결 목록을 미리 읽는다. 렌더 중에는 부르지 않고, 링크 팝오버를 열 때 부른다 */
  warmSearch?(): void;
  search?(source: LinkSearchSource, query: string): Promise<LinkSearchResult>;
  /** 그 서비스의 연결을 추가하러 설정 › 연결을 연다 */
  connectSource?(source: LinkSearchSource): void;
  /**
   * 읽기 창 (EDIT-47, §3.4). Jira · Confluence 주소만 연다(그 밖은 false — 부르는 쪽이 원본 열기로).
   * onImport가 있으면 창에 「노트로 가져오기」가 생기고, 고르면 가져온 문서를 넘긴다.
   */
  openReader?(url: string, opts?: { onImport?: (content: LinkContent) => void }): boolean;
  /** 내용 가져오기 (EDIT-48, §2.5). 본문을 노트 문서로 바꿔 돌려준다. 이미지는 `remote` 자리로 남는다 */
  readContent?(url: string): Promise<LinkContentResult>;
}

/** 가져온 본문 (노트에 넣을 문서 조각) */
export type LinkContent = { url: string; snapshot: LinkSnapshot; doc: JSONContent };
export type LinkContentResult =
  { ok: true; content: LinkContent } | { ok: false; reason: LinkSearchFailReason };
