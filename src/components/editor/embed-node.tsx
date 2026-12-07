import { Node, mergeAttributes } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import * as React from "react";
import { useSyncExternalStore } from "react";
import {
  clampEmbedHeight,
  embedUrlFor,
  type EmbedProvider,
  type EmbedSize,
  resolveEmbed,
  youtubeFrameUrl,
} from "@/lib/embeds/providers";
import { EmbedBlock } from "./embed-block";

/**
 * 웹 임베드 노드 (EDIT-46, ADR-033). 이름 `embed`, 블록 · atom · 끌 수 있음.
 * 속성은 `{ url, provider, title, height }`뿐이다 — 「불러옴」 상태는 문서에 남지 않는다.
 * 불러온 상태와 「다시 불러오기」 번호는 편집기마다 `storage.runtime`에 URL별로 둔다
 * (스크롤로 노드 뷰가 사라져도 유지, 편집기를 닫으면 초기화).
 * 호스트(`EmbedNode.configure({ host })`)가 없으면 안전한 no-op 호스트를 쓴다.
 */

/** 임베드가 바깥과 주고받는 계약. 에디터 계층은 Tauri · 스토어를 모른다 */
export interface EmbedHost {
  /** 원본 열기 (외부 브라우저) */
  open(url: string): void;
  /** 주소 복사 */
  copy(url: string): void;
  /** 넣을 때 제목이 없으면 한 번 부른다 (웹 링크 제목 가져오기). 실패는 null */
  fetchTitle?(url: string): Promise<string | null>;
  /** false면 호스트가 없는 것처럼 다룬다(fetchTitle을 부르지 않는다) */
  isAvailable?(): boolean;
  /** YouTube 틀 서버의 주소(`http://127.0.0.1:포트`). 쓸 수 없으면 null (EDIT-46, ADR-033) */
  frameOrigin?(): Promise<string | null>;
}

export const NOOP_EMBED_HOST: EmbedHost = {
  open() {},
  copy() {},
};

export type EmbedNodeOptions = { host: EmbedHost | null };
export type EmbedAttrs = {
  url: string;
  provider: EmbedProvider;
  title: string | null;
  height: number | null;
};
export type EmbedInsertAttrs = { url: string; provider: EmbedProvider; title?: string | null };

export const EMBED_NODE = "embed";

export type EmbedFrameState = { loaded: boolean; key: number };
const IDLE: EmbedFrameState = { loaded: false, key: 0 };

/** 편집기마다 하나. URL을 키로 불러온 상태를 가진다. 문서에는 쓰지 않는다 */
export class EmbedRuntime {
  private states = new Map<string, EmbedFrameState>();
  private listeners = new Set<() => void>();

  get = (url: string): EmbedFrameState => this.states.get(url) ?? IDLE;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  load = (url: string) => this.put(url, { loaded: true, key: this.get(url).key });

  reload = (url: string) => this.put(url, { loaded: true, key: this.get(url).key + 1 });

  private put(url: string, state: EmbedFrameState) {
    this.states.set(url, state);
    for (const listener of this.listeners) listener();
  }
}

export type EmbedStorage = { runtime: EmbedRuntime };

/** 카드로 바꿀 때 링크 카드 노드의 속성 (ED-LinkCard). 나머지는 노드 기본값 */
export function embedToCardAttrs(attrs: EmbedAttrs): { url: string } {
  return { url: attrs.url };
}

/** 링크로 바꿀 때 글자와 주소. 글자는 제목이 있으면 제목, 없으면 주소 */
export function embedToLinkAttrs(attrs: EmbedAttrs): { href: string; text: string } {
  return { href: attrs.url, text: attrs.title || attrs.url };
}

/** 일반 글자(내보내기 · 복사 · 검색용): `제목 주소` */
export function embedToText(attrs: Pick<EmbedAttrs, "url" | "title">): string {
  return [attrs.title, attrs.url].filter(Boolean).join(" ");
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    embed: {
      /** 주소를 다시 판별해 넣는다. 제목이 없으면 호스트의 fetchTitle을 한 번 부른다 */
      insertEmbed: (attrs: EmbedInsertAttrs) => ReturnType;
      /** 높이를 정한다. null이면 서비스 기본 크기. pos 없으면 선택한 임베드 */
      setEmbedHeight: (height: number | null, options?: { pos?: number }) => ReturnType;
      /** 카드 · 링크로 바꾼다. 카드는 링크 카드 노드가 있을 때만 */
      convertEmbedTo: (to: "card" | "link", options?: { pos?: number }) => ReturnType;
    };
  }
}

