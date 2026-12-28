import { describe, expect, it } from "vitest";
import { isLetterKey } from "./key-letter";

describe("isLetterKey", () => {
  it("라틴 글자는 입력된 글자로 본다(자리와 달라도)", () => {
    expect(isLetterKey({ key: "T", code: "KeyT" }, "t")).toBe(true);
    // 드보락: 자리는 N이지만 글자는 b
    expect(isLetterKey({ key: "b", code: "KeyN" }, "n")).toBe(false);
    expect(isLetterKey({ key: "b", code: "KeyN" }, "b")).toBe(true);
  });
  it("한글 입력 상태에서는 자판 자리로 본다", () => {
    expect(isLetterKey({ key: "ㅅ", code: "KeyT" }, "t")).toBe(true);
    expect(isLetterKey({ key: "ㅅ", code: "KeyT" }, "w")).toBe(false);
  });
});
