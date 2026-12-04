import { describe, expect, it } from "vitest";
import { describeSnapshot, targetGlyph } from "./describe";

describe("describeSnapshot", () => {
  it("maps Jira status category to color and keeps the site's status name", () => {
    const v = describeSnapshot({
      provider: "jira",
      key: "NOTE-142",
      summary: "Paste as card",
      issueType: "bug",
      status: { name: "In Review", category: "inProgress" },
      assignee: "Kim",
    });
    expect(v).toMatchObject({
      glyph: "jira-bug",
      prefix: "NOTE-142",
      status: { label: "In Review", color: "blue" },
      meta: ["Kim"],
    });
  });

  it("picks GitHub glyph from kind and state", () => {
    const pr = describeSnapshot({
      provider: "github",
      kind: "pull",
      repo: "o/r",
      number: 3,
      title: "t",
      state: "merged",
    });
    expect(pr.glyph).toBe("github-pull-merged");
    expect(pr.status?.color).toBe("purple");
  });

  it("uses site name or domain for web", () => {
    expect(describeSnapshot({ provider: "web", title: "t", domain: "example.com" }).meta).toEqual([
      "example.com",
    ]);
  });
});

describe("targetGlyph", () => {
  it("falls back to web without a target", () => {
    expect(targetGlyph(null)).toBe("web");
  });
});
