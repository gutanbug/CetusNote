/**
 * 블록 단위 비교 (SYNC-07, 해결 화면의 비교 보기). 순수 함수 — 화면을 모른다.
 * 블록은 bid로 맞추고(문서 순서 LCS), 바뀐 글자 블록은 글자 단위로 표시한다.
 */
import { BLOCK_ID_ATTR, INLINE_NODE_TYPES } from "@/lib/block-ids";
import type { DocJSON, Page } from "@/lib/storage/types";

export type DiffSegment = { text: string; mark?: "added" | "removed" };
export type DiffCell = { blockType: string; segments: DiffSegment[] };
export type DiffRow = {
  id: string;
  status: "same" | "changed" | "oursOnly" | "theirsOnly";
  ours: DiffCell | null;
  theirs: DiffCell | null;
  conflict?: boolean;
};

/** 글자 단위 비교를 하지 않을 크기 (글자 수 곱). 넘으면 블록 통째로 지우고 더한 것으로 본다 */
const CHAR_DIFF_CAP = 40_000;

type Node = { type: string; attrs?: Record<string, unknown>; content?: unknown[]; text?: unknown };
type Flat = { bid: string; type: string; signature: string; text: string };

const isNode = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && typeof (v as Node).type === "string";

const isBlock = (v: unknown): v is Node =>
  isNode(v) && v.type !== "doc" && !INLINE_NODE_TYPES.has(v.type);

/** 글자 안 노드의 글자. 줄바꿈은 \n, 그 밖의 인라인 노드는 글자로 세지 않는다 */
function plainText(nodes: unknown[]): string {
  let out = "";
  for (const c of nodes) {
    if (!isNode(c)) continue;
    if (c.type === "text" && typeof c.text === "string") out += c.text;
    else if (c.type === "hardBreak") out += "\n";
  }
  return out;
}

/** 문서 순서(깊이 우선)로 블록을 펼친다. 각 블록은 자기 글자·속성만 본다(자식 블록 제외) */
function flatten(nodes: unknown[] | undefined, out: Flat[] = []): Flat[] {
  if (!Array.isArray(nodes)) return out;
  for (const c of nodes) {
    if (!isBlock(c)) continue;
    const bid = c.attrs?.[BLOCK_ID_ATTR];
    const own = Array.isArray(c.content) ? c.content.filter((x) => !isBlock(x)) : [];
    const attrs: Record<string, unknown> = { ...c.attrs };
    delete attrs[BLOCK_ID_ATTR];
    if (typeof bid === "string") {
      out.push({
        bid,
        type: c.type,
        signature: JSON.stringify({ type: c.type, attrs, own }),
        text: plainText(own),
      });
    }
    flatten(c.content, out);
  }
  return out;
}

/** 글자 단위 비교. 공통 앞·뒤를 먼저 떼고 가운데를 LCS로 맞춘다 */
function charSegments(a: string, b: string): { ours: DiffSegment[]; theirs: DiffSegment[] } {
  const x = Array.from(a);
  const y = Array.from(b);
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  const xm = x.slice(p, x.length - s);
  const ym = y.slice(p, y.length - s);
  if (xm.length * ym.length > CHAR_DIFF_CAP) {
    return { ours: [{ text: a, mark: "removed" }], theirs: [{ text: b, mark: "added" }] };
  }

  const n = xm.length;
  const m = ym.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = xm[i] === ym[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ours: DiffSegment[] = [];
  const theirs: DiffSegment[] = [];
  const push = (list: DiffSegment[], text: string, mark?: DiffSegment["mark"]) => {
    if (!text) return;
    const last = list[list.length - 1];
    if (last && last.mark === mark) last.text += text;
    else list.push(mark ? { text, mark } : { text });
  };

  push(ours, x.slice(0, p).join(""));
  push(theirs, x.slice(0, p).join(""));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && xm[i] === ym[j]) {
      push(ours, xm[i]);
      push(theirs, ym[j]);
      i++;
      j++;
    } else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) {
      push(ours, xm[i], "removed");
      i++;
    } else {
      push(theirs, ym[j], "added");
      j++;
    }
  }
  push(ours, x.slice(x.length - s).join(""));
  push(theirs, y.slice(y.length - s).join(""));
  return { ours, theirs };
}

const cellSegments = (text: string): DiffSegment[] => (text ? [{ text }] : []);

/**
 * LCS로 맞춘 (ours 인덱스, theirs 인덱스) 짝. 블록 수가 너무 많으면 짝을 탐욕적으로 고른다
 */
function matchPairs(a: Flat[], b: Flat[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    const index = new Map(b.map((f, j) => [f.bid, j]));
    const pairs: Array<[number, number]> = [];
    let last = -1;
    a.forEach((f, i) => {
      const j = index.get(f.bid);
      if (j !== undefined && j > last) {
        pairs.push([i, j]);
        last = j;
      }
    });
    return pairs;
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i].bid === b[j].bid ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].bid === b[j].bid) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * 두 페이지의 블록을 맞춘 행 목록 (문서 순서). ours는 이 기기, theirs는 원격 쪽 페이지.
 * 같은 bid가 양쪽에 있으면 한 행(same 또는 changed), 한쪽에만 있으면 oursOnly · theirsOnly.
 * conflictPaths에 `block:<bid>`가 있으면 그 행에 conflict를 단다.
 */
export function alignBlocks(ours: Page, theirs: Page, conflictPaths: Set<string>): DiffRow[] {
  const a = flatten((ours.content as DocJSON).content);
  const b = flatten((theirs.content as DocJSON).content);
  const flag = (id: string) => (conflictPaths.has(`block:${id}`) ? { conflict: true } : {});

  const rows: DiffRow[] = [];
  const pushOursOnly = (f: Flat) =>
    rows.push({
      id: f.bid,
      status: "oursOnly",
      ours: {
        blockType: f.type,
        segments: cellSegments(f.text).map((s) => ({ ...s, mark: "removed" as const })),
      },
      theirs: null,
      ...flag(f.bid),
    });
  const pushTheirsOnly = (f: Flat) =>
    rows.push({
      id: f.bid,
      status: "theirsOnly",
      ours: null,
      theirs: {
        blockType: f.type,
        segments: cellSegments(f.text).map((s) => ({ ...s, mark: "added" as const })),
      },
      ...flag(f.bid),
    });

  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...matchPairs(a, b), [a.length, b.length] as [number, number]]) {
    while (i < pi) pushOursOnly(a[i++]);
    while (j < pj) pushTheirsOnly(b[j++]);
    if (pi >= a.length) break;
    const fa = a[i++];
    const fb = b[j++];
    if (fa.signature === fb.signature) {
      rows.push({
        id: fa.bid,
        status: "same",
        ours: { blockType: fa.type, segments: cellSegments(fa.text) },
        theirs: { blockType: fb.type, segments: cellSegments(fb.text) },
        ...flag(fa.bid),
      });
      continue;
    }
    const seg = charSegments(fa.text, fb.text);
    rows.push({
      id: fa.bid,
      status: "changed",
      ours: { blockType: fa.type, segments: seg.ours },
      theirs: { blockType: fb.type, segments: seg.theirs },
      ...flag(fa.bid),
    });
  }
  return rows;
}
