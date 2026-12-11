import { describe, expect, it } from "vitest";
import type { Decoration } from "@tiptap/pm/view";
import { Schema } from "@tiptap/pm/model";
import { BLOCK_ID_ATTR } from "@/lib/block-ids";
import {
  CONFLICT_PATH_ATTR,
  buildConflictDecorations,
  type ConflictBlock,
} from "./conflict-decorations";

/** 노드 장식의 HTML 속성은 type.attrs에 있다 */
const attrsOf = (d: Decoration): Record<string, string> =>
  (d as unknown as { type: { attrs?: Record<string, string> } }).type.attrs ?? {};

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "text*",
      attrs: { [BLOCK_ID_ATTR]: { default: null } },
      toDOM: () => ["p", 0],
    },
    text: { group: "inline" },
  },
});

/** p(a) p(b) p(c), 블록 id는 a·b·c */
function docOf(...texts: string[]) {
  return schema.node(
    "doc",
    null,
    texts.map((t) => schema.node("paragraph", { [BLOCK_ID_ATTR]: t }, t ? [schema.text(t)] : [])),
  );
}

describe("buildConflictDecorations", () => {
  it("강조 노드 장식과 위젯 자리를 충돌 블록 바로 앞에 둔다", () => {
    const doc = docOf("a", "b", "c");
    // 두 번째 블록(b)은 position 3에서 시작한다 (paragraph a는 크기 3)
    const items: ConflictBlock[] = [{ path: "block:b", bid: "b" }];
    const set = buildConflictDecorations(doc, items);
    const all = set.find();
    const nodeDeco = all.find((d) => attrsOf(d)[CONFLICT_PATH_ATTR] === "block:b");
    expect(nodeDeco).toBeDefined();
    expect(nodeDeco!.from).toBe(3);
    expect(nodeDeco!.to).toBe(6);
    expect(attrsOf(nodeDeco!).class).toBe("sn-conflict-block");

    const widget = all.find((d) => d.spec.key === "conflict:block:b");
    expect(widget).toBeDefined();
    expect(widget!.from).toBe(3);
    expect(widget!.spec.side).toBe(-1);
  });

  it("여러 충돌을 각각 위치에 맞춘다", () => {
    const doc = docOf("a", "b", "c");
    const items: ConflictBlock[] = [
      { path: "block:a", bid: "a" },
      { path: "block:c", bid: "c" },
    ];
    const all = buildConflictDecorations(doc, items).find();
    const starts = all
      .filter((d) => attrsOf(d)[CONFLICT_PATH_ATTR] !== undefined)
      .map((d) => [attrsOf(d)[CONFLICT_PATH_ATTR], d.from]);
    expect(starts).toEqual([
      ["block:a", 0],
      ["block:c", 6],
    ]);
  });

  it("문서에 없는 블록의 충돌은 장식을 만들지 않는다", () => {
    const doc = docOf("a");
    const set = buildConflictDecorations(doc, [{ path: "block:zzz", bid: "zzz" }]);
    expect(set.find()).toHaveLength(0);
  });

  it("충돌 목록이 비면 빈 장식이다", () => {
    expect(buildConflictDecorations(docOf("a"), []).find()).toHaveLength(0);
  });
});
