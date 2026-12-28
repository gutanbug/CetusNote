import { describe, expect, it } from "vitest";
import { findImported, hashBytes, readImported, rememberImported } from "./imported-files";

const h = (c: string) => c.repeat(64);

describe("가져온 파일 기억 (EDIT-51)", () => {
  it("같은 내용 · 같은 이름이면 가져온 문서를 찾는다", () => {
    const list = rememberImported([], { hash: h("a"), name: "a.md", pageId: "p1" });
    expect(findImported(list, h("a"), "a.md")).toBe("p1");
    expect(findImported(list, h("b"), "a.md")).toBeUndefined();
    expect(findImported(list, h("a"), "b.md")).toBeUndefined();
  });

  it("같은 파일을 다시 적으면 옮겨 적고, 넘치면 오래된 것부터 버린다", () => {
    let list = rememberImported([], { hash: h("a"), name: "a.md", pageId: "p1" });
    list = rememberImported(list, { hash: h("b"), name: "b.md", pageId: "p2" });
    list = rememberImported(list, { hash: h("a"), name: "a.md", pageId: "p3" }, 2);
    expect(list.map((f) => f.pageId)).toEqual(["p2", "p3"]);
    list = rememberImported(list, { hash: h("c"), name: "c.md", pageId: "p4" }, 2);
    expect(list.map((f) => f.pageId)).toEqual(["p3", "p4"]);
  });

  it("설정 파일의 깨진 항목은 버린다", () => {
    const ok = { hash: h("a"), name: "a.md", pageId: "p1" };
    expect(
      readImported([ok, { hash: "짧음", name: "x", pageId: "p" }, null, { ...ok, pageId: "" }]),
    ).toEqual([ok]);
    expect(readImported("x")).toEqual([]);
  });

  it("내용 해시는 SHA-256 16진수", async () => {
    expect(await hashBytes(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
