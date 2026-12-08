import { getMarkRange, mergeAttributes, Node } from "@tiptap/core";
import type { CommandProps, Editor } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import type { Node as PMNode, NodeType, Schema } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { resolveEmbed } from "@/lib/embeds/providers";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { useEffect, useSyncExternalStore } from "react";
import { linkNodeText, parseSnapshotAttr, snapshotLabel } from "@/lib/links/snapshot";
import type { LinkPreviewAttrs, LinkSnapshot, LinkState } from "@/lib/links/types";
import { LinkCard } from "./link-card";
import { LinkChipWithPreview } from "./link-hover-card";
import type { LinkContent, LinkPreviewHost, LinkRuntime } from "./link-preview-host";
import { parseLinkUrl } from "@/lib/links/parse-url";
import { isReadableUrlProvider } from "@/lib/links/read";
import { cardAllowedAt } from "./block-placement";

/**
 * 외부 링크 노드 (EDIT-39 칩 · EDIT-40 카드). 이름 `linkChip`(인라인) · `linkCard`(블록).
 * 속성은 `{ url, snapshot, fetchedAt }`만 — 상태는 페이지에 남지 않는다(호스트가 URL별로 갖는다).
 * 호스트(`linkPreview` 옵션)가 없으면 읽기 전용: 스냅숏으로 그리고 가져오지 않는다.
 */

export type LinkNodeOptions = { host: LinkPreviewHost | null };
export type LinkKind = "chip" | "card" | "link" | "embed";

const CHIP = "linkChip";
const CARD = "linkCard";
const STALE_MS = 60 * 60 * 1000;

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    linkPreview: {
      /** 커서 자리에 칩을 넣고 가져온다 */
      /** snapshot을 주면(검색에서 고른 항목) 넣자마자 채워져 있다 */
      insertLinkChip: (url: string, snapshot?: LinkSnapshot) => ReturnType;
      /** 현재 문단 아래(또는 문단 자리)에 카드를 넣는다 */
      insertLinkCard: (url: string, snapshot?: LinkSnapshot) => ReturnType;
      /** 같은 URL의 칩·카드 스냅숏을 바꾼다. 실행 취소 기록에 남기지 않는다 (§4) */
      updateLinkSnapshots: (url: string, snapshot: LinkSnapshot, fetchedAt: string) => ReturnType;
      /** 커서·선택의 링크 표시를 칩 또는 카드로 바꾼다 (§2.1 · §2.3) */
      convertLinkMarkTo: (kind: "chip" | "card" | "embed") => ReturnType;
      /** 선택한 칩·카드 노드를 다른 표시 형태로 바꾼다 (링크 글자 포함) */
      convertLinkNodeTo: (kind: LinkKind) => ReturnType;
    };
  }
}

const isLinkNode = (n: PMNode | null | undefined): n is PMNode =>
  !!n && (n.type.name === CHIP || n.type.name === CARD);

/** 카드 · 임베드 블록 노드. 임베드는 알려진 서비스 주소일 때만 만든다 (embeds.md §3.3) */
function blockFor(schema: Schema, kind: "card" | "embed", url: string): PMNode | null {
  if (kind === "card") return schema.nodes[CARD].create(snapshotAttrs({ url }));
  const embedType = schema.nodes.embed;
  const resolved = resolveEmbed(url);
  if (!embedType || !resolved.ok || !resolved.known) return null;
  return embedType.create({
    url: resolved.url,
    provider: resolved.provider,
    title: null,
    height: null,
  });
}

/** 임베드로 바꿀 수 있는가 (dry run, 문서는 바꾸지 않는다). 알려진 서비스 주소이고 그 자리에 블록이 들어갈 때만 참 */
export function canConvertLinkNodeToEmbed(state: EditorState, pos: number): boolean {
  return convertLinkNode(state.tr, pos, "embed");
}

function snapshotAttrs(attrs: Partial<LinkPreviewAttrs> & { url: string }): LinkPreviewAttrs {
  return {
    url: attrs.url,
    snapshot: attrs.snapshot ?? null,
    fetchedAt: attrs.fetchedAt ?? null,
  };
}

