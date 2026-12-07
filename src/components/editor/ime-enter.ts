import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/** ProseMirror가 DOM 변경을 Enter로 바꿀 때 쓰는 것과 같은 모양의 keydown 이벤트 */
function enterEvent(): KeyboardEvent {
  const event = new Event("keydown", { bubbles: true, cancelable: true }) as KeyboardEvent;
  Object.defineProperties(event, {
    keyCode: { value: 13 },
    key: { value: "Enter" },
    code: { value: "Enter" },
  });
  return event;
}

function runEnter(view: EditorView): boolean {
  return !!view.someProp("handleKeyDown", (f) => f(view, enterEvent()));
}

/**
 * EDIT-10 — 한글 조합 직후의 Enter를 에디터 Enter로 처리한다.
 *
 * WebKit(macOS 데스크톱 앱)은 조합을 끝내는 Enter의 keydown을 compositionend 바로 뒤에 보낸다.
 * ProseMirror는 일본어 입력기의 "확정 Enter"로 보고 이 keydown을 건너뛴다(`inOrNearComposition`).
 * 그러면 브라우저가 직접 줄을 나누는데, 체크리스트 항목(노드 뷰) 안에서는 새 항목이 아니라
 * 같은 항목 안의 빈 줄이 된다. 그래서 Enter를 한 번 더 쳐야 새 할 일이 생겼다.
 *
 * keydown을 에디터가 처리하면 기본 동작이 막혀 `insertParagraph`가 오지 않는다.
 * 따라서 여기로 오는 `insertParagraph`는 에디터가 놓친 Enter다. 기본 동작을 막고
 * 에디터의 Enter 단축키(목록 나누기 등)를 대신 실행한다. 조합이 아직 끝나지 않았으면 끝난 뒤에 실행한다.
 * 일본어 확정 Enter는 `insertParagraph`를 보내지 않으므로 영향이 없다.
 */
export const ImeEnter = Extension.create({
  name: "imeEnter",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("imeEnter"),
        props: {
          handleDOMEvents: {
            beforeinput: (view, event) => {
              if (event.inputType !== "insertParagraph" || !view.editable) return false;
              if (!view.composing) {
                if (!runEnter(view)) return false;
                event.preventDefault();
                return true;
              }
              event.preventDefault();
              view.dom.addEventListener(
                "compositionend",
                () => setTimeout(() => !view.isDestroyed && runEnter(view)),
                { once: true },
              );
              return true;
            },
          },
        },
      }),
    ];
  },
});
