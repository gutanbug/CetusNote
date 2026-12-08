import type { LinkSearchItem, LinkSearchSource } from "@/lib/links/search";
import type { LinkSnapshot } from "@/lib/links/types";

// ED-LinkChip · ED-LinkCard 스토리 견본. 실제 노트에 붙일 법한 항목으로 쓴다. (i18n-ignore-file: 견본 데이터)

/** 견본 기준 시각 — 상대 시각(3분 전 등)이 스토리마다 같게 */
export const NOW = new Date("2026-12-04T10:00:00+09:00");
export const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

export const urls = {
  jira: "https://cetus.atlassian.net/browse/NOTE-142",
  jiraBug: "https://cetus.atlassian.net/browse/NOTE-151",
  confluence: "https://cetus.atlassian.net/wiki/spaces/ENG/pages/98304/Release+Checklist",
  githubPr: "https://github.com/cetus/cetus-note/pull/318",
  githubIssue: "https://github.com/cetus/cetus-note/issues/97",
  web: "https://tiptap.dev/docs/editor/extensions/nodes/mention",
} as const;

export const snapshots = {
  jira: {
    provider: "jira",
    key: "NOTE-142",
    summary: "링크를 카드로 붙여 넣을 때 표시 형태 고르기",
    issueType: "story",
    status: { name: "진행 중", category: "inProgress" },
    assignee: "김도윤",
    priority: "High",
    project: "CetusNote",
    updated: minutesAgo(90),
  },
  jiraBug: {
    provider: "jira",
    key: "NOTE-151",
    summary: "다크 테마에서 코드 블록 줄 번호가 흐리게 보임",
    issueType: "bug",
    status: { name: "Done", category: "done" },
    assignee: "이서연",
    priority: "Medium",
    updated: minutesAgo(60 * 26),
  },
  confluence: {
    provider: "confluence",
    title: "릴리스 체크리스트",
    space: "Engineering",
    author: "박지훈",
    updated: minutesAgo(60 * 5),
    excerpt:
      "릴리스 전에 서명·공증, 자동 업데이트 매니페스트, 변경 기록을 확인한다. 실패하면 이전 빌드로 되돌리고 원인을 이 문서에 남긴다.",
  },
  githubPr: {
    provider: "github",
    kind: "pull",
    repo: "cetus/cetus-note",
    number: 318,
    title: "feat(EDIT-40): link preview card",
    state: "merged",
    author: "doyun",
    updated: minutesAgo(12),
  },
  githubIssue: {
    provider: "github",
    kind: "issue",
    repo: "cetus/cetus-note",
    number: 97,
    title: "Paste a Jira link as a card",
    state: "open",
    author: "seoyeon",
    updated: minutesAgo(60 * 48),
  },
  web: {
    provider: "web",
    title: "Mention extension",
    description:
      "Use the Mention extension to let users mention other users or items with an @ sign, with a suggestion popup.",
    siteName: "Tiptap",
    domain: "tiptap.dev",
  },
} satisfies Record<string, LinkSnapshot>;

/** ED-LinkInsert 검색 탭 견본 (EDIT-41) — 검색 결과 한 줄 = 주소 + 스냅숏 */
export const searchItems = {
  jira: [
    { url: urls.jira, snapshot: snapshots.jira },
    { url: urls.jiraBug, snapshot: snapshots.jiraBug },
    {
      url: "https://cetus.atlassian.net/browse/NOTE-160",
      snapshot: {
        provider: "jira",
        key: "NOTE-160",
        summary: "검색 탭에서 방향키로 결과 고르기",
        issueType: "task",
        status: { name: "할 일", category: "todo" },
        assignee: "박지훈",
        updated: minutesAgo(30),
      },
    },
  ],
  confluence: [
    { url: urls.confluence, snapshot: snapshots.confluence },
    {
      url: "https://cetus.atlassian.net/wiki/spaces/PEOPLE/pages/221184/Onboarding+Checklist",
      snapshot: {
        provider: "confluence" as const,
        title: "신규 입사 체크리스트",
        space: "People",
        updated: minutesAgo(60 * 26),
        excerpt: "첫 주에 계정·장비·권한을 확인하고 팀 채널에 인사를 남긴다.",
      },
    },
  ],
  github: [
    { url: urls.githubPr, snapshot: snapshots.githubPr },
    { url: urls.githubIssue, snapshot: snapshots.githubIssue },
    {
      url: "https://github.com/cetus/cetus-note/pull/322",
      snapshot: {
        provider: "github",
        kind: "pull",
        repo: "cetus/cetus-note",
        number: 322,
        title: "fix(EDIT-41): clear stale search results",
        state: "draft",
        author: "doyun",
        updated: minutesAgo(40),
      },
    },
  ],
} satisfies Record<LinkSearchSource, LinkSearchItem[]>;
