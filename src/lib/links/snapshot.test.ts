import { describe, expect, it } from "vitest";
import { linkNodeText, linkSnapshotOf, linkToMarkdown } from "./snapshot";

const jira = { provider: "jira", key: "NOTE-142", summary: "제목 [초안]" } as const;

describe("linkSnapshotOf", () => {
  it("객체와 문자열 속성을 모두 받고, 모양이 깨졌으면 null", () => {
    expect(linkSnapshotOf(jira)).toEqual(jira);
    expect(linkSnapshotOf(JSON.stringify(jira))).toEqual(jira);
    expect(linkSnapshotOf({ provider: "jira", key: "NOTE-1" })).toBeNull();
    expect(linkSnapshotOf("{깨진 json")).toBeNull();
    expect(linkSnapshotOf(null)).toBeNull();
  });
});

describe("linkNodeText", () => {
  it("스냅숏이 있으면 식별자 · 제목, 없으면 URL", () => {
    expect(linkNodeText({ url: "https://a/1", snapshot: jira })).toBe("NOTE-142 제목 [초안]");
    expect(linkNodeText({ url: "https://a/1", snapshot: null })).toBe("https://a/1");
    expect(linkNodeText({ url: "https://a/1", snapshot: { provider: "web", title: "" } })).toBe(
      "https://a/1",
    );
  });
});

describe("linkToMarkdown", () => {
  it("스냅숏이 있으면 [라벨](url), 대괄호는 이스케이프, 없으면 <url>", () => {
    expect(linkToMarkdown("https://a/1", jira)).toBe("[NOTE-142 제목 \\[초안\\]](https://a/1)");
    expect(linkToMarkdown("https://a/1", null)).toBe("<https://a/1>");
  });
});
