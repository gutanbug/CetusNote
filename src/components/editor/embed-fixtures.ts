// ED-Embed · ED-EmbedInsert 스토리 견본. 실제 노트에 붙일 법한 주소로 쓴다. (i18n-ignore-file: 견본 데이터)
// 틀 안에 넣을 내용은 네트워크 요청이 없는 data: 주소만 쓴다 — 스토리와 테스트가 외부에 접속하지 않게.

import type { EmbedProvider } from "@/lib/embeds/providers";

export const SAMPLE_URLS: Record<EmbedProvider, string> = {
  youtube: "https://youtu.be/dQw4w9WgXcQ?t=90",
  vimeo: "https://vimeo.com/76979871",
  figma: "https://www.figma.com/design/AbC123xyz/Onboarding-flow",
  google: "https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsTuVwXyZ/edit",
  maps: "https://www.google.com/maps/place/Seoul+Station",
  spotify: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
  web: "https://example.com/notes/very-long-page-address-that-should-be-truncated-in-the-placeholder-row",
};

export const LONG_TITLE =
  "2026년 제품 로드맵 검토 회의 녹화본 — 편집 요청 사항과 다음 분기 일정 정리 (전체 공유용)";

/** 틀 안 견본 페이지. 외부 요청 없음 */
export const FRAME_SRC = `data:text/html;charset=utf-8,${encodeURIComponent(
  '<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;height:100vh;font:14px system-ui">임베드 견본</body>',
)}`;
