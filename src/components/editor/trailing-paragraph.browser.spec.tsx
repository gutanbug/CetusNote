import { Editor, type JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { ensureBlockIds } from "@/lib/block-ids";
import { createExtensions } from "./extensions";
import { appendEndParagraph } from "./trailing-paragraph";

/** DATA-01 — 표·목록으로 끝나는 페이지는 열기만 해서는 바뀌거나 저장되지 않는다 (sync.md §17) */
const PAGE = "01JABCDEFGHJKMNPQRSTVWXYZ0";
const p = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });
const stored = (...content: JSONContent[]) =>
  ensureBlockIds({ type: "doc", content }, PAGE) as JSONContent;

const table: JSONContent = {
  type: "table",
  content: [{ type: "tableRow", content: [{ type: "tableCell", content: [p("칸")] }] }],
};
const list: JSONContent = {
  type: "bulletList",
  content: [{ type: "listItem", content: [p("항목")] }],
};

let editor: Editor | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

function open(content: JSONContent) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const updates: JSONContent[] = [];
  editor = new Editor({
    element: host,
    extensions: createExtensions({}),
    content,
    onUpdate: ({ editor: e }) => updates.push(e.getJSON()),
  });
  return { editor, updates };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const lastType = (e: Editor) => e.state.doc.lastChild?.type.name;

describe("끝 문단 (DATA-01)", () => {
  it.each([
    ["표로", table, "table"],
    ["목록으로", list, "bulletList"],
  ])("%s 끝나는 페이지: 열고·표시를 바꾸고·캐럿을 옮겨도 그대로다", async (_n, block, last) => {
    const doc = stored(p("머리말"), block);
    const { editor: e, updates } = open(doc);
    await tick();
    // note-editor가 열 때 보내는 언어 표시(문서는 그대로인 트랜잭션)
    e.view.dispatch(e.state.tr.setMeta("locale", "ko"));
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 2)));
    e.commands.focus("end");
    await tick();

    expect(lastType(e)).toBe(last);
    expect(e.getJSON()).toEqual(e.schema.nodeFromJSON(doc).toJSON());
    expect(updates).toEqual([]);
  });

  it("블록 id만 채우는 열기도 끝 문단을 붙이지 않는다", async () => {
    const { editor: e } = open({ type: "doc", content: [p("머리말"), { type: "horizontalRule" }] });
    await tick();
    e.view.dispatch(e.state.tr.setMeta("locale", "ko"));
    expect(lastType(e)).toBe("horizontalRule");
  });

  it("사용자가 고치면 끝에 빈 문단(새 블록 id)을 붙인다", async () => {
    const { editor: e, updates } = open(stored(p("머리말"), table));
    await tick();
    e.view.dispatch(e.state.tr.insertText("앞", 1));
    expect(lastType(e)).toBe("paragraph");
    expect(e.state.doc.lastChild?.textContent).toBe("");
    expect(e.state.doc.lastChild?.attrs.bid).toBeTruthy();
    expect(updates.length).toBeGreaterThan(0);
  });

  it("본문 아래를 누르면(appendEndParagraph) 빈 문단을 한 번만 붙이고 캐럿을 둔다", async () => {
    const { editor: e } = open(stored(p("머리말"), list));
    await tick();
    const count = e.state.doc.childCount;
    appendEndParagraph(e);
    expect(e.state.doc.childCount).toBe(count + 1);
    expect(lastType(e)).toBe("paragraph");
    expect(e.state.selection.$from.parent).toBe(e.state.doc.lastChild);
    appendEndParagraph(e);
    expect(e.state.doc.childCount).toBe(count + 1);
  });

  it("읽기 전용이면 appendEndParagraph는 아무것도 하지 않는다", async () => {
    const { editor: e } = open(stored(p("머리말"), table));
    await tick();
    e.setEditable(false);
    appendEndParagraph(e);
    expect(lastType(e)).toBe("table");
  });
});
