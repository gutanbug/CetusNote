/**
 * 충돌 고르기 순수 로직 (SYNC-07, sync.md §11.2). 화면·저장소를 모른다.
 * 페이지 객체는 바꾸지 않고 새로 만든다.
 */
import { BLOCK_ID_ATTR, INLINE_NODE_TYPES, newBlockId } from "@/lib/block-ids";
import type {
  ConflictItem,
  ConflictPick,
  ConflictSession,
  DocJSON,
  Page,
} from "@/lib/storage/types";

type Picks = Record<string, ConflictPick>;
type Node = { type: string; attrs?: Record<string, unknown>; content?: unknown[] } & Record<
  string,
  unknown
>;

const isNode = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && typeof (v as Node).type === "string";

/** 블록 노드: 인라인(글자 안) 노드가 아니고 doc도 아니다 */
const isBlockNode = (v: unknown): v is Node =>
  isNode(v) && v.type !== "doc" && !INLINE_NODE_TYPES.has(v.type);

const bidOf = (n: Node): string | null => {
  const b = n.attrs?.[BLOCK_ID_ATTR];
  return typeof b === "string" ? b : null;
};

const blockChildren = (n: Node): Node[] =>
  Array.isArray(n.content) ? n.content.filter(isBlockNode) : [];

const hasBlockChildren = (n: Node): boolean => blockChildren(n).length > 0;

const inlineOf = (n: Node): unknown[] =>
  Array.isArray(n.content) ? n.content.filter((c) => !isBlockNode(c)) : [];

/** 문서에서 bid 노드를 찾는다 (깊이 우선) */
function findNode(nodes: unknown[] | undefined, bid: string): Node | null {
  if (!Array.isArray(nodes)) return null;
  for (const c of nodes) {
    if (!isNode(c)) continue;
    if (bidOf(c) === bid) return c;
    const inner = findNode(c.content, bid);
    if (inner) return inner;
  }
  return null;
}

/**
 * bid 노드를 찾아 replace가 준 노드 목록으로 바꾼다. 바뀌었으면 새 배열, 못 찾았으면 null.
 * 바뀐 경로의 조상만 새로 만든다.
 */
function replaceNode(
  nodes: unknown[],
  bid: string,
  replace: (n: Node) => unknown[],
): unknown[] | null {
  let changed = false;
  const out: unknown[] = [];
  for (const c of nodes) {
    if (isNode(c) && bidOf(c) === bid) {
      out.push(...replace(c));
      changed = true;
      continue;
    }
    if (isNode(c) && Array.isArray(c.content)) {
      const inner = replaceNode(c.content, bid, replace);
      if (inner) {
        out.push({ ...c, content: inner });
        changed = true;
        continue;
      }
    }
    out.push(c);
  }
  return changed ? out : null;
}

