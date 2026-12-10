import { describe, expect, it } from "vitest";
import { ensureBlockIds, isBlockId, newBlockId, stripBlockIds } from "./block-ids";

type J = { type: string; attrs?: Record<string, unknown>; content?: J[]; text?: string };
const t = (text: string): J => ({ type: "text", text });
const p = (text: string, bid?: unknown): J => ({
  type: "paragraph",
  ...(bid === undefined ? {} : { attrs: { bid } }),
  content: [t(text)],
});
const doc = (...content: J[]) => ({ type: "doc" as const, content });

/** 문서의 블록 id를 앞에서부터 (인라인 제외) */
function bids(node: J, out: unknown[] = []): unknown[] {
  for (const c of node.content ?? []) bids(c, out);
  if (node.type !== "doc" && node.type !== "text" && node.type !== "emoji")
    out.push(node.attrs?.bid);
  return out;
}

const PAGE = "01JABCDEFGHJKMNPQRSTVWXYZ0";

describe("ensureBlockIds (SYNC-10)", () => {
  it("빠진 id를 채우고, 같은 페이지·같은 위치면 언제 읽어도 같은 id다", () => {
    const input = doc(p("하나"), p("둘"));
    const a = ensureBlockIds(input, PAGE);
    const b = ensureBlockIds(structuredClone(input), PAGE);
    expect(a).toEqual(b);
    const ids = bids(a as J);
    expect(ids.every(isBlockId)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it("다른 페이지면 같은 위치라도 다른 id다", () => {
    const a = bids(ensureBlockIds(doc(p("x")), PAGE) as J);
    const b = bids(ensureBlockIds(doc(p("x")), "01JZZZZZZZZZZZZZZZZZZZZZZZ") as J);
    expect(a[0]).not.toBe(b[0]);
  });

  it("바꿀 것이 없으면 같은 객체를 돌려준다", () => {
    const input = doc(p("하나", "aaaaaaaaaa"), p("둘", "bbbbbbbbbb"));
    expect(ensureBlockIds(input, PAGE)).toBe(input);
  });

  it("중첩 블록(목록 항목·표 칸)에도 id를 주고, 인라인 노드에는 주지 않는다", () => {
    const input = doc(
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [p("항목")] }],
      },
      {
        type: "table",
        content: [{ type: "tableRow", content: [{ type: "tableCell", content: [p("칸")] }] }],
      },
      { type: "paragraph", content: [t("a"), { type: "emoji", attrs: { name: "smile" } }] },
    );
    const out = ensureBlockIds(input, PAGE) as J;
    const ids = bids(out);
    expect(ids).toHaveLength(8);
    expect(ids.every(isBlockId)).toBe(true);
    expect(new Set(ids).size).toBe(8);
    const emoji = out.content![2]!.content![1]!;
    expect(emoji.attrs).toEqual({ name: "smile" });
  });

  it("겹친 id는 앞의 것을 살리고 뒤의 것만 새로 만든다", () => {
    const out = ensureBlockIds(doc(p("앞", "dupdupdupd"), p("뒤", "dupdupdupd")), PAGE) as J;
    const [first, second] = bids(out);
    expect(first).toBe("dupdupdupd");
    expect(second).not.toBe("dupdupdupd");
    expect(isBlockId(second)).toBe(true);
  });

  it("잘못된 id(형식·타입)는 새로 만들고, 기존 속성은 그대로 둔다", () => {
    const input = doc(
      { type: "heading", attrs: { level: 2, bid: "NOT VALID!" }, content: [t("제목")] },
      p("x", 42),
    );
    const out = ensureBlockIds(input, PAGE) as J;
    expect(out.content![0]!.attrs!.level).toBe(2);
    expect(bids(out).every(isBlockId)).toBe(true);
  });

  it("새로 만든 id가 뒤에 있는 기존 id와 겹치지 않는다", () => {
    // 첫 블록이 받을 결정적 id를 뒤 블록이 이미 쓰고 있어도 둘은 달라야 한다
    const taken = bids(ensureBlockIds(doc(p("x")), PAGE) as J)[0] as string;
    const out = ensureBlockIds(doc(p("x"), p("y", taken)), PAGE) as J;
    const [a, b] = bids(out);
    expect(b).toBe(taken);
    expect(a).not.toBe(taken);
  });

  it("newBlockId는 형식에 맞고 거의 겹치지 않는다", () => {
    const ids = Array.from({ length: 2000 }, newBlockId);
    expect(ids.every(isBlockId)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("stripBlockIds는 bid만 빼고, 빈 attrs는 없앤다", () => {
    const input = doc(
      { type: "heading", attrs: { level: 1, bid: "aaaaaaaaaa" }, content: [t("h")] },
      p("x", "bbbbbbbbbb"),
    );
    expect(stripBlockIds(input)).toEqual(
      doc({ type: "heading", attrs: { level: 1 }, content: [t("h")] }, p("x")),
    );
  });
});