/** 새로 넣는 노드의 속성. 스냅숏이 있으면 지금 가져온 것으로 적는다 */
function insertAttrs(url: string, snapshot?: LinkSnapshot): LinkPreviewAttrs {
  return snapshotAttrs(snapshot ? { url, snapshot, fetchedAt: new Date().toISOString() } : { url });
}

/**
 * 노드 `kind`로 바꾸는 트랜잭션 조작. pos는 칩·카드 노드의 위치.
 * 자리가 없으면(스키마가 허용하지 않으면) false — 「카드」 등을 막는 근거다.
 */
export function convertLinkNode(tr: Transaction, pos: number, kind: LinkKind): boolean {
  const node = tr.doc.nodeAt(pos);
  if (!isLinkNode(node)) return false;
  // 표시 바꾸기는 한 실행 취소 단위다 (앞뒤 입력과 묶이지 않는다)
  closeHistory(tr);
  const { schema } = tr.doc.type;
  const url = String(node.attrs.url ?? "");
  const snapshot = parseSnapshotAttr(JSON.stringify(node.attrs.snapshot ?? null));
  const fetchedAt = typeof node.attrs.fetchedAt === "string" ? node.attrs.fetchedAt : null;
  const end = pos + node.nodeSize;

  if (kind === "link") {
    const label = snapshot ? snapshotLabel(snapshot) : url;
    const text = schema.text(label, [schema.marks.link.create({ href: url })]);
    const inline = node.type.name === CHIP;
    tr.replaceWith(pos, end, inline ? text : schema.nodes.paragraph.create(null, text));
    // 캐럿을 링크 글자 바로 뒤에 두고, 이어 치는 글자가 링크에 들어가지 않게 한다
    const after = pos + (inline ? 0 : 1) + label.length;
    tr.setSelection(TextSelection.create(tr.doc, after)).setStoredMarks([]);
    return true;
  }

  if (kind === "chip") {
    const chip = schema.nodes[CHIP].create(snapshotAttrs({ url, snapshot, fetchedAt }));
    if (node.type.name === CHIP) return true;
    tr.replaceWith(pos, end, schema.nodes.paragraph.create(null, chip));
    return true;
  }

  if (kind === "embed") {
    const block = blockFor(schema, "embed", url);
    return block ? placeCard(tr, pos, end, block) : false;
  }

  // card
  const card = schema.nodes[CARD].create(snapshotAttrs({ url, snapshot, fetchedAt }));
  if (node.type.name === CARD) return true;
  return placeCard(tr, pos, end, card);
}

/**
 * 카드를 블록 자리에 놓는다. 칩이면 문단에서 빼고 문단 뒤에 놓고,
 * 문단이 칩 하나뿐이면 문단을 카드로 바꾼다. 부모가 블록을 받지 않으면 false.
 */
function placeCard(tr: Transaction, pos: number, end: number, card: PMNode): boolean {
  const $pos = tr.doc.resolve(pos);
  const parent = $pos.parent;
  const cardType: NodeType = card.type;
  const index = $pos.index();
  const inlineHere = parent.inlineContent;

  if (!inlineHere) {
    // 블록 자리(예: 문서 최상위 카드 → 카드) — 같은 깊이에서 바꾼다
    if (!parent.canReplaceWith(index, index + 1, cardType)) return false;
    tr.replaceWith(pos, end, card);
    return true;
  }
  // 칩 → 카드: 문단 전체가 이 칩 하나면 문단을 카드로 바꾼다
  if (parent.childCount === 1) {
    const from = $pos.before();
    const to = $pos.after();
    const grand = $pos.node($pos.depth - 1);
    const gi = $pos.index($pos.depth - 1);
    if (!grand.canReplaceWith(gi, gi + 1, cardType)) return false;
    tr.replaceWith(from, to, card);
    return true;
  }
  const grand = $pos.node($pos.depth - 1);
  const gi = $pos.index($pos.depth - 1);
  if (!grand.canReplaceWith(gi + 1, gi + 1, cardType)) return false;
  tr.delete(pos, end);
  tr.insert(tr.mapping.map($pos.after()), card);
  return true;
}

