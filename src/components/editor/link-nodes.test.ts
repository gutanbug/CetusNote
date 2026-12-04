import { describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { LinkCardNode, LinkChipNode } from "./link-nodes";

const URL_A = "https://a.test/PROJ-1";
const SNAP = { provider: "jira" as const, key: "PROJ-1", summary: "로그인 실패" };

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

const linkPara = (text: string, href: string, extra: JSONContent[] = []): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }, ...extra],
});

/** 문서에서 첫 번째 노드 위치 찾기 */
function posOf(editor: Editor, name: string) {
  let at = -1;
  editor.state.doc.descendants((n, pos) => {
    if (at < 0 && n.type.name === name) at = pos;
  });
  return at;
}

function selectLink(editor: Editor) {
  let from = -1;
  let to = -1;
  editor.state.doc.descendants((n, pos) => {
    if (from < 0 && n.isText && n.marks.some((m) => m.type.name === "link")) {
      from = pos;
      to = pos + n.nodeSize;
    }
  });
  editor.commands.setTextSelection({ from, to });
}

describe("link chip / card conversions (§2.1 · §2.3)", () => {
  it("turns a link mark into a chip inside the paragraph", () => {
    const editor = makeEditor({ type: "doc", content: [linkPara(URL_A, URL_A)] });
    selectLink(editor);
    expect(editor.commands.convertLinkMarkTo("chip")).toBe(true);
    const chip = editor.state.doc.firstChild!.firstChild!;
    expect(chip.type.name).toBe("linkChip");
    expect(chip.attrs.url).toBe(URL_A);
    expect(chip.attrs.snapshot).toBeNull();
    editor.destroy();
  });

  it("replaces the paragraph with a card when the link is its only content", () => {
    const editor = makeEditor({ type: "doc", content: [linkPara(URL_A, URL_A)] });
    selectLink(editor);
    expect(editor.commands.convertLinkMarkTo("card")).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.firstChild!.type.name).toBe("linkCard");
    editor.destroy();
  });

  it("inserts a card after the paragraph when other text is present", () => {
    const editor = makeEditor({
      type: "doc",
      content: [linkPara(URL_A, URL_A, [{ type: "text", text: " 참고" }])],
    });
    selectLink(editor);
    expect(editor.commands.convertLinkMarkTo("card")).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(editor.state.doc.child(1).type.name).toBe("linkCard");
    editor.destroy();
  });

  it("converts a chip back to a link text with the snapshot title", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "linkChip", attrs: { url: URL_A, snapshot: SNAP, fetchedAt: null } }],
        },
      ],
    });
    editor.commands.setNodeSelection(posOf(editor, "linkChip"));
    expect(editor.commands.convertLinkNodeTo("link")).toBe(true);
    const text = editor.state.doc.firstChild!.firstChild!;
    expect(text.text).toBe("PROJ-1 로그인 실패");
    expect(text.marks[0].attrs.href).toBe(URL_A);
    editor.destroy();
  });

  it("marks a snapshot update transaction as not undoable (§4)", () => {
    const editor = makeEditor({ type: "doc", content: [linkPara(URL_A, URL_A)] });
    selectLink(editor);
    editor.commands.convertLinkMarkTo("chip");
    const metas: unknown[] = [];
    editor.on("transaction", ({ transaction }) => metas.push(transaction.getMeta("addToHistory")));
    editor.commands.updateLinkSnapshots(URL_A, SNAP, "2026-12-04T00:00:00.000Z");
    expect(editor.state.doc.firstChild!.firstChild!.attrs.snapshot).toEqual(SNAP);
    expect(metas).toContain(false);
    editor.destroy();
  });
});