/** 같은 부모 안에서 bid 바로 앞 블록의 bid. 첫 번째면 null, 없으면 undefined */
function prevSiblingBid(nodes: unknown[], bid: string): string | null | undefined {
  for (let i = 0; i < nodes.length; i++) {
    const c = nodes[i];
    if (!isNode(c)) continue;
    if (bidOf(c) === bid) {
      for (let j = i - 1; j >= 0; j--) {
        const p = nodes[j];
        if (isBlockNode(p)) return bidOf(p);
      }
      return null;
    }
    const inner = Array.isArray(c.content) ? prevSiblingBid(c.content, bid) : undefined;
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** 복사본의 블록 bid를 모두 새로 발급한다 (both로 들어오는 원격 블록의 충돌 방지) */
function freshen(node: unknown): unknown {
  if (!isNode(node)) return node;
  const next: Node = { ...node };
  if (isBlockNode(node)) next.attrs = { ...node.attrs, [BLOCK_ID_ATTR]: newBlockId() };
  if (Array.isArray(node.content)) next.content = node.content.map(freshen);
  return next;
}

/** 블록 선택 한 개를 노드 목록(0개면 지움)으로 만든다. current는 합친 문서의 노드 */
function blockReplacement(pick: ConflictPick, item: ConflictItem, current: Node | null): unknown[] {
  const pickedSource = (src: unknown): unknown[] => {
    if (!isNode(src)) return [];
    // 합친 문서의 자식 블록은 지키고, 자기 type·attrs·글자만 고른 쪽으로 바꾼다
    if (current && hasBlockChildren(current)) {
      return [{ ...src, content: [...inlineOf(src), ...blockChildren(current)] }];
    }
    return [src];
  };
  switch (pick.choice) {
    case "ours":
      return pickedSource(item.ours);
    case "theirs":
      return pickedSource(item.theirs);
    case "both": {
      const ownSide = current ?? item.ours;
      const own: unknown[] = isNode(ownSide) ? [ownSide] : [];
      const theirs: unknown[] = isNode(item.theirs) ? [freshen(item.theirs)] : [];
      return [...own, ...theirs];
    }
    case "custom":
      return isNode(pick.content) ? [pick.content] : [];
  }
}

/** 필드 값 한 개를 점 경로(props.status 등)에 넣는다. 바뀐 경로만 새로 만든다 */
function setAt(
  obj: Record<string, unknown>,
  parts: string[],
  value: unknown,
): Record<string, unknown> {
  const [head, ...rest] = parts;
  if (rest.length === 0) return { ...obj, [head]: value };
  const child = obj[head];
  const base =
    typeof child === "object" && child !== null ? (child as Record<string, unknown>) : {};
  return { ...obj, [head]: setAt(base, rest, value) };
}

/** 필드 선택 값 */
function fieldValue(pick: ConflictPick, item: ConflictItem): unknown {
  switch (pick.choice) {
    case "ours":
    case "both":
      return item.ours;
    case "theirs":
      return item.theirs;
    case "custom":
      return pick.content;
  }
}

/** 페이지 전체 충돌(kind page)의 선택 결과 페이지. both는 이 기기 쪽(사본은 저장 때 남긴다) */
function wholePageValue(pick: ConflictPick, session: ConflictSession): Page {
  switch (pick.choice) {
    case "theirs":
      return session.theirs;
    case "custom":
      return pick.content as Page;
    default:
      return session.ours;
  }
}

/** 충돌마다 기본 선택. 한쪽이 지웠으면(deleteEdit) 지우지 않은 쪽을 남긴다. 나머지는 고르지 않은 상태 */
export function defaultPicks(session: ConflictSession): Picks {
  const picks: Picks = {};
  for (const c of session.conflicts) {
    if (c.kind !== "deleteEdit") continue;
    if (c.ours === null && c.theirs !== null) picks[c.path] = { choice: "theirs" };
    else if (c.theirs === null && c.ours !== null) picks[c.path] = { choice: "ours" };
  }
  return picks;
}

/**
 * 고른 값을 합친 결과(`session.merged`)에 반영해 최종 페이지를 만든다.
 * 고르지 않은 충돌은 합친 결과 그대로 둔다. 페이지 전체 충돌(kind page)이면 고른 페이지를 돌려준다.
 */
export function applyPicks(session: ConflictSession, picks: Picks): Page {
  const pageConflict = session.conflicts.find((c) => c.kind === "page");
  if (pageConflict) {
    const pick = picks[pageConflict.path];
    return pick ? wholePageValue(pick, session) : session.merged;
  }

  let page: Page = session.merged;
  for (const item of session.conflicts) {
    const pick = picks[item.path];
    if (!pick) continue;

    if (item.path.startsWith("block:")) {
      const bid = item.path.slice("block:".length);
      const doc: DocJSON = page.content;
      const current = findNode(doc.content, bid);
      const replacement = blockReplacement(pick, item, current);

      let nextContent: unknown[] | null = null;
      if (current) {
        nextContent = replaceNode(doc.content ?? [], bid, () => replacement);
      } else if (replacement.length > 0) {
        // 합친 문서에 없는 블록(이 기기에서 지운 쪽을 원격이 고른 경우): 원격 문서의 앞 블록 뒤에 넣는다
        const list = [...(doc.content ?? [])];
        const prev = session.theirs.content
          ? prevSiblingBid(session.theirs.content.content ?? [], bid)
          : undefined;
        const anchor =
          typeof prev === "string" ? replaceNode(list, prev, (n) => [n, ...replacement]) : null;
        nextContent = anchor ?? [...list, ...replacement];
      }
      if (nextContent) page = { ...page, content: { ...doc, content: nextContent } as DocJSON };
      continue;
    }

    const value = fieldValue(pick, item);
    page = setAt(
      page as unknown as Record<string, unknown>,
      item.path.split("."),
      value,
    ) as unknown as Page;
  }
  return page;
}

/** 모든 충돌에 고른 값이 있는가 */
export function allPicked(session: ConflictSession, picks: Picks): boolean {
  return session.conflicts.every((c) => picks[c.path] !== undefined);
}

/** 모든 충돌을 같은 쪽으로 고른다 */
export function pickAll(session: ConflictSession, choice: "ours" | "theirs"): Picks {
  const picks: Picks = {};
  for (const c of session.conflicts) picks[c.path] = { choice };
  return picks;
}

/** 다음 충돌의 인덱스 (끝에서 처음으로 돈다). 충돌이 없으면 -1 */
export function nextConflict(session: ConflictSession, index: number): number {
  const n = session.conflicts.length;
  if (n === 0) return -1;
  return (((index + 1) % n) + n) % n;
}

/** 이전 충돌의 인덱스 (처음에서 끝으로 돈다). 충돌이 없으면 -1 */
export function prevConflict(session: ConflictSession, index: number): number {
  const n = session.conflicts.length;
  if (n === 0) return -1;
  return (((index - 1) % n) + n) % n;
}

/** 필드 충돌 (제목·아이콘·속성 등): 두 쪽 중 하나만 고른다 */
export const isField = (c: ConflictItem) => c.kind !== "page" && !c.path.startsWith("block:");
/** 블록 충돌 (블록 자리의 카드, 직접 고치기 가능) */
export const isBlock = (c: ConflictItem) => c.kind !== "page" && c.path.startsWith("block:");

/**
 * 「둘 다」를 줄 수 있는가. 페이지는 두 쪽 사본을 남기므로 항상, 필드는 없고,
 * 삭제-수정은 두 쪽 내용이 모두 있을 때만 (한쪽이 지웠으면 합칠 것이 없다).
 */
export function canPickBoth(c: ConflictItem): boolean {
  if (c.kind === "page") return true;
  if (isField(c)) return false;
  if (c.kind === "deleteEdit") return c.ours !== null && c.theirs !== null;
  return true;
}

export type ConflictKeyInput = {
  key: string;
  /** ⌘ 또는 Ctrl */
  mod: boolean;
  alt: boolean;
  shift: boolean;
  /** 글을 치는 중 (편집 영역이나 입력칸에 포커스가 있다) */
  inText: boolean;
  /** 지금 선택된 충돌 (↑/↓로 고른 것) */
  current: ConflictItem | undefined;
};

export type ConflictKeyAction =
  | { type: "save" }
  | { type: "move"; dir: "next" | "prev" }
  | { type: "pick"; choice: "ours" | "theirs" | "both" | "custom" }
  | null;

/** 해결 화면 키 → 동작. 순수 함수: ⌘↵ 저장, ↑/↓ 이동, 1·2 고르기, 3 둘 다, E 직접 고치기 */
export function conflictKeyAction(input: ConflictKeyInput): ConflictKeyAction {
  const { key, mod, alt, shift, inText, current } = input;
  if (mod && key === "Enter") return { type: "save" };
  if (inText || mod || alt || shift) return null;
  if (key === "ArrowDown") return { type: "move", dir: "next" };
  if (key === "ArrowUp") return { type: "move", dir: "prev" };
  if (!current) return null;
  if (key === "1") return { type: "pick", choice: "ours" };
  if (key === "2") return { type: "pick", choice: "theirs" };
  if (key === "3") return canPickBoth(current) ? { type: "pick", choice: "both" } : null;
  if ((key === "e" || key === "E") && isBlock(current)) return { type: "pick", choice: "custom" };
  return null;
}
