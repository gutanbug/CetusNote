/**
 * 블록 id 확장 (SYNC-10, 스키마 11). 모든 블록 노드에 `bid`(HTML `data-bid`)를 둔다.
 * - 나누면 뒤 블록은 id 없이 시작하고(keepOnSplit: false), 문서가 바뀔 때마다 빈 id·겹친 id를 정리한다.
 *   겹치면 앞의 것을 살리고 뒤의 것에 새 id를 준다 — 복제·붙여 넣기·끌어 놓기가 모두 여기로 온다.
 * - 처음 열 때 id가 빠진 블록(가져오기 등)은 한 번 채운다. 실행 취소 기록에는 넣지 않는다.
 * 파일에서 읽은 문서의 빈 id는 저장 계층(`lib/block-ids`)이 미리 채우므로 보통은 아무 일도 하지 않는다.
 *
 * Tiptap UniqueID 확장(MIT)을 쓰지 않는 이유: 붙여 넣기 처리(transformPasted·paste 이벤트)가
 * 링크 붙여 넣기 메뉴(ED-LinkPasteMenu)와 부딪치고, 글 가운데서 나눈 블록의 id 겹침을 놓친다.
 */
import { Extension, getSchema, type AnyExtension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { BLOCK_ID_ATTR, INLINE_NODE_TYPES, isBlockId, newBlockId } from "@/lib/block-ids";

/** 스키마의 블록 노드 이름(doc·인라인 제외) */
export function blockNodeTypes(extensions: AnyExtension[]): string[] {
  const schema = getSchema(extensions);
  return Object.entries(schema.nodes)
    .filter(([name, type]) => name !== "doc" && !type.isInline && !INLINE_NODE_TYPES.has(name))
    .map(([name]) => name);
}

/** 빈 id·겹친 id를 고치는 트랜잭션. 고칠 것이 없으면 null */
function fixIds(state: EditorState, types: Set<string>): Transaction | null {
  const seen = new Set<string>();
  const tr = state.tr;
  state.doc.descendants((node: PMNode, pos: number) => {
    if (!types.has(node.type.name)) return true;
    const id: unknown = node.attrs[BLOCK_ID_ATTR];
    if (isBlockId(id) && !seen.has(id)) {
      seen.add(id);
      return true;
    }
    let next = newBlockId();
    while (seen.has(next)) next = newBlockId();
    seen.add(next);
    tr.setNodeAttribute(pos, BLOCK_ID_ATTR, next);
    return true;
  });
  return tr.steps.length ? tr.setMeta(blockIdKey, true) : null;
}

const blockIdKey = new PluginKey("blockId");

/**
 * id만 고친 트랜잭션 표시. 글자·위치는 그대로라 「문서가 바뀌면 닫는」 메뉴(링크 붙여 넣기 등)는
 * 이 표시가 있으면 닫지 않는다.
 */
export const isBlockIdOnly = (tr: Transaction): boolean => tr.getMeta(blockIdKey) === true;

const BlockId = Extension.create<{ types: string[] }>({
  name: "blockId",
  addOptions: () => ({ types: [] }),
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          [BLOCK_ID_ATTR]: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el) => el.getAttribute(`data-${BLOCK_ID_ATTR}`),
            renderHTML: (attrs) => {
              const id: unknown = attrs[BLOCK_ID_ATTR];
              return id ? { [`data-${BLOCK_ID_ATTR}`]: id } : {};
            },
          },
        },
      },
    ];
  },
  onCreate() {
    const tr = fixIds(this.editor.state, new Set(this.options.types));
    if (tr) this.editor.view.dispatch(tr.setMeta("addToHistory", false));
  },
  addProseMirrorPlugins() {
    const types = new Set(this.options.types);
    return [
      new Plugin({
        key: blockIdKey,
        appendTransaction: (transactions, _old, state) =>
          transactions.some((tr) => tr.docChanged) ? fixIds(state, types) : null,
      }),
    ];
  },
});

export function blockIdExtension(extensions: AnyExtension[]): AnyExtension {
  return BlockId.configure({ types: blockNodeTypes(extensions) });
}
