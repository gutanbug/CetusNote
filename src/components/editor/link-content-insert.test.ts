import { describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { LinkCardNode, LinkChipNode } from "./link-nodes";
import { contentBlocks, insertLinkContent, mapImportRange } from "./link-content-insert";

const URL_A = "https://cetus.atlassian.net/wiki/spaces/ENG/pages/98304/Release";

function makeEditor(content: JSONContent) {
  return new Editor({
    extensions: [
      StarterKit,
      LinkChipNode.configure({ host: null }),
      LinkCardNode.configure({ host: null }),
    ],
    content,
  });
}

const linkPara = (text: string, href: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }],
});

const FETCHED: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "릴리스" }] },
    { type: "paragraph", content: [{ type: "text", text: "본문" }] },
    { type: "mystery", content: [{ type: "text", text: "모르는 블록" }] },
    {
      type: "paragraph",
      content: [{ type: "text", text: "표식", marks: [{ type: "unknownMark" }] }],
    },
  ],
};

const types = (editor: Editor) => (editor.getJSON().content ?? []).map((n) => n.type);

describe("contentBlocks", () => {
  it("노트 스키마가 아는 블록만 남기고 알 수 없는 마크는 뗀다", () => {
    const editor = makeEditor({ type: "doc", content: [{ type: "paragraph" }] });
    const nodes = contentBlocks(editor.schema, FETCHED);
    expect(nodes.map((n) => n.type.name)).toEqual(["heading", "paragraph", "paragraph"]);
    expect(nodes[2].textContent).toBe("표식");
    expect(nodes[2].marks).toEqual([]);
    editor.destroy();
  });
});

describe("insertLinkContent", () => {
  it("링크 문단 전체를 가져온 블록으로 바꾼다", () => {
    const editor = makeEditor({ type: "doc", content: [linkPara(URL_A, URL_A)] });
    const ok = insertLinkContent(editor, { from: 1, to: 1 + URL_A.length }, URL_A, FETCHED);
    expect(ok).toBe(true);
    expect(types(editor)).toEqual(["heading", "paragraph", "paragraph"]);

    editor.destroy();
  });

  it("범위의 글자가 주소와 다르면 아무것도 바꾸지 않는다", () => {
    const editor = makeEditor({ type: "doc", content: [linkPara("고친 글", URL_A)] });
    const before = editor.getJSON();
    const ok = insertLinkContent(editor, { from: 1, to: 4 }, URL_A, FETCHED);
    expect(ok).toBe(false);
    expect(editor.getJSON()).toEqual(before);
    editor.destroy();
  });

  it("빈 문단(슬래시 위치)에 넣으면 빈 문단이 남지 않는다", () => {
    const editor = makeEditor({ type: "doc", content: [{ type: "paragraph" }] });
    const ok = insertLinkContent(editor, { from: 1, to: 1 }, URL_A, FETCHED);
    expect(ok).toBe(true);
    expect(types(editor)).toEqual(["heading", "paragraph", "paragraph"]);
    editor.destroy();
  });

  it("빈 범위인데 문단에 글자가 있으면(가져오는 동안 입력) 문단을 가르지 않고 뒤에 넣는다", () => {
    const editor = makeEditor({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "계속 입력한 글" }] }],
    });
    const ok = insertLinkContent(editor, { from: 1, to: 1 }, URL_A, FETCHED);
    expect(ok).toBe(true);
    expect(types(editor)).toEqual(["paragraph", "heading", "paragraph", "paragraph"]);
    expect(editor.state.doc.firstChild?.textContent).toBe("계속 입력한 글");
    editor.destroy();
  });

  it("가져온 블록이 하나도 없으면 false", () => {
    const editor = makeEditor({ type: "doc", content: [linkPara(URL_A, URL_A)] });
    const ok = insertLinkContent(editor, { from: 1, to: 1 + URL_A.length }, URL_A, {
      type: "doc",
      content: [{ type: "mystery" }],
    });
    expect(ok).toBe(false);
    expect(types(editor)).toEqual(["paragraph"]);
    editor.destroy();
  });
});

describe("mapImportRange", () => {
  it("링크 앞에 친 글자만큼 범위가 밀려 링크 글자를 그대로 가리킨다", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "앞 " }, linkPara(URL_A, URL_A).content![0]!],
        },
      ],
    });
    let range = { from: 3, to: 3 + URL_A.length };
    editor.on("transaction", ({ transaction }) => {
      if (transaction.docChanged) range = mapImportRange(range, transaction.mapping);
    });
    editor.view.dispatch(editor.state.tr.insertText("새 글자 ", 1));
    editor.view.dispatch(editor.state.tr.insertText(" 뒤", range.to));
    expect(editor.state.doc.textBetween(range.from, range.to)).toBe(URL_A);
    expect(insertLinkContent(editor, range, URL_A, FETCHED)).toBe(true);
    editor.destroy();
  });

  it("빈 범위는 그 자리 뒤에 친 글자 앞에 남는다", () => {
    const editor = makeEditor({ type: "doc", content: [{ type: "paragraph" }] });
    let range = { from: 1, to: 1 };
    editor.on("transaction", ({ transaction }) => {
      if (transaction.docChanged) range = mapImportRange(range, transaction.mapping);
    });
    editor.view.dispatch(editor.state.tr.insertText("입력", 1));
    expect(range).toEqual({ from: 1, to: 1 });
    editor.destroy();
  });
});
