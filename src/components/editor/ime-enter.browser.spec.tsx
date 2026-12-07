import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { createExtensions } from "./extensions";

/**
 * EDIT-10 — 체크리스트에서 Enter. 한글 조합 직후의 Enter는 WebKit에서 ProseMirror가 keydown을 건너뛰고
 * 브라우저 기본 동작(`beforeinput: insertParagraph`)으로 온다. 그 경로도 새 할 일을 만들어야 한다.
 */
let editor: Editor | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

function setup(): Editor {
  host = document.createElement("div");
  document.body.appendChild(host);
  editor = new Editor({ element: host, extensions: createExtensions({}), content: "<p></p>" });
  editor.commands.setTextSelection(1);
  for (const ch of "[ ] 할 일") {
    const { from, to } = editor.state.selection;
    const insert = () => editor!.state.tr.insertText(ch, from, to);
    const handled = editor.view.someProp("handleTextInput", (f) =>
      f(editor!.view, from, to, ch, insert),
    );
    if (!handled) editor.view.dispatch(insert());
  }
  return editor;
}

function keyEnter(e: Editor) {
  const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  e.view.someProp("handleKeyDown", (f) => f(e.view, ev));
}

/** 에디터가 놓친 Enter: 브라우저가 보내는 기본 줄 나누기 */
function nativeEnter(e: Editor): boolean {
  const ev = new InputEvent("beforeinput", {
    inputType: "insertParagraph",
    bubbles: true,
    cancelable: true,
  });
  return !e.view.dom.dispatchEvent(ev);
}

const items = (e: Editor) => {
  const out: string[] = [];
  e.state.doc.descendants((n) => {
    if (n.type.name === "taskItem") out.push(n.textContent);
  });
  return out;
};
const cursorIn = (e: Editor) => e.state.selection.$from.node(-1).type.name;

describe("EDIT-10 체크리스트 Enter", () => {
  it("Enter 키로 새 할 일을 만든다", () => {
    const e = setup();
    keyEnter(e);
    expect(items(e)).toEqual(["할 일", ""]);
    expect(cursorIn(e)).toBe("taskItem");
  });

  it("에디터가 놓친 Enter(insertParagraph)도 새 할 일을 만들고 기본 동작을 막는다", () => {
    const e = setup();
    expect(nativeEnter(e)).toBe(true);
    expect(items(e)).toEqual(["할 일", ""]);
    expect(cursorIn(e)).toBe("taskItem");
  });

  it("빈 할 일에서 Enter를 한 번 더 치면 할 일이 없어지고 일반 문단이 된다", () => {
    const e = setup();
    keyEnter(e);
    keyEnter(e);
    expect(items(e)).toEqual(["할 일"]);
    expect(e.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(cursorIn(e)).toBe("doc");
  });

  it("놓친 Enter 경로에서도 빈 할 일은 없어진다", () => {
    const e = setup();
    nativeEnter(e);
    nativeEnter(e);
    expect(items(e)).toEqual(["할 일"]);
    expect(cursorIn(e)).toBe("doc");
  });
});
