import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { ensureBlockIds, isBlockId } from "@/lib/block-ids";
import { createExtensions } from "./extensions";

/** SYNC-10 — 블록 id: 열기·나누기·복제·붙여 넣기·되돌리기에서 id가 늘 있고 겹치지 않는다 */
const PAGE = "01JABCDEFGHJKMNPQRSTVWXYZ0";
const p = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });
const stored = (...content: JSONContent[]) =>
  ensureBlockIds({ type: "doc", content }, PAGE) as JSONContent;

let editor: Editor | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

function make(content: JSONContent): Editor {
  host = document.createElement("div");
  document.body.appendChild(host);
  editor = new Editor({ element: host, extensions: createExtensions({}), content });
  return editor;
}

function blockIds(e: Editor): unknown[] {
  const out: unknown[] = [];
  e.state.doc.descendants((n) => {
    if (!n.isInline) out.push(n.attrs.bid);
  });
  return out;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function expectUnique(ids: unknown[]) {
  expect(ids.every(isBlockId)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
}

describe("블록 id (SYNC-10)", () => {
  it("파일에서 읽은 id는 열어도 그대로다 — 열기만 하면 바뀌지 않는다", async () => {
    const doc = stored(p("하나"), p("둘"));
    const e = make(doc);
    await tick();
    expect(blockIds(e)).toEqual((doc.content ?? []).map((n) => n.attrs?.bid));
  });

  it("id가 없는 내용(가져오기)을 열면 중첩 블록까지 모두 id를 받는다", async () => {
    const e = make({
      type: "doc",
      content: [p("a"), { type: "bulletList", content: [{ type: "listItem", content: [p("b")] }] }],
    });
    await tick();
    const ids = blockIds(e);
    expect(ids.length).toBeGreaterThanOrEqual(4); // 끝 빈 문단이 붙을 수 있다
    expectUnique(ids);
  });

  it("글 가운데서 나누면 앞 블록이 원래 id를 지키고 뒤 블록은 새 id를 받는다", () => {
    const doc = stored(p("앞뒤"));
    const original = doc.content![0]!.attrs!.bid;
    const e = make(doc);
    e.commands.setTextSelection(2);
    e.commands.splitBlock();
    const ids = blockIds(e);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(original);
    expectUnique(ids);
  });

  it("같은 id를 가진 블록을 넣으면(복제) 새 id로 바꾼다", () => {
    const doc = stored(p("원본"));
    const e = make(doc);
    e.commands.insertContentAt(e.state.doc.content.size, doc.content![0]!);
    const ids = blockIds(e);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(doc.content![0]!.attrs!.bid);
    expectUnique(ids);
  });

  it("문서에 있는 id를 담은 HTML을 붙여 넣어도 겹치지 않는다", () => {
    const doc = stored(p("원본"));
    const e = make(doc);
    const bid = String(doc.content![0]!.attrs!.bid);
    e.commands.setTextSelection(e.state.doc.content.size - 1);
    e.view.pasteHTML(`<p data-bid="${bid}">붙인 글</p><p data-bid="${bid}">또</p>`);
    const ids = blockIds(e);
    expect(ids[0]).toBe(bid);
    expectUnique(ids);
  });

  it("나눈 뒤 되돌리면 원래 블록과 id로 돌아온다", () => {
    const doc = stored(p("앞뒤"));
    const e = make(doc);
    e.commands.setTextSelection(2);
    e.commands.splitBlock();
    e.commands.undo();
    expect(blockIds(e)).toEqual([doc.content![0]!.attrs!.bid]);
    expect(e.getText()).toBe("앞뒤");
  });

  it("표 칸·목록 항목을 늘려도 모두 다른 id다", () => {
    const e = make(stored(p("x")));
    e.commands.insertTable({ rows: 3, cols: 3 });
    e.commands.setTextSelection(e.state.doc.content.size - 1);
    e.commands.insertContent({
      type: "bulletList",
      content: [{ type: "listItem", content: [p("a")] }],
    });
    e.commands.splitListItem("listItem");
    expectUnique(blockIds(e));
  });
});
