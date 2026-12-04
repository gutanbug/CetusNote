// 스냅숏 모양 검사 · 표시 글자 · 마크다운 (external-links.md §4 · §7).
// 페이지 파일에서 읽은 값은 믿지 않는다 — 깨졌으면 null로 두고 url은 살린다.

import type { LinkSnapshot } from "./types";

const PROVIDERS = ["jira", "confluence", "github", "web"] as const;

const str = (v: unknown): v is string => typeof v === "string";

/** 알 수 없거나 깨진 스냅숏은 null. 필수 글자 필드가 있어야 통과한다 */
export function normalizeSnapshot(value: unknown): LinkSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!PROVIDERS.includes(v.provider as (typeof PROVIDERS)[number])) return null;
  switch (v.provider) {
    case "jira":
      return str(v.key) && str(v.summary) ? (v as unknown as LinkSnapshot) : null;
    case "confluence":
      return str(v.title) ? (v as unknown as LinkSnapshot) : null;
    case "github":
      return str(v.repo) && str(v.title) && typeof v.number === "number"
        ? (v as unknown as LinkSnapshot)
        : null;
    case "web":
      return str(v.title) && str(v.domain) ? (v as unknown as LinkSnapshot) : null;
    default:
      return null;
  }
}

/** 페이지 속성 문자열(JSON)을 스냅숏으로. 깨지면 null */
export function parseSnapshotAttr(raw: unknown): LinkSnapshot | null {
  if (typeof raw !== "string" || raw === "") return null;
  try {
    return normalizeSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 검색 · 마크다운 글자: 식별자와 제목 (없으면 호출하는 쪽이 URL을 쓴다) */
export function snapshotLabel(s: LinkSnapshot): string {
  switch (s.provider) {
    case "jira":
      return `${s.key} ${s.summary}`.trim();
    case "github":
      return `${s.repo}#${s.number} ${s.title}`.trim();
    case "confluence":
      return s.title;
    case "web":
      return s.title || s.domain;
  }
}

/** §7: 스냅숏이 있으면 `[식별자 제목](url)`, 없으면 `<url>` */
export function linkToMarkdown(url: string, snapshot: LinkSnapshot | null): string {
  if (!snapshot) return `<${url}>`;
  const label = snapshotLabel(snapshot).replace(/[[\]]/g, "\\$&");
  return `[${label}](${url})`;
}

/** 노드 속성의 스냅숏 값: 객체(본문 JSON)든 문자열(속성)이든 모양을 검사해 깨졌으면 null */
export function linkSnapshotOf(raw: unknown): LinkSnapshot | null {
  return typeof raw === "string" ? parseSnapshotAttr(raw) : normalizeSnapshot(raw);
}

/** 검색 · 목차 글자: 스냅숏이 있으면 식별자 · 제목, 없으면 URL (§7) */
export function linkNodeText(attrs: { url?: unknown; snapshot?: unknown } | undefined): string {
  const snapshot = linkSnapshotOf(attrs?.snapshot);
  if (snapshot) return snapshotLabel(snapshot);
  return typeof attrs?.url === "string" ? attrs.url : "";
}
