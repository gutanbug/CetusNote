/**
 * 블록 id (SYNC-10, 스키마 11, docs/product/sync.md §7.2).
 *
 * 모든 블록 노드에 `attrs.bid`를 둔다. 동기화가 본문을 블록 단위로 맞추는 기준이다.
 * 에디터는 UniqueID 확장이 새 블록에 무작위 id를 주고, 여기서는 파일에서 읽은 문서의
 * 빠진·겹친·잘못된 id를 **결정적으로**(페이지 id + 블록 위치) 채운다 — 같은 옛 파일을
 * 몇 번 읽어도, 다른 기기에서 읽어도 같은 id가 나와 내용 해시가 흔들리지 않는다.
 */
/** Tiptap JSON 문서 (lib/storage/types의 DocJSON과 같은 모양) */
type DocJSON = { type: "doc"; content?: unknown[] } & Record<string, unknown>;

export const BLOCK_ID_ATTR = "bid";

/**
 * 글자 안에 놓이는(인라인) 노드 — id를 주지 않는다.
 * 에디터 스키마와 같아야 한다(`components/editor/block-id.test.ts`가 확인한다).
 */
export const INLINE_NODE_TYPES: ReadonlySet<string> = new Set([
  "text",
  "hardBreak",
  "pageMention",
  "dateChip",
  "linkChip",
  "inlineMath",
  "emoji",
]);

const BID = /^[0-9a-z]{6,16}$/;
export const isBlockId = (v: unknown): v is string => typeof v === "string" && BID.test(v);

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const ID_LEN = 10;

/** 새 블록 id — 무작위 10자(0-9a-z). 에디터의 UniqueID가 쓴다. */
export function newBlockId(): string {
  const bytes = new Uint8Array(ID_LEN);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % 36];
  return out;
}

/** FNV-1a 64비트 → 0-9a-z 10자. 암호용이 아니라 흩어 놓기용이다. */
function stableId(seed: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < seed.length; i++) {
    h ^= BigInt(seed.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  let out = "";
  for (let i = 0; i < ID_LEN; i++) {
    out += ALPHABET[Number(h % 36n)];
    h /= 36n;
  }
  return out;
}

type Node = { type?: unknown; attrs?: unknown; content?: unknown } & Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 문서의 블록마다 올바르고 겹치지 않는 `bid`를 둔다. 바꿀 것이 없으면 **같은 객체**를 돌려준다.
 * 앞에서부터 처음 나온 id를 살리고, 뒤에 다시 나온 id는 새로 만든다.
 */
export function ensureBlockIds<T extends DocJSON>(doc: T, pageId: string): T {
  const seen = new Set<string>();
  // 먼저 살릴 id를 모두 모은다 — 새로 만든 id가 뒤에 나오는 기존 id와 겹치지 않게
  const keep = new Set<string>();
  const collect = (node: Node) => {
    if (Array.isArray(node.content)) for (const c of node.content) if (isNode(c)) collect(c);
    if (typeof node.type !== "string" || node.type === "doc" || INLINE_NODE_TYPES.has(node.type))
      return;
    const attrs = isNode(node.attrs) ? node.attrs : {};
    if (isBlockId(attrs[BLOCK_ID_ATTR])) keep.add(attrs[BLOCK_ID_ATTR]);
  };
  collect(doc as Node);

  const walk = (node: Node, path: string): Node => {
    let next = node;
    if (Array.isArray(node.content)) {
      let changed = false;
      const content = node.content.map((c, i) => {
        if (!isNode(c)) return c;
        const out = walk(c, `${path}.${i}`);
        if (out !== c) changed = true;
        return out;
      });
      if (changed) next = { ...node, content };
    }
    if (typeof node.type !== "string" || node.type === "doc" || INLINE_NODE_TYPES.has(node.type))
      return next;
    const attrs = isNode(node.attrs) ? node.attrs : {};
    const cur = attrs[BLOCK_ID_ATTR];
    if (isBlockId(cur) && !seen.has(cur)) {
      seen.add(cur);
      return next;
    }
    let id = stableId(`${pageId}${path}`);
    for (let salt = 1; seen.has(id) || keep.has(id); salt++)
      id = stableId(`${pageId}${path}#${salt}`);
    seen.add(id);
    return { ...next, attrs: { ...attrs, [BLOCK_ID_ATTR]: id } };
  };
  return walk(doc as Node, "") as T;
}

/** 블록 id를 뺀 사본 — 블록 id와 상관없이 내용만 비교할 때(테스트·표시용) */
export function stripBlockIds<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripBlockIds) as T;
  if (!isNode(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "attrs" && isNode(v)) {
      const rest = { ...v };
      delete rest[BLOCK_ID_ATTR];
      if (Object.keys(rest).length) out.attrs = rest;
    } else out[k] = stripBlockIds(v);
  }
  return out as T;
}
