/**
 * 충돌 블록 표시 확장 (SYNC-07, sync.md §11.3). 해결 화면의 합친 결과 편집기에서만 쓴다.
 * 충돌 블록에는 강조 클래스를 주고, 그 바로 앞에 `data-conflict-slot="<path>"` 위젯을 둔다.
 * 위젯 자리에 React가 충돌 카드를 포털로 붙인다. 위치는 블록 id(bid)로 다시 찾으므로 글을 고쳐도 맞는다.
 */
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { BLOCK_ID_ATTR } from "@/lib/block-ids";

/** 충돌 한 건: 경로(`block:<bid>`)와 그 블록의 bid */
export type ConflictBlock = { path: string; bid: string };

export const CONFLICT_SLOT_ATTR = "data-conflict-slot";
export const CONFLICT_PATH_ATTR = "data-conflict-path";

const conflictKey = new PluginKey<{ items: ConflictBlock[]; set: DecorationSet }>(
  "conflictDecorations",
);

/** 문서에서 충돌 블록을 찾아 강조 노드 장식과 위젯 자리를 만든다. 못 찾은 충돌은 건너뛴다 */
export function buildConflictDecorations(doc: PMNode, items: ConflictBlock[]): DecorationSet {
  if (items.length === 0) return DecorationSet.empty;
  const byBid = new Map(items.map((i) => [i.bid, i.path]));
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    const bid: unknown = node.attrs?.[BLOCK_ID_ATTR];
    if (typeof bid !== "string") return true;
    const path = byBid.get(bid);
    if (path === undefined) return true;
    decos.push(
      Decoration.node(pos, pos + node.nodeSize, {
        class: "sn-conflict-block",
        [CONFLICT_PATH_ATTR]: path,
      }),
    );
    decos.push(
      Decoration.widget(
        pos,
        () => {
          const el = document.createElement("div");
          el.setAttribute(CONFLICT_SLOT_ATTR, path);
          el.contentEditable = "false";
          return el;
        },
        { side: -1, key: `conflict:${path}`, ignoreSelection: true, stopEvent: () => true },
      ),
    );
    return true;
  });
  return DecorationSet.create(doc, decos);
}

/** 충돌 목록을 바꾼다 (실행 취소 기록에 넣지 않는다). 빈 배열이면 장식을 모두 지운다 */
export function setConflictBlocks(editor: Editor, items: ConflictBlock[]): void {
  const tr: Transaction = editor.state.tr
    .setMeta(conflictKey, items)
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

export const ConflictDecorations = Extension.create({
  name: "conflictDecorations",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: conflictKey,
        state: {
          init: () => ({ items: [] as ConflictBlock[], set: DecorationSet.empty }),
          apply(tr: Transaction, prev, _old: EditorState, next: EditorState) {
            const meta = tr.getMeta(conflictKey) as ConflictBlock[] | undefined;
            if (meta === undefined && !tr.docChanged) return prev;
            const items = meta ?? prev.items;
            return { items, set: buildConflictDecorations(next.doc, items) };
          },
        },
        props: {
          decorations(state) {
            return conflictKey.getState(state)?.set;
          },
        },
      }),
    ];
  },
});
