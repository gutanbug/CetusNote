// 붙여 넣은 URL 하나 → 링크 + 「링크 · 칩 · 카드」 메뉴 상태 (external-links.md §2.1).
// 메뉴는 포커스를 뺏지 않으므로 키는 여기서 가로채고, 화면은 LinkPasteLayer가 그린다.

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { ResolvedPos } from "@tiptap/pm/model";
import { parseLinkUrl } from "@/lib/links/parse-url";
import { resolveEmbed } from "@/lib/embeds/providers";
import { convertLinkMark } from "./link-nodes";
import { isBlockIdOnly } from "./block-id";
import { isTrailingParagraph } from "./trailing-paragraph";
import { cardAllowedAt, inCodeOrMath } from "./block-placement";

export { cardAllowedAt };
import { PASTE_CHOICES, stepPasteMenuKey, type PasteChoice } from "./link-paste-menu";

export type LinkPasteState = {
  from: number;
  to: number;
  url: string;
  active: number;
  items: PasteChoice[];
};

type Meta = { open?: LinkPasteState; active?: number; close?: boolean };

const key = new PluginKey<LinkPasteState | null>("linkPasteMenu");
/** 「카드」와 같은 자리 규칙을 따른다. 「임베드」는 알려진 서비스 주소에서만 더 붙는다 (embeds.md §3.3) */
function choicesAt($pos: ResolvedPos, embeddable: boolean, readable: boolean): PasteChoice[] {
  if (!cardAllowedAt($pos)) return ["link", "chip"];
  return PASTE_CHOICES.filter(
    (c) => (c !== "embed" || embeddable) && (c !== "content" || readable),
  );
}

function close(view: EditorView) {
  if (key.getState(view.state)) view.dispatch(view.state.tr.setMeta(key, { close: true }));
}

/** 메뉴를 링크로 남기고 닫는다 (바깥 클릭 등) */
export function closeLinkPaste(view: EditorView) {
  close(view);
}

/** 메뉴에서 고른 항목을 적용한다. 「링크」는 그대로 두고 닫는다. 한 트랜잭션이라 실행 취소 한 번으로 링크가 돌아온다 */
export function pickLinkPaste(view: EditorView, choice: PasteChoice) {
  const st = key.getState(view.state);
  if (!st) return;
  const tr = view.state.tr.setMeta(key, { close: true } satisfies Meta);
  // 「내용」은 노트 쪽이 가져와서 링크를 바꾼다 (link-paste-layer → note-editor)
  if (choice !== "link" && choice !== "content") convertLinkMark(tr, st.from, st.to, choice);
  view.dispatch(tr);
}

export function setLinkPasteActive(view: EditorView, index: number) {
  view.dispatch(view.state.tr.setMeta(key, { active: index } satisfies Meta));
}

export const LinkPasteMenuExtension = Extension.create<{
  onChange: (state: LinkPasteState | null) => void;
  /** Confluence 내용 가져오기를 쓸 수 있는지 (호스트에 readContent가 있는지) */
  canReadContent: () => boolean;
}>({
  name: "linkPasteMenu",
  addOptions() {
    return { onChange: () => {}, canReadContent: () => false };
  },
  addProseMirrorPlugins() {
    const onChange = this.options.onChange;
    const canReadContent = this.options.canReadContent;
    return [
      new Plugin<LinkPasteState | null>({
        key,
        state: {
          init: () => null,
          apply(tr, prev) {
            const meta = tr.getMeta(key) as Meta | undefined;
            if (meta?.open) return meta.open;
            if (!prev || meta?.close) return null;
            if (typeof meta?.active === "number") return { ...prev, active: meta.active };
            // 블록 id만 고친 것(SYNC-10)·끝 문단만 붙인 것(DATA-01)은 글자·위치가 그대로라 메뉴를 그대로 둔다
            if (isBlockIdOnly(tr) || isTrailingParagraph(tr)) return prev;
            // 입력하거나 캐럿이 움직이면 메뉴는 닫히고 링크로 남는다
            if (tr.docChanged || tr.selectionSet) return null;
            return prev;
          },
        },
        view() {
          let last: LinkPasteState | null = null;
          return {
            update(view) {
              const cur = key.getState(view.state) ?? null;
              if (cur !== last) {
                last = cur;
                onChange(cur);
              }
            },
          };
        },
        props: {
          handlePaste(view, event) {
            const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
            if (!text || /\s/.test(text) || !/^https?:\/\//i.test(text)) return false;
            const { state } = view;
            const { $from, empty } = state.selection;
            if (!empty || inCodeOrMath($from)) return false;
            if (!parseLinkUrl(text)) return false;
            const linkType = state.schema.marks.link;
            if (!linkType) return false;
            const from = $from.pos;
            const to = from + text.length;
            const resolved = resolveEmbed(text);
            const readable = canReadContent() && parseLinkUrl(text)?.provider === "confluence";
            const open: LinkPasteState = {
              from,
              to,
              url: text,
              active: 0,
              items: choicesAt($from, resolved.ok && resolved.known, readable),
            };
            const tr = state.tr
              .insertText(text, from)
              .addMark(from, to, linkType.create({ href: text }))
              // 바로 이어 치는 글자가 링크에 들어가지 않게 (링크 mark는 autolink 때문에 inclusive다)
              .setStoredMarks([])
              .setMeta(key, { open } satisfies Meta);
            view.dispatch(tr.scrollIntoView());
            return true;
          },
          handleKeyDown(view, event) {
            const st = key.getState(view.state);
            if (!st) return false;
            const res = stepPasteMenuKey(event.key, st.active, st.items.length);
            if (!res) return false;
            event.preventDefault();
            if (res.type === "move") setLinkPasteActive(view, res.index);
            else if (res.type === "close") close(view);
            else pickLinkPaste(view, st.items[res.index]);
            return true;
          },
          handleDOMEvents: {
            blur(view) {
              close(view);
              return false;
            },
          },
        },
      }),
    ];
  },
});
