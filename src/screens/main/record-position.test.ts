import { describe, expect, it } from "vitest";
import { recordPosition } from "./record-position";

const shown = [{ id: "a" }, { id: "b" }, { id: "c" }];

describe("레코드 상세 위치 (COLL-07)", () => {
  it("목록 안 레코드는 1부터 세서 보인다", () => {
    expect(recordPosition(shown, "a")).toEqual({ index: 1, total: 3 });
    expect(recordPosition(shown, "c")).toEqual({ index: 3, total: 3 });
  });

  it("필터·검색으로 목록에서 빠진 레코드는 1로 꾸미지 않는다", () => {
    expect(recordPosition([{ id: "b" }, { id: "c" }], "a")).toEqual({ index: 0, total: 2 });
    expect(recordPosition([], "a")).toEqual({ index: 0, total: 1 });
  });

  it("열린 레코드가 없으면 0 / N", () => {
    expect(recordPosition(shown, null)).toEqual({ index: 0, total: 3 });
  });
});
