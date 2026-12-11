import { describe, expect, it } from "vitest";
import { conflictedPages } from "./conflict-pages";

const pages = {
  a: { id: "a", title: "회의록" },
  b: { id: "b", title: "계획" },
  c: { id: "c", title: "메모" },
};

describe("conflictedPages", () => {
  it("충돌 순서대로 페이지를 돌려준다", () => {
    expect(conflictedPages(["c", "a"], pages)).toEqual([pages.c, pages.a]);
  });

  it("페이지 저장소에 없는 id는 건너뛴다", () => {
    expect(conflictedPages(["x", "b"], pages)).toEqual([pages.b]);
  });

  it("충돌이 없으면 빈 목록", () => {
    expect(conflictedPages([], pages)).toEqual([]);
  });
});
