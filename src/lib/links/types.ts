// 외부 링크 미리보기 (EDIT-39 · EDIT-40, ADR-032) — 페이지 JSON에 남기는 스냅숏 모양.
// 원본 응답 전체가 아니라 칩·카드가 그리는 필드만 남긴다. 오프라인이면 마지막 스냅숏을 그린다.

export type LinkProvider = "jira" | "confluence" | "github" | "web";

/** URL에서 읽어 낸 대상. 네트워크 없이 정해진다 (parse-url.ts) */
export type LinkTarget =
  | { provider: "jira"; site: string; key: string }
  | { provider: "confluence"; site: string; pageId: string; space?: string; titleHint?: string }
  | {
      provider: "github";
      owner: string;
      repo: string;
      kind: "issue" | "pull";
      number: number;
    }
  | { provider: "web"; domain: string };

/** Jira 상태 범주 (statusCategory.key: new · indeterminate · done) */
export type JiraStatusCategory = "todo" | "inProgress" | "done";
export type JiraIssueType = "task" | "bug" | "story" | "epic" | "subtask";

export type JiraSnapshot = {
  provider: "jira";
  key: string;
  summary: string;
  issueType?: JiraIssueType;
  status?: { name: string; category: JiraStatusCategory };
  assignee?: string;
  priority?: string;
  project?: string;
  /** 원본이 마지막으로 바뀐 시각 (ISO) */
  updated?: string;
};

export type ConfluenceSnapshot = {
  provider: "confluence";
  title: string;
  space?: string;
  author?: string;
  updated?: string;
  /** 본문 앞부분 (일반 글자, 160자 안쪽) */
  excerpt?: string;
};

export type GitHubState = "open" | "closed" | "merged" | "draft";

export type GitHubSnapshot = {
  provider: "github";
  kind: "issue" | "pull";
  repo: string;
  number: number;
  title: string;
  state: GitHubState;
  author?: string;
  updated?: string;
};

export type WebSnapshot = {
  provider: "web";
  title: string;
  description?: string;
  siteName?: string;
  domain: string;
};

export type LinkSnapshot = JiraSnapshot | ConfluenceSnapshot | GitHubSnapshot | WebSnapshot;

/**
 * 표시 상태 (Atlassian Smart Link 상태를 따랐다).
 * - loading: 처음 가져오는 중 (스냅숏 없음)
 * - resolved: 스냅숏이 있고 최신
 * - stale: 스냅숏은 있지만 새로 가져오지 못함 (오프라인 등) — 마지막 값을 흐리게 보여 준다
 * - unauthorized: 연결(토큰)이 없거나 만료 → 설정에서 연결
 * - forbidden: 연결은 있지만 이 항목을 볼 권한이 없음
 * - notFound: 없거나 지워짐
 * - error: 그 밖의 실패 (다시 시도)
 */
export type LinkState =
  "loading" | "resolved" | "stale" | "unauthorized" | "forbidden" | "notFound" | "error";

/** 칩·카드 노드 속성 — 페이지 JSON에 이대로 들어간다 */
export type LinkPreviewAttrs = {
  url: string;
  snapshot: LinkSnapshot | null;
  /** 스냅숏을 가져온 시각 (ISO) */
  fetchedAt: string | null;
};
