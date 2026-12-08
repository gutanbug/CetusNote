// Atlassian 항목 읽기 (EDIT-47 · EDIT-48, external-links.md §3.4 · §6). 네트워크는 Rust `link_read` · `link_image`가 한다.

import type { LinkSearchFailReason } from "./search";
import type { LinkSnapshot } from "./types";

/** Jira 댓글 하나 (렌더링된 HTML) */
export type LinkReadComment = { author?: string; created?: string; html: string };

/**
 * `link_read` 결과. html은 서비스가 그린 HTML 그대로다 — 그리기 전에 반드시
 * `atlassianHtmlToDoc`(문서 스키마로 바꾸며 위험한 것을 버린다)을 거친다.
 */
export type LinkReadResult =
  | { ok: true; snapshot: LinkSnapshot; html: string; comments?: LinkReadComment[] }
  | { ok: false; reason: LinkSearchFailReason; retryAfter?: number };

/** `link_image` 결과: 연결의 사이트 호스트 이미지만, data URL로 */
export type LinkImageResult =
  { ok: true; dataUrl: string } | { ok: false; reason: LinkSearchFailReason };

/** 읽기 창 · 내용 가져오기를 쓸 수 있는 서비스 (Jira · Confluence) */
export function isReadableUrlProvider(provider: string | undefined): boolean {
  return provider === "jira" || provider === "confluence";
}
