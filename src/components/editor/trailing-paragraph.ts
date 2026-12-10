/**
 * 끝 문단 (DATA-01). 표·목록·코드처럼 문단이 아닌 블록으로 끝나는 문서 뒤에 글을 이어 쓸 빈 문단을 둔다.
 *
 * StarterKit의 TrailingNode를 쓰지 않는 이유: 그 확장은 어떤 트랜잭션이든(언어 표시·선택 이동 등)
 * 처음 한 번 끝 문단을 붙인다. 그래서 페이지를 열기만 해도 문서가 바뀌어 저장되고,
 * 폴더 동기화(sync.md §17)에서는 두 기기가 서로 다른 id의 빈 문단을 붙여 갈라진다.
 *
 * 여기서는
 * - 사용자가 문서를 고친 트랜잭션 뒤에만 붙인다(블록 id만 고친 것·`preventUpdate` 불러오기는 빼고).
 * - 열기만 한 문서는 그대로 두고, 아래 빈 곳을 누르면 `appendEndParagraph`로 붙이고 캐럿을 둔다.
 */
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { isBlockIdOnly } from "./block-id";

const key = new PluginKey("trailingParagraph");

/**
 * 끝 문단만 붙인 트랜잭션 표시. 문서 끝에만 넣으므로 앞쪽 위치는 그대로다 —
 * 「문서가 바뀌면 닫는」 메뉴(링크 붙여 넣기 등)는 이 표시가 있으면 닫지 않는다.
 */
export const isTrailingParagraph = (tr: Transaction): boolean => tr.getMeta(key) === true;

/** 끝에 빈 문단이 필요한가 — 마지막 블록이 문단이 아니면 */
export function needsEndParagraph(doc: PMNode): boolean {
  return doc.lastChild?.type.name !== "paragraph";
}

/** 사용자가 문서를 고친 트랜잭션인가 */
function isUserEdit(tr: Transaction): boolean {
  return tr.docChanged && !isBlockIdOnly(tr) && !tr.getMeta("preventUpdate");
}

/**
 * 문서 끝에 캐럿을 둔다. 끝이 문단이 아니면 빈 문단을 먼저 붙인다 — 본문 아래 빈 곳을 누를 때 쓴다.
 * 고칠 수 없는 에디터면 아무것도 하지 않는다.
 */
export function appendEndParagraph(editor: Editor): void {
  if (editor.isDestroyed || !editor.isEditable) return;
  if (!needsEndParagraph(editor.state.doc)) {
    editor.commands.focus("end");
    return;
  }
  const { state, view } = editor;
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return;
  const end = state.doc.content.size;
  const tr = state.tr.insert(end, paragraph.create());
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView());
  view.focus();
}

export const TrailingParagraph = Extension.create({
  name: "trailingParagraph",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key,
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some(isUserEdit)) return null;
          if (!needsEndParagraph(state.doc)) return null;
          const paragraph = state.schema.nodes.paragraph;
          if (!paragraph) return null;
          return state.tr.insert(state.doc.content.size, paragraph.create()).setMeta(key, true);
        },
      }),
    ];
  },
});
