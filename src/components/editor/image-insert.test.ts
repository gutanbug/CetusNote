import { Editor, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { insertFiles } from "./image";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

/** 자리 계산만 보는 테스트용 이미지 노드 (실제 노드 뷰는 React가 그린다) */
const StubImage = Node.create({
  name: "image",
  group: "block",
  atom: true,
  addAttributes() {
    return { src: { default: null } };
  },
  addCommands() {
    return {
      insertImage:
        (src: string, at?: number) =>
        ({ chain }) =>
          chain()
            .insertContentAt(at ?? 0, { type: this.name, attrs: { src } })
            .run(),
    };
  },
});

describe("이미지 붙여 넣기 · 저장을 기다리는 동안 편집이 있어도 자리를 따라간다", () => {
  it("저장 중 앞에 글을 넣으면 이미지는 원래 문단 사이에 들어간다", async () => {
    const editor = new Editor({
      extensions: [StarterKit, StubImage],
      content: { type: "doc", content: [para("가"), para("나")] },
    });
    // 화면 없이 만든 편집기는 isDestroyed가 참이라 insertFiles가 바로 돌아간다. 마운트된 편집기처럼 되돌린다
    Object.defineProperty(editor, "isDestroyed", { get: () => false });
    const file = new File(["x"], "a.png", { type: "image/png" });
    const upload = async () => {
      // 저장 중 사용자가 문서 맨 앞에 글을 넣는다
      editor.view.dispatch(editor.state.tr.insertText("XX", 1));
      return "assets/a.png";
    };
    await insertFiles(editor, [file], 3, upload);
    expect(editor.state.doc.child(0).textContent).toBe("XX가");
    expect(editor.state.doc.child(1).type.name).toBe("image");
    expect(editor.state.doc.child(2).textContent).toBe("나");
    editor.destroy();
  });
});
