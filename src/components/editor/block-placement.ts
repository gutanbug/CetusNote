// 블록(카드 · 가져온 내용)을 넣을 수 있는 자리 규칙. 붙여 넣기 · 슬래시 · 읽기 창 가져오기가 함께 쓴다
import type { ResolvedPos } from "@tiptap/pm/model";

// 표 셀 · 목록 항목 안에는 블록(카드)을 넣을 수 없다
const NO_BLOCK_PARENTS = ["tableCell", "tableHeader", "listItem", "taskItem"];

export function inCodeOrMath($pos: ResolvedPos): boolean {
  for (let d = $pos.depth; d >= 0; d--) {
    const node = $pos.node(d);
    if (node.type.spec.code || /math/i.test(node.type.name)) return true;
  }
  return false;
}

/** 이 자리에 카드(블록)를 넣을 수 있는가. 표 셀 · 목록 항목 · 코드 · 수식 안에서는 아니다 */
export function cardAllowedAt($pos: ResolvedPos): boolean {
  if (inCodeOrMath($pos)) return false;
  for (let d = $pos.depth; d > 0; d--) {
    if (NO_BLOCK_PARENTS.includes($pos.node(d).type.name)) return false;
  }
  return true;
}
