// 외부 항목 검색 (EDIT-41, external-links.md §2.4 · §6). 네트워크는 Rust `link_search`가 한다.

import type { LinkSnapshot } from "./types";

/** 검색할 수 있는 서비스 */
export type LinkSearchSource = "jira" | "confluence" | "github";

/** 검색 결과 한 줄 — 넣을 주소와, 넣자마자 그릴 스냅숏 */
export type LinkSearchItem = { url: string; snapshot: LinkSnapshot };

export type LinkSearchFailReason =
  "unauthorized" | "forbidden" | "notFound" | "network" | "rateLimited" | "unsupported" | "invalid";

export type LinkSearchResult =
  | { ok: true; items: LinkSearchItem[] }
  | { ok: false; reason: LinkSearchFailReason; retryAfter?: number };

/** 검색 탭 하나의 상태 (ED-LinkInsert가 받는다) */
export type LinkSearchSourceInfo = {
  source: LinkSearchSource;
  /** 연결이 있어 검색할 수 있는가. 없으면 「연결하기」를 보인다 */
  connected: boolean;
};
