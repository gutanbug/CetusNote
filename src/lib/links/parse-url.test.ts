import { describe, expect, it } from "vitest";
import { fallbackLabel, parseLinkUrl } from "./parse-url";

describe("parseLinkUrl", () => {
  it("reads Jira issue keys from navigator, queue, legacy board and lowercase URLs", () => {
    const jira = (key: string) => ({ provider: "jira", site: "acme.atlassian.net", key });
    const at = (path: string) => parseLinkUrl(`https://acme.atlassian.net${path}`);
    expect(at("/jira/software/c/projects/NOTE/issues/NOTE-12?filter=allissues")).toEqual(
      jira("NOTE-12"),
    );
    expect(at("/issues/NOTE-13?jql=project%20%3D%20NOTE")).toEqual(jira("NOTE-13"));
    expect(at("/jira/servicedesk/projects/HELP/queues/custom/1/HELP-4")).toEqual(jira("HELP-4"));
    expect(at("/secure/RapidBoard.jspa?rapidView=3&selectedIssue=NOTE-14")).toEqual(
      jira("NOTE-14"),
    );
    expect(at("/browse/note-15")).toEqual(jira("NOTE-15"));
    // 키가 없는 Jira 화면과 다른 사이트의 비슷한 주소는 웹 링크다
    expect(at("/jira/software/projects/NOTE/boards/3")?.provider).toBe("web");
    expect(parseLinkUrl("https://example.com/issues/AB-12")?.provider).toBe("web");
    // 자체 호스팅(Data Center): /jira·/secure 의 selectedIssue만 키로 본다
    const dc = "https://jira.example.com";
    expect(parseLinkUrl(`${dc}/jira/software/projects/AB/boards/1?selectedIssue=AB-12`)).toEqual({
      provider: "jira",
      site: "jira.example.com",
      key: "AB-12",
    });
    expect(parseLinkUrl(`${dc}/secure/RapidBoard.jspa?issueKey=ab-13`)?.provider).toBe("jira");
    expect(parseLinkUrl(`${dc}/issues/AB-14`)?.provider).toBe("web");
    expect(parseLinkUrl(`${dc}/other/page?selectedIssue=AB-15`)?.provider).toBe("web");
  });

  it("reads Confluence page ids from edit URLs", () => {
    expect(parseLinkUrl("https://acme.atlassian.net/wiki/spaces/DOC/pages/edit-v2/98765")).toEqual({
      provider: "confluence",
      site: "acme.atlassian.net",
      pageId: "98765",
      space: "DOC",
    });
  });

  it("reads Jira issue keys from browse and board URLs", () => {
    expect(parseLinkUrl("https://acme.atlassian.net/browse/NOTE-142")).toEqual({
      provider: "jira",
      site: "acme.atlassian.net",
      key: "NOTE-142",
    });
    expect(
      parseLinkUrl(
        "https://acme.atlassian.net/jira/software/projects/NOTE/boards/3?selectedIssue=NOTE-7",
      ),
    ).toMatchObject({ provider: "jira", key: "NOTE-7" });
  });

  it("reads Confluence page ids with space and title hint", () => {
    expect(
      parseLinkUrl("https://acme.atlassian.net/wiki/spaces/ENG/pages/98304/Release+Checklist"),
    ).toEqual({
      provider: "confluence",
      site: "acme.atlassian.net",
      pageId: "98304",
      space: "ENG",
      titleHint: "Release Checklist",
    });
    expect(
      parseLinkUrl("https://wiki.example.com/wiki/pages/viewpage.action?pageId=55"),
    ).toMatchObject({ provider: "confluence", pageId: "55" });
    // Data Center 뷰 주소 (/wiki 없음) — 검색 결과 주소
    expect(parseLinkUrl("https://wiki.example.com/pages/viewpage.action?pageId=42")).toMatchObject({
      provider: "confluence",
      site: "wiki.example.com",
      pageId: "42",
    });
    expect(parseLinkUrl("https://wiki.example.com/pages/viewpage.action?pageId=abc")).toMatchObject(
      {
        provider: "web",
      },
    );
  });

  it("reads GitHub issues and pull requests", () => {
    expect(parseLinkUrl("https://github.com/tauri-apps/tauri/pull/1234")).toEqual({
      provider: "github",
      owner: "tauri-apps",
      repo: "tauri",
      kind: "pull",
      number: 1234,
    });
    expect(parseLinkUrl("https://github.com/ueberdosis/tiptap/issues/9")).toMatchObject({
      kind: "issue",
      number: 9,
    });
  });

  it("falls back to web, and rejects non-URLs and other schemes", () => {
    expect(parseLinkUrl("https://www.example.com/post")).toEqual({
      provider: "web",
      domain: "example.com",
    });
    expect(parseLinkUrl("https://github.com/tauri-apps/tauri")).toMatchObject({ provider: "web" });
    expect(parseLinkUrl("not a url")).toBeNull();
    expect(parseLinkUrl("file:///etc/hosts")).toBeNull();
  });
});

describe("fallbackLabel", () => {
  it("names the target without a snapshot", () => {
    expect(fallbackLabel(parseLinkUrl("https://a.atlassian.net/browse/XY-1"), "")).toBe("XY-1");
    expect(fallbackLabel(parseLinkUrl("https://github.com/o/r/issues/3"), "")).toBe("o/r#3");
    expect(fallbackLabel(null, "abc")).toBe("abc");
  });
});
