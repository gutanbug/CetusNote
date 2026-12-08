import type { LinkTarget } from "./types";

/**
 * 붙여 넣은 URL에서 서비스와 대상을 읽는다 (네트워크 없음).
 * - Jira:       https://<site>/browse/PROJ-123 · …/boards/1?selectedIssue=PROJ-123 · …/issues/PROJ-123
 *               · …/queues/custom/1/PROJ-123 (아래 jiraIssueKey)
 * - Confluence: https://<site>/wiki/spaces/KEY/pages/12345/Title · …/wiki/pages/viewpage.action?pageId=12345
 * - GitHub:     https://github.com/owner/repo/issues/12 · …/pull/34
 * - 그 밖의 http(s)는 web. URL이 아니면 null.
 */
export function parseLinkUrl(input: string): LinkTarget | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);

  if (host === "github.com" && parts.length >= 4) {
    const [owner, repo, section, num] = parts;
    const number = Number(num);
    if ((section === "issues" || section === "pull") && Number.isInteger(number) && number > 0) {
      return {
        provider: "github",
        owner,
        repo,
        kind: section === "pull" ? "pull" : "issue",
        number,
      };
    }
  }

  const jiraKey = jiraIssueKey(url, host, parts);
  if (jiraKey) return { provider: "jira", site: host, key: jiraKey };

  // 뷰 주소 `…/pages/viewpage.action?pageId=` (Cloud `/wiki/…`, Data Center `/pages/…`) — Rust `parse_link_url`과 같은 규칙
  const viewPage = parts[parts.length - 1] === "viewpage.action";
  if (parts[0] === "wiki" || viewPage) {
    const fromQuery = url.searchParams.get("pageId");
    if (fromQuery && /^\d+$/.test(fromQuery)) {
      return { provider: "confluence", site: host, pageId: fromQuery };
    }
    // /wiki/spaces/KEY/pages/12345/Title · 편집 화면 /wiki/spaces/KEY/pages/edit-v2/12345
    if (parts[1] === "spaces" && parts[3] === "pages") {
      const at = parts[4] === "edit-v2" || parts[4] === "edit" ? 5 : 4;
      const pageId = parts[at];
      if (pageId && /^\d+$/.test(pageId)) {
        const titleHint = parts[at + 1]
          ? safeDecode(parts[at + 1]!).replace(/\+/g, " ")
          : undefined;
        return {
          provider: "confluence",
          site: host,
          pageId,
          space: parts[2],
          ...(titleHint ? { titleHint } : {}),
        };
      }
    }
  }

  return { provider: "web", domain: host.replace(/^www\./, "") };
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/**
 * Jira 이슈 키를 URL에서 찾는다. 키는 대문자로 맞춘다(주소 창에는 소문자로도 열린다).
 * - 어느 호스트든: `/browse/KEY-1` (Data Center 포함)
 * - Atlassian Cloud 호스트(`*.atlassian.net` · `*.jira.com`)만: `?selectedIssue=` · `?issueKey=`(보드 · 백로그 · 타임라인 ·
 *   목록), `…/issues/KEY-1`(이슈 탐색기), 마지막 경로 조각이 키인 주소(서비스 데스크 대기열 등).
 *   다른 사이트의 `/issues/AB-12` 같은 주소를 Jira로 잘못 읽지 않으려고 호스트를 가린다.
 * `src-tauri/src/links.rs`의 `jira_issue_key`와 같은 규칙이어야 한다.
 */
function jiraIssueKey(url: URL, host: string, parts: string[]): string | null {
  const asKey = (v: string | null | undefined) => {
    const k = (v ?? "").toUpperCase();
    return ISSUE_KEY.test(k) ? k : null;
  };
  if (parts[0] === "browse") {
    const k = asKey(parts[1]);
    if (k) return k;
  }
  const fromQuery = () =>
    asKey(url.searchParams.get("selectedIssue")) ?? asKey(url.searchParams.get("issueKey"));
  // 자체 호스팅(Data Center): /jira/… · /secure/RapidBoard.jspa 의 쿼리만 본다 (Rust `jira_issue_key`와 같은 규칙)
  if (!/(^|\.)(atlassian\.net|jira\.com)$/.test(host)) {
    return parts[0] === "jira" || parts[0] === "secure" ? fromQuery() : null;
  }
  if (parts[0] === "wiki") return null;
  const query = fromQuery();
  if (query) return query;
  const i = parts.findIndex((p) => p === "issues" || p === "issue");
  if (i >= 0) {
    const k = asKey(parts[i + 1]);
    if (k) return k;
  }
  return asKey(parts[parts.length - 1]);
}

/** 스냅숏이 없을 때(불러오는 중·오류) 칩·카드에 보일 이름 */
export function fallbackLabel(target: LinkTarget | null, url: string): string {
  if (!target) return url;
  switch (target.provider) {
    case "jira":
      return target.key;
    case "confluence":
      return target.titleHint ?? `${target.site} · ${target.pageId}`;
    case "github":
      return `${target.owner}/${target.repo}#${target.number}`;
    case "web":
      return target.domain;
  }
}
