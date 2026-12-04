import type { LinkTarget } from "./types";

/**
 * 붙여 넣은 URL에서 서비스와 대상을 읽는다 (네트워크 없음).
 * - Jira:       https://<site>/browse/PROJ-123 · …/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-123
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

  const issueKey = /^[A-Z][A-Z0-9_]+-\d+$/;
  if (parts[0] === "browse" && parts[1] && issueKey.test(parts[1])) {
    return { provider: "jira", site: host, key: parts[1] };
  }
  const selected = url.searchParams.get("selectedIssue");
  if (parts[0] === "jira" && selected && issueKey.test(selected)) {
    return { provider: "jira", site: host, key: selected };
  }

  if (parts[0] === "wiki") {
    const fromQuery = url.searchParams.get("pageId");
    if (fromQuery && /^\d+$/.test(fromQuery)) {
      return { provider: "confluence", site: host, pageId: fromQuery };
    }
    // /wiki/spaces/KEY/pages/12345/Title
    if (parts[1] === "spaces" && parts[3] === "pages" && parts[4] && /^\d+$/.test(parts[4])) {
      const titleHint = parts[5] ? decodeURIComponent(parts[5]).replace(/\+/g, " ") : undefined;
      return {
        provider: "confluence",
        site: host,
        pageId: parts[4],
        space: parts[2],
        ...(titleHint ? { titleHint } : {}),
      };
    }
  }

  return { provider: "web", domain: host.replace(/^www\./, "") };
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