/** 링크 표시(mark) 범위를 칩·카드로 바꾼다. 카드는 문단이 링크뿐이면 문단을 대신한다 */
export function convertLinkMark(
  tr: Transaction,
  from: number,
  to: number,
  kind: "chip" | "card" | "embed",
): boolean {
  const { schema } = tr.doc.type;
  const linkType = schema.marks.link;
  // 칩·카드로 바꾸기는 붙여 넣기와 다른 실행 취소 단위다 — 한 번 실행 취소하면 링크로 돌아온다
  closeHistory(tr);
  const $from = tr.doc.resolve(from);
  const mark = tr.doc.nodeAt(from)?.marks.find((m) => m.type === linkType);
  const url = typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
  if (!url) return false;
  if (kind === "chip") {
    tr.replaceWith(from, to, schema.nodes[CHIP].create(snapshotAttrs({ url })));
    return true;
  }
  const parent = $from.parent;
  const block = blockFor(schema, kind, url);
  if (!block) return false;
  if (
    parent.inlineContent &&
    parent.textContent.trim() === tr.doc.textBetween(from, to).trim() &&
    parent.childCount === 1
  ) {
    const grand = $from.node($from.depth - 1);
    const gi = $from.index($from.depth - 1);
    if (!grand.canReplaceWith(gi, gi + 1, block.type)) return false;
    tr.replaceWith($from.before(), $from.after(), block);
    return true;
  }
  const after = $from.after();
  const $after = tr.doc.resolve(after);
  if (!$after.parent.canReplaceWith($after.index(), $after.index(), block.type)) return false;
  tr.insert(after, block);
  return true;
}

const ABSENT = "absent" as const;

