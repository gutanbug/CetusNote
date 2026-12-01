import type { Node as PMNode } from "@tiptap/pm/model";
import { findHangul, foldText, hangulPatterns } from "@/lib/hangul";

/** 글이 아닌 인라인 노드(멘션·수식·줄바꿈) 자리 — 검색어가 그 너머로 이어 맞지 않게 */
const OBJECT = "￼";

/**
 * 검색 결과로 연 페이지에서 검색어가 처음 맞은 곳 (SRCH-01).
 * ⌘K 검색 인덱스와 같은 규칙(글자 그대로 · 초성 · 입력 중 음절)으로 글 블록마다 찾는다.
 * 문서 위치 [from, to)를 돌려주고, 없으면 null.
 */
export function firstSearchMatch(doc: PMNode, query: string): { from: number; to: number } | null {
  const pats = hangulPatterns(query);
  if (!pats.length) return null;
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    let text = "";
    const at: number[] = []; // 글자 → 문서 위치
    node.forEach((child, offset) => {
      const p = pos + 1 + offset;
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) at.push(p + i);
        text += child.text;
      } else {
        at.push(p);
        text += OBJECT;
      }
    });
    const folded = foldText(text);
    // 정규화로 길이가 바뀌면 위치가 어긋난다 — 그 블록은 건너뛴다
    if (folded.length !== text.length) return false;
    const span = findHangul(folded, pats)[0];
    if (span && span[1] > span[0]) found = { from: at[span[0]]!, to: at[span[1] - 1]! + 1 };
    return false;
  });
  return found;
}