export const EmbedNode = Node.create<EmbedNodeOptions, EmbedStorage>({
  name: EMBED_NODE,
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addOptions() {
    return { host: null };
  },

  addStorage() {
    return { runtime: new EmbedRuntime() };
  },

  addAttributes() {
    return {
      url: { default: "", rendered: false },
      provider: { default: "web", rendered: false },
      title: { default: null, rendered: false },
      height: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: "div[data-embed-url]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const resolved = resolveEmbed(element.getAttribute("data-embed-url") ?? "");
          if (!resolved.ok) return false;
          const rawHeight = element.getAttribute("data-embed-height");
          return {
            url: resolved.url,
            provider: resolved.provider,
            title: element.getAttribute("data-embed-title") || null,
            height: rawHeight ? (clampEmbedHeight(Number(rawHeight)) ?? null) : null,
          };
        },
      },
    ];
  },

  // 붙여 넣기 대상이 임베드를 모를 때는 평범한 링크가 남는다
  renderHTML({ node, HTMLAttributes }) {
    const attrs = node.attrs as EmbedAttrs;
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-embed-url": attrs.url,
        "data-provider": attrs.provider,
        "data-embed-title": attrs.title ?? undefined,
        "data-embed-height": attrs.height ?? undefined,
      }),
      ["a", { href: attrs.url, rel: "noopener noreferrer" }, attrs.title || attrs.url],
    ];
  },

  renderText({ node }) {
    return embedToText(node.attrs as EmbedAttrs);
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedNodeView);
  },

  addCommands() {
    return {
      insertEmbed:
        (attrs) =>
        ({ commands, editor }) => {
          const resolved = resolveEmbed(attrs.url);
          if (!resolved.ok) return false;
          const inserted = commands.insertContent({
            type: this.name,
            attrs: {
              url: resolved.url,
              provider: resolved.provider,
              title: attrs.title ?? null,
              height: null,
            },
          });
          const host = this.options.host;
          if (inserted && !attrs.title && host?.isAvailable?.() !== false && host?.fetchTitle) {
            host
              .fetchTitle(resolved.url)
              .then((title) => {
                const clean = title?.trim().slice(0, 200);
                if (clean && !editor.isDestroyed) applyEmbedTitle(editor, resolved.url, clean);
              })
              .catch(() => {});
          }
          return inserted;
        },

      setEmbedHeight:
        (height, options) =>
        ({ state, tr, dispatch }) => {
          const pos = options?.pos ?? selectedEmbedPos(state.selection);
          if (pos === null) return false;
          const node = state.doc.nodeAt(pos);
          if (!node || node.type.name !== EMBED_NODE) return false;
          const next = height === null ? null : (clampEmbedHeight(height) ?? null);
          if (dispatch) dispatch(tr.setNodeMarkup(pos, undefined, { ...node.attrs, height: next }));
          return true;
        },

      convertEmbedTo:
        (to, options) =>
        ({ state, tr, dispatch }) => {
          const pos = options?.pos ?? selectedEmbedPos(state.selection);
          if (pos === null) return false;
          const node = state.doc.nodeAt(pos);
          if (!node || node.type.name !== EMBED_NODE) return false;
          const attrs = node.attrs as EmbedAttrs;
          // 바꾸기는 한 실행 취소 단위다 — 한 번 실행 취소하면 임베드로 돌아온다 (embeds.md §3.3)
          if (to === "card") {
            const card = state.schema.nodes.linkCard;
            if (!card) return false;
            if (dispatch) {
              closeHistory(tr);
              dispatch(
                tr.replaceWith(pos, pos + node.nodeSize, card.create(embedToCardAttrs(attrs))),
              );
            }
            return true;
          }
          const link = state.schema.marks.link;
          const paragraph = state.schema.nodes.paragraph;
          if (!link || !paragraph) return false;
          const { href, text } = embedToLinkAttrs(attrs);
          const textNode = state.schema.text(text, [link.create({ href })]);
          if (dispatch) {
            closeHistory(tr);
            dispatch(tr.replaceWith(pos, pos + node.nodeSize, paragraph.create(null, textNode)));
          }
          return true;
        },
    };
  },
});

