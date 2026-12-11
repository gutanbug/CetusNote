import { describe, expect, it } from "vitest";
import type { Page } from "@/lib/storage/types";
import { alignBlocks } from "./diff-align";

const page = (content: unknown[]): Page =>
  ({ content: { type: "doc", content } }) as unknown as Page;

const para = (bid: string, text: string) => ({
  type: "paragraph",
  attrs: { bid },
  content: [{ type: "text", text }],
});

const none = new Set<string>();

describe("alignBlocks (SYNC-07 비교 보기)", () => {
  it("같은 블록은 same, 순서는 bid로 맞춘다", () => {
    const rows = alignBlocks(
      page([para("a", "가"), para("b", "나")]),
      page([para("a", "가"), para("b", "나")]),
      none,
    );
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ["a", "same"],
      ["b", "same"],
    ]);
    expect(rows[0].ours).toEqual({ blockType: "paragraph", segments: [{ text: "가" }] });
  });

  it("한쪽에만 있는 블록은 oursOnly · theirsOnly, 문서 순서를 지킨다", () => {
    const ours = page([para("a", "A"), para("x", "이 기기만"), para("b", "B")]);
    const theirs = page([para("a", "A"), para("b", "B"), para("y", "원격만")]);
    const rows = alignBlocks(ours, theirs, none);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ["a", "same"],
      ["x", "oursOnly"],
      ["b", "same"],
      ["y", "theirsOnly"],
    ]);
    expect(rows[1].theirs).toBeNull();
    expect(rows[1].ours?.segments).toEqual([{ text: "이 기기만", mark: "removed" }]);
    expect(rows[3].ours).toBeNull();
    expect(rows[3].theirs?.segments).toEqual([{ text: "원격만", mark: "added" }]);
  });

  it("글자가 바뀐 블록은 changed이고 바뀐 글자만 표시한다", () => {
    const rows = alignBlocks(
      page([para("a", "hello world")]),
      page([para("a", "hello there")]),
      none,
    );
    expect(rows[0].status).toBe("changed");
    const join = (segs: Array<{ text: string }>) => segs.map((s) => s.text).join("");
    expect(join(rows[0].ours!.segments)).toBe("hello world");
    expect(join(rows[0].theirs!.segments)).toBe("hello there");
    expect(rows[0].ours!.segments[0]).toEqual({ text: "hello " });
    const removed = rows[0]
      .ours!.segments.filter((s) => s.mark === "removed")
      .map((s) => s.text)
      .join("");
    const added = rows[0]
      .theirs!.segments.filter((s) => s.mark === "added")
      .map((s) => s.text)
      .join("");
    expect(removed).toBe("wold");
    expect(added).toBe("thee");
    expect(rows[0].ours!.segments.every((s) => s.mark !== "added")).toBe(true);
    expect(rows[0].theirs!.segments.every((s) => s.mark !== "removed")).toBe(true);
  });

  it("글자 수가 너무 많으면 블록을 통째로 지우고 더한 것으로 본다", () => {
    const a = "a".repeat(300);
    const b = "b".repeat(300);
    const rows = alignBlocks(page([para("a", a)]), page([para("a", b)]), none);
    expect(rows[0].ours?.segments).toEqual([{ text: a, mark: "removed" }]);
    expect(rows[0].theirs?.segments).toEqual([{ text: b, mark: "added" }]);
  });

  it("블록 종류만 바뀌어도 changed, 글자는 표시가 없다", () => {
    const heading = {
      type: "heading",
      attrs: { bid: "a", level: 1 },
      content: [{ type: "text", text: "제목" }],
    };
    const rows = alignBlocks(page([para("a", "제목")]), page([heading]), none);
    expect(rows[0].status).toBe("changed");
    expect(rows[0].theirs).toEqual({ blockType: "heading", segments: [{ text: "제목" }] });
  });

  it("중첩 블록을 문서 순서(깊이 우선)로 펼치고 충돌 블록에 표시를 단다", () => {
    const columns = (children: unknown[]) => ({
      type: "columns",
      attrs: { bid: "c" },
      content: children,
    });
    const ours = page([columns([para("p", "왼쪽")])]);
    const theirs = page([columns([para("p", "왼쪽 고침")])]);
    const rows = alignBlocks(ours, theirs, new Set(["block:p"]));
    expect(rows.map((r) => [r.id, r.status, r.conflict ?? false])).toEqual([
      ["c", "same", false],
      ["p", "changed", true],
    ]);
  });
});
