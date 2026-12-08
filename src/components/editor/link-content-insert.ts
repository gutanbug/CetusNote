// 내용 가져오기 (EDIT-48): Confluence 본문(Tiptap JSON 조각)을 노트의 블록으로 바꿔 넣는다.
// 노트 스키마가 모르는 노드·마크는 버리고, 블록을 넣을 수 없는 자리에서는 아무것도 바꾸지 않는다.

import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Mappable } from "@tiptap/pm/transform";
import { cardAllowedAt } from "./link-paste-plugin";

/**
 * 가져오는 동안 바뀐 문서에 맞춰 범위를 옮긴다 (순수 함수).
 * - 붙여 넣은 링크 범위: 앞에 친 글자만큼 함께 밀리고, 바로 뒤에 친 글자는 범위에 들지 않는다.
 * - 빈 범위(슬래시 자리): 그 뒤에 친 글자 앞에 남는다 — 문단이 채워졌으면 insertLinkContent가 문단 뒤에 넣는다.
 */
export function mapImportRange(
  range: { from: number; to: number },
  mapping: Mappable,
): { from: number; to: number } {
  if (range.from === range.to) {
    const at = mapping.map(range.from, -1);
    return { from: at, to: at };
  }
  return { from: mapping.map(range.from, 1), to: mapping.map(range.to, -1) };
}

/** 노트 스키마가 아는 노드·마크만 남긴 JSON 조각. 맞지 않으면 null */
function known(schema: Schema, json: JSONContent): JSONContent | null {
  if (!json.type || !schema.nodes[json.type]) return null;
  const marks = json.marks?.filter((m) => m.type in schema.marks);
  const content = json.content
    ?.map((child) => known(schema, child))
    .filter((child): child is JSONContent => child !== null);
  return { ...json, ...(marks ? { marks } : {}), ...(content ? { content } : {}) };
}

/** 가져온 문서의 블록을 노드로 만든다. 노트 스키마와 맞지 않는 블록은 건너뛴다 */
export function contentBlocks(schema: Schema, doc: JSONContent): PMNode[] {
  const out: PMNode[] = [];
  for (const json of doc.content ?? []) {
    const clean = known(schema, json);
    if (!clean) continue;
    try {
      const node = schema.nodeFromJSON(clean);
      node.check();
      if (node.isBlock) out.push(node);
    } catch {
      // 스키마와 맞지 않는 블록은 버린다
    }
  }
  return out;
}

/**
 * 범위(from~to)의 링크 글자를 가져온 블록으로 바꾼다. 한 트랜잭션이라 실행 취소 한 번으로 돌아간다.
 * - 범위가 비어 있으면(슬래시 위치) 빈 문단은 그 문단을 대신하고, 글자가 있는 문단이면 문단 뒤에 넣는다(문장을 가르지 않는다).
 * - 범위가 문단 전체 링크 글자면 문단을 대신한다(빈 문단이 남지 않게).
 * - 범위의 글자가 url과 다르거나(사용자가 고친 경우), 블록을 넣을 수 없는 자리면 false를 돌려주고 아무것도 바꾸지 않는다.
 */
export function insertLinkContent(
  editor: Editor,
  range: { from: number; to: number },
  url: string,
  doc: JSONContent,
): boolean {
  const { state } = editor;
  const nodes = contentBlocks(state.schema, doc);
  const { from, to } = range;
  if (nodes.length === 0 || from > to || to > state.doc.content.size) return false;
  if (from !== to && state.doc.textBetween(from, to) !== url) return false;
  const $from = state.doc.resolve(from);
  if (!cardAllowedAt($from)) return false;
  const parent = $from.parent;
  const wholeBlock =
    parent.isTextblock &&
    (from === to ? parent.content.size === 0 : from === $from.start() && to === $from.end());
  // 빈 범위인데 문단에 글자가 있으면(가져오는 동안 계속 입력) 문단을 가르지 않고 뒤에 넣는다
  const afterBlock = from === to && parent.isTextblock && !wholeBlock && $from.depth > 0;
  const start = wholeBlock ? $from.before() : afterBlock ? $from.after() : from;
  const end = wholeBlock ? $from.after() : afterBlock ? start : to;
  editor.view.dispatch(state.tr.replaceWith(start, end, nodes).scrollIntoView());
  return true;
}
