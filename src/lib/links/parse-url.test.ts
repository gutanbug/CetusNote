import { describe, expect, it } from "vitest";
import { fallbackLabel, parseLinkUrl } from "./parse-url";

describe("parseLinkUrl", () => {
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