/** 칩·카드 노드 가져오기 · 상태 훅. 호스트가 없으면(읽기 전용 · 견본) 요청하지 않고 스냅숏이나 라벨만 조용히 그린다 */
export function useLinkRuntime(
  host: LinkPreviewHost | null,
  attrs: LinkPreviewAttrs,
  editable: boolean,
): LinkRuntime {
  const live = useSyncExternalStore(
    host ? host.subscribe : noopSubscribe,
    () => (!host || host.isAvailable?.() === false ? ABSENT : host.get(attrs.url)),
    () => undefined,
  );
  const hasSnap = attrs.snapshot !== null;
  const available = !!host && host.isAvailable?.() !== false;
  // 페이지를 열 때(노드가 마운트되거나 호스트가 붙을 때): 스냅숏이 없거나 1시간을 넘었으면 한 번 요청한다 (§4)
  useEffect(() => {
    if (!host || !available || !editable || !attrs.url) return;
    const fetched = attrs.fetchedAt ? Date.parse(attrs.fetchedAt) : NaN;
    const old = Number.isNaN(fetched) || Date.now() - fetched > STALE_MS;
    if (!hasSnap || old) host.request(attrs.url);
    // 스냅숏이 바뀌어도 다시 요청하지 않는다 — url·호스트 가용성이 바뀔 때만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attrs.url, available, editable]);
  if (live && live !== ABSENT) return live;
  // 호스트가 없으면 실패가 아니라 라벨만 보인다: 스냅숏이 있으면 그것을, 없으면 URL 라벨을 평범하게 그린다
  if (!available) return { state: "resolved", refreshing: false };
  return { state: (hasSnap ? "resolved" : "loading") as LinkState, refreshing: false };
}

const noopSubscribe = () => () => {};

function useActions(
  editor: Editor,
  getPos: () => number | undefined,
  host: LinkPreviewHost | null,
  url: string,
  editable: boolean,
  deleteNode: () => void,
) {
  const currentPos = getPos();
  // 알려진 서비스 주소이고 그 자리에 블록이 들어갈 때만 「임베드로 바꾸기」 (embeds.md §3.3)
  const canEmbed =
    editable && currentPos !== undefined && canConvertLinkNodeToEmbed(editor.state, currentPos);
  const convert = (kind: LinkKind) => {
    const pos = getPos();
    if (pos === undefined) return;
    const tr = editor.state.tr;
    if (!convertLinkNode(tr, pos, kind)) return;
    editor.view.dispatch(tr);
    // 메뉴·팝오버에서 골랐으므로 포커스가 편집기 밖에 있다. 노드가 사라지는 「링크로 바꾸기」는
    // 돌아갈 곳이 없어 포커스를 잃는다 — 편집기로 돌려 바로 이어 쓸 수 있게 한다
    // 메뉴가 닫히며 (사라진) 트리거로 포커스를 돌리려 한 뒤에 옮긴다
    if (kind === "link") requestAnimationFrame(() => editor.commands.focus());
  };
  // 읽기 창 (EDIT-47): Jira · Confluence만. 가져온 본문은 이 노드가 든 블록 바로 뒤에 넣는다
  /** 이 링크 뒤에 블록을 넣을 수 있는가 — 표 셀 · 목록 항목 · 코드 안이면 아니다 (붙여 넣기 · 슬래시와 같은 규칙) */
  const canImportHere = () => {
    const pos = getPos();
    return pos !== undefined && cardAllowedAt(editor.state.doc.resolve(pos));
  };
  const importAfter = (content: LinkContent) => {
    const pos = getPos();
    // 읽기 창이 열린 동안 링크가 옮겨졌을 수 있다 — 넣는 순간 다시 확인한다
    if (pos === undefined || !canImportHere()) return;
    const doc = editor.state.doc;
    const node = doc.nodeAt(pos);
    const nodes = content.doc.content ?? [];
    if (!node || nodes.length === 0) return;
    // 칩(인라인)은 문단 뒤에, 카드(블록)는 자기 뒤에 넣는다
    const at = node.isInline ? doc.resolve(pos).after(doc.resolve(pos).depth) : pos + node.nodeSize;
    editor.commands.insertContentAt(at, nodes);
  };
  const readable = !!host?.openReader && isReadableUrlProvider(parseLinkUrl(url)?.provider);
  return {
    onOpen: host ? () => host.open(url) : undefined,
    onRead: readable
      ? () => {
          const opened = host?.openReader?.(url, {
            onImport: editable && canImportHere() ? importAfter : undefined,
          });
          if (!opened) host?.open(url);
        }
      : undefined,
    onCopyLink: host ? () => host.copy(url) : undefined,
    onRefresh: host && editable ? () => host.request(url, { force: true }) : undefined,
    onConnect: host && editable ? () => host.connect(url) : undefined,
    onShowAsChip: editable ? () => convert("chip") : undefined,
    onShowAsCard: editable ? () => convert("card") : undefined,
    onShowAsLink: editable ? () => convert("link") : undefined,
    onShowAsEmbed: canEmbed ? () => convert("embed") : undefined,
    onRemove: editable ? deleteNode : undefined,
  };
}

function LinkChipNodeView({
  node,
  editor,
  getPos,
  selected,
  extension,
  deleteNode,
}: ReactNodeViewProps) {
  const host = (extension.options as LinkNodeOptions).host ?? null;
  const editable = editor.isEditable;
  const attrs = snapshotAttrs(node.attrs as LinkPreviewAttrs);
  const rt = useLinkRuntime(host, attrs, editable);
  const actions = useActions(editor, getPos, host, attrs.url, editable, () => deleteNode());
  return (
    <NodeViewWrapper as="span" className="inline" data-type="link-chip-view">
      <LinkChipWithPreview
        url={attrs.url}
        snapshot={attrs.snapshot}
        fetchedAt={attrs.fetchedAt}
        state={rt.state}
        refreshing={rt.refreshing}
        selected={selected}
        readOnly={!editable}
        {...actions}
        onOpen={actions.onOpen ? () => actions.onOpen?.() : undefined}
      />
    </NodeViewWrapper>
  );
}

function LinkCardNodeView({
  node,
  editor,
  getPos,
  selected,
  extension,
  deleteNode,
}: ReactNodeViewProps) {
  const host = (extension.options as LinkNodeOptions).host ?? null;
  const editable = editor.isEditable;
  const attrs = snapshotAttrs(node.attrs as LinkPreviewAttrs);
  const rt = useLinkRuntime(host, attrs, editable);
  const actions = useActions(editor, getPos, host, attrs.url, editable, () => deleteNode());
  return (
    <NodeViewWrapper as="div" data-type="link-card-view">
      <LinkCard
        url={attrs.url}
        snapshot={attrs.snapshot}
        fetchedAt={attrs.fetchedAt}
        state={rt.state}
        refreshing={rt.refreshing}
        selected={selected}
        editable={editable}
        {...actions}
      />
    </NodeViewWrapper>
  );
}

const urlAttr = {
  url: {
    default: "",
    parseHTML: (el: HTMLElement) => el.getAttribute("data-url") ?? "",
    renderHTML: (attrs: { url: string }) => ({ "data-url": attrs.url }),
  },
  snapshot: {
    default: null,
    parseHTML: (el: HTMLElement) => parseSnapshotAttr(el.getAttribute("data-snapshot")),
    renderHTML: (attrs: { snapshot: LinkSnapshot | null }) =>
      attrs.snapshot ? { "data-snapshot": JSON.stringify(attrs.snapshot) } : {},
  },
  fetchedAt: {
    default: null,
    parseHTML: (el: HTMLElement) => el.getAttribute("data-fetched-at"),
    renderHTML: (attrs: { fetchedAt: string | null }) =>
      attrs.fetchedAt ? { "data-fetched-at": attrs.fetchedAt } : {},
  },
};

/** 깨진 스냅숏(손으로 고친 파일 등)이면 URL을 쓴다 */
function linkLabel(attrs: { url: string; snapshot: unknown }) {
  return linkNodeText(attrs) || attrs.url;
}

export const LinkChipNode = Node.create<LinkNodeOptions>({
  name: CHIP,
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { host: null };
  },

  addAttributes() {
    return urlAttr;
  },

  parseHTML() {
    return [{ tag: 'span[data-type="link-chip"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const attrs = node.attrs as { url: string; snapshot: LinkSnapshot | null };
    return [
      "span",
      mergeAttributes({ "data-type": "link-chip" }, HTMLAttributes),
      ["a", { href: attrs.url }, linkLabel(attrs)],
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(LinkChipNodeView);
  },

  addCommands() {
    return {
      insertLinkChip:
        (url, snapshot) =>
        ({ commands }) =>
          commands.insertContent({ type: CHIP, attrs: insertAttrs(url, snapshot) }),
      updateLinkSnapshots: (url, snapshot, fetchedAt) => updateSnapshots(url, snapshot, fetchedAt),
      convertLinkMarkTo:
        (kind) =>
        ({ state, tr, dispatch }) => {
          const { from, to, empty } = state.selection;
          const range = empty
            ? getMarkRange(state.selection.$from, state.schema.marks.link)
            : { from, to };
          if (!range) return false;
          if (!dispatch) return true;
          return convertLinkMark(tr, range.from, range.to, kind);
        },
      convertLinkNodeTo:
        (kind) =>
        ({ state, tr, dispatch }) => {
          const pos = state.selection.from;
          if (!isLinkNode(state.doc.nodeAt(pos))) return false;
          if (!dispatch) return true;
          return convertLinkNode(tr, pos, kind);
        },
    };
  },
});

export const LinkCardNode = Node.create<LinkNodeOptions>({
  name: CARD,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addOptions() {
    return { host: null };
  },

  addAttributes() {
    return urlAttr;
  },

  parseHTML() {
    return [{ tag: 'div[data-type="link-card"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const attrs = node.attrs as { url: string; snapshot: LinkSnapshot | null };
    return [
      "div",
      mergeAttributes({ "data-type": "link-card" }, HTMLAttributes),
      ["a", { href: attrs.url }, linkLabel(attrs)],
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(LinkCardNodeView);
  },

  addCommands() {
    return {
      insertLinkCard:
        (url, snapshot) =>
        ({ commands }) =>
          commands.insertContent({ type: CARD, attrs: insertAttrs(url, snapshot) }),
    };
  },
});

/** §4: 스냅숏 갱신은 실행 취소 기록에 남지 않는다 (addToHistory: false) */
function updateSnapshots(url: string, snapshot: LinkSnapshot, fetchedAt: string) {
  return ({ tr, state }: CommandProps) => {
    let changed = false;
    state.doc.descendants((node, pos) => {
      if (isLinkNode(node) && node.attrs.url === url) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, snapshot, fetchedAt });
        changed = true;
      }
    });
    tr.setMeta("addToHistory", false);
    return changed;
  };
}
