import type { LinkGlyph as Glyph } from "@/lib/links/describe";
import type { LinkState } from "@/lib/links/types";
import { createElement, type ComponentProps } from "react";
import {
  Bookmark,
  Bug,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CornerDownRight,
  FileText,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Globe,
  Lock,
  SearchX,
  SquareCheck,
  Zap,
  type LucideIcon,
} from "lucide-react";

/** 링크 아이콘 — 서비스 로고 대신 항목 종류를 lucide로 보인다 (브랜드 로고는 쓰지 않는다) */
const GLYPHS: Record<Glyph, LucideIcon> = {
  "jira-task": SquareCheck,
  "jira-bug": Bug,
  "jira-story": Bookmark,
  "jira-epic": Zap,
  "jira-subtask": CornerDownRight,
  "confluence-page": FileText,
  "github-issue-open": CircleDot,
  "github-issue-closed": CircleCheck,
  "github-pull-open": GitPullRequest,
  "github-pull-merged": GitMerge,
  "github-pull-closed": GitPullRequestClosed,
  "github-pull-draft": GitPullRequestDraft,
  web: Globe,
};

/** 내용을 못 보이는 상태는 종류 대신 이유를 아이콘으로 보인다 */
export function linkIcon(glyph: Glyph, state: LinkState): LucideIcon {
  if (state === "unauthorized" || state === "forbidden") return Lock;
  if (state === "notFound") return SearchX;
  if (state === "error") return CircleAlert;
  return GLYPHS[glyph];
}

/** 아무 내용도 보일 수 없는 상태 (스냅숏을 그리지 않는다) */
export const isBlocked = (state: LinkState) =>
  state === "unauthorized" || state === "forbidden" || state === "notFound" || state === "error";

/** linkIcon을 그리는 아이콘 (렌더 중에 컴포넌트를 만들지 않도록 createElement로 그린다) */
export function LinkIcon({
  glyph,
  state,
  ...props
}: { glyph: Glyph; state: LinkState } & ComponentProps<LucideIcon>) {
  return createElement(linkIcon(glyph, state), { strokeWidth: 1.5, "aria-hidden": true, ...props });
}