/**
 * 틀에 넣을 주소 (EDIT-46, ADR-033). YouTube는 호스트의 루프백 틀 주소를 거친다.
 * 주소를 받기 전에는 `undefined`(대기)를 돌려 직접 주소가 잠깐 보이지 않게 한다.
 * `frameOrigin`이 없거나 null·실패면 직접 주소(`embedUrl`)를 쓴다.
 */
function useFrameUrl(
  url: string,
  provider: EmbedProvider,
  embedUrl: string | null,
  host: EmbedHost,
): string | null | undefined {
  const key = `${url}\n${embedUrl ?? ""}`;
  const wantsOrigin = provider === "youtube" && typeof host.frameOrigin === "function";
  const [settled, setSettled] = React.useState<{ key: string; value: string | null } | null>(null);
  React.useEffect(() => {
    if (!wantsOrigin || !host.frameOrigin) return;
    let cancelled = false;
    const settle = (origin: string | null) => {
      const framed = origin ? youtubeFrameUrl(origin, url) : null;
      if (!cancelled) setSettled({ key, value: framed ?? embedUrl });
    };
    host.frameOrigin().then(settle, () => settle(null));
    return () => {
      cancelled = true;
    };
  }, [wantsOrigin, host, url, embedUrl, key]);
  if (!wantsOrigin) return embedUrl;
  return settled && settled.key === key ? settled.value : undefined;
}

function selectedEmbedPos(selection: { from: number }): number | null {
  return selection instanceof NodeSelection && selection.node.type.name === EMBED_NODE
    ? selection.from
    : null;
}

/** 넣은 뒤 받아 온 제목을 같은 주소의 제목 없는 임베드에 적는다. 기록에는 남기지 않는다 */
function applyEmbedTitle(editor: Editor, url: string, title: string) {
  const hits: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (hits.length > 0) return false;
    if (node.type.name === EMBED_NODE && node.attrs.url === url && !node.attrs.title)
      hits.push(pos);
    return hits.length === 0;
  });
  const pos = hits[0];
  if (pos === undefined) return;
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return;
  const tr = editor.state.tr
    .setNodeMarkup(pos, undefined, { ...node.attrs, title })
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

function EmbedNodeView({
  node,
  editor,
  getPos,
  selected,
  extension,
  deleteNode,
}: ReactNodeViewProps) {
  const runtime = (extension.storage as EmbedStorage).runtime;
  const host = (extension.options as EmbedNodeOptions).host ?? NOOP_EMBED_HOST;
  const attrs = node.attrs as EmbedAttrs;
  const editable = editor.isEditable;
  const frame = useSyncExternalStore(runtime.subscribe, () => runtime.get(attrs.url));
  const embedUrl = React.useMemo(
    () => embedUrlFor(attrs.url, attrs.provider),
    [attrs.url, attrs.provider],
  );
  const frameUrl = useFrameUrl(attrs.url, attrs.provider, embedUrl, host);
  const size: EmbedSize = React.useMemo(() => {
    const resolved = resolveEmbed(attrs.url);
    return resolved.ok ? resolved.size : { height: "md" };
  }, [attrs.url]);

  return (
    <NodeViewWrapper data-type="embed-view">
      <EmbedBlock
        url={attrs.url}
        provider={attrs.provider}
        title={attrs.title}
        embedUrl={frameUrl}
        height={attrs.height}
        size={size}
        loaded={frame.loaded && editable}
        frameKey={frame.key}
        selected={selected}
        readOnly={!editable}
        onLoad={editable ? () => runtime.load(attrs.url) : undefined}
        onOpen={() => host.open(attrs.url)}
        onCopy={() => host.copy(attrs.url)}
        onReload={editable ? () => runtime.reload(attrs.url) : undefined}
        onResize={
          editable
            ? (height) => editor.commands.setEmbedHeight(height, { pos: getPos() })
            : undefined
        }
        onConvertToCard={
          editable && editor.schema.nodes.linkCard
            ? () => editor.commands.convertEmbedTo("card", { pos: getPos() })
            : undefined
        }
        onConvertToLink={
          editable ? () => editor.commands.convertEmbedTo("link", { pos: getPos() }) : undefined
        }
        onRemove={editable ? () => deleteNode() : undefined}
      />
    </NodeViewWrapper>
  );
}
