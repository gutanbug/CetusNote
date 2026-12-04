import type { GitHubState, JiraStatusCategory, LinkSnapshot, LinkTarget } from "./types";

/** 상태 색 — UI-StatusChip 소프트 컬러(tokens.md §2) 중 쓰는 것만 */
type SoftColor = "gray" | "blue" | "green" | "purple" | "red";

/** 칩·카드 앞 아이콘 종류 (컴포넌트가 lucide 아이콘으로 바꾼다). 브랜드 로고는 쓰지 않는다 */
export type LinkGlyph =
  | "jira-task"
  | "jira-bug"
  | "jira-story"
  | "jira-epic"
  | "jira-subtask"
  | "confluence-page"
  | "github-issue-open"
  | "github-issue-closed"
  | "github-pull-open"
  | "github-pull-merged"
  | "github-pull-closed"
  | "github-pull-draft"
  | "web";

/** 상태 표시 — 이름은 원본 그대로(Jira 상태 이름은 사이트마다 다르다), 색은 범주로 정한다 */
export type LinkStatus = { label: string; color: SoftColor };

export type LinkView = {
  glyph: LinkGlyph;
  /** 제목 앞에 고정폭으로 붙는 식별자 (PROJ-123, #42). 없으면 생략 */
  prefix?: string;
  title: string;
  status?: LinkStatus;
  /** 카드 아래 줄 — 담당자·스페이스·저장소 등 */
  meta: string[];
  /** 원본 수정 시각 (ISO) */
  updated?: string;
  /** 카드 본문 요약 (Confluence·웹) */
  excerpt?: string;
};

const JIRA_COLOR: Record<JiraStatusCategory, SoftColor> = {
  todo: "gray",
  inProgress: "blue",
  done: "green",
};

const GITHUB_COLOR: Record<GitHubState, SoftColor> = {
  open: "green",
  merged: "purple",
  closed: "red",
  draft: "gray",
};

/** GitHub 상태 표시 이름 (원본 영어 그대로 — Jira 상태처럼 서비스의 말을 옮기지 않는다) */
const GITHUB_LABEL: Record<GitHubState, string> = {
  open: "Open",
  merged: "Merged",
  closed: "Closed",
  draft: "Draft",
};

function githubGlyph(kind: "issue" | "pull", state: GitHubState): LinkGlyph {
  if (kind === "issue") return state === "open" ? "github-issue-open" : "github-issue-closed";
  if (state === "merged") return "github-pull-merged";
  if (state === "closed") return "github-pull-closed";
  if (state === "draft") return "github-pull-draft";
  return "github-pull-open";
}

/** 스냅숏을 칩·카드가 그릴 모양으로 바꾼다 */
export function describeSnapshot(s: LinkSnapshot): LinkView {
  switch (s.provider) {
    case "jira":
      return {
        glyph: `jira-${s.issueType ?? "task"}`,
        prefix: s.key,
        title: s.summary,
        status: s.status
          ? { label: s.status.name, color: JIRA_COLOR[s.status.category] }
          : undefined,
        meta: [s.assignee, s.priority, s.project].filter((v): v is string => Boolean(v)),
        updated: s.updated,
      };
    case "confluence":
      return {
        glyph: "confluence-page",
        title: s.title,
        meta: [s.space, s.author].filter((v): v is string => Boolean(v)),
        updated: s.updated,
        excerpt: s.excerpt,
      };
    case "github":
      return {
        glyph: githubGlyph(s.kind, s.state),
        prefix: `#${s.number}`,
        title: s.title,
        status: { label: GITHUB_LABEL[s.state], color: GITHUB_COLOR[s.state] },
        meta: [s.repo, s.author].filter((v): v is string => Boolean(v)),
        updated: s.updated,
      };
    case "web":
      return {
        glyph: "web",
        title: s.title,
        meta: [s.siteName ?? s.domain],
        excerpt: s.description,
      };
  }
}

/** 스냅숏이 없을 때 대상만으로 정하는 아이콘 */
export function targetGlyph(target: LinkTarget | null): LinkGlyph {
  switch (target?.provider) {
    case "jira":
      return "jira-task";
    case "confluence":
      return "confluence-page";
    case "github":
      return target.kind === "pull" ? "github-pull-open" : "github-issue-open";
    default:
      return "web";
  }
}

/** 서비스 이름 (카드 아래 줄 · 연결 안내) */
export const PROVIDER_NAME = {
  jira: "Jira",
  confluence: "Confluence",
  github: "GitHub",
  web: "Web",
} as const;
