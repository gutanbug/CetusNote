import { Editor, type JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { afterEach, describe, expect, it } from "vitest";
import { createLinkLoader } from "@/lib/links/link-loader";
import type { LinkPreviewHost } from "./link-preview-host";
import { createExtensions } from "./extensions";
import type { EmbedHost } from "./embed-node";
import { pickLinkPaste, type LinkPasteState } from "./link-paste-plugin";
import { canConvertLinkNodeToEmbed } from "./link-nodes";

/*
 * 임베드 흐름 (EDIT-42..46, embeds.md §2.1 · §3.2 · §3.3). React 노드 뷰 없이
 * 붙여 넣기 메뉴 · 키 이벤트 · Tiptap 명령으로 돌린다. 네트워크 요청은 없다.
 */

const YT_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const GH_URL = "https://github.com/cetusnote/cetusnote/issues/12";
const PLAIN_URL = "https://example.com/page";

type Harness = {
  editor: Editor;
  menu: () => LinkPasteState | null;
  cleanup: () => void;
};

function mount(content?: JSONContent): Harness {
  const element = document.createElement("div");
  document.body.appendChild(element);
  let menuState: LinkPasteState | null = null;
  const loader = createLinkLoader({
    fetch: async () => ({ ok: false, reason: "offline" }) as never,
    onSnapshot: () => {},
  });
  const linkPreview: LinkPreviewHost = {
    get: (url) => loader.get(url),
    subscribe: (l) => loader.subscribe(l),
    request: (url, opts) => loader.request(url, opts),
    isAvailable: () => true,
    open: () => {},
    copy: () => {},
    connect: () => {},
  };
  const embedHost: EmbedHost = { open: () => {}, copy: () => {} };
  const editor = new Editor({
    element,
    extensions: createExtensions({
      linkPreview,
      linkPasteMenu: (s) => {
        menuState = s;
      },
      embedHost,
    }),
    content: content ?? { type: "doc", content: [{ type: "paragraph" }] },
  });
  return {
    editor,
    menu: () => menuState,
    cleanup: () => {
      editor.destroy();
      element.remove();
    },
  };
}

function paste(h: Harness, text: string) {
  const dt = new DataTransfer();
  dt.setData("text/plain", text);
  h.editor.view.dom.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
  );
}

function key(h: Harness, k: string) {
  h.editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
  );
}

function nodesOf(doc: PMNode, name: string) {
  const out: PMNode[] = [];
  doc.descendants((n) => {
    if (n.type.name === name) out.push(n);
  });
  return out;
}

function linkedTextLength(doc: PMNode): number {
  let n = 0;
  doc.descendants((node) => {
    if (node.isText && node.marks.some((m) => m.type.name === "link")) n += node.text?.length ?? 0;
  });
  return n;
}

/** 문서 맨 앞 노드의 위치(0)를 선택한다 — 블록 노드 선택용 */
function selectFirstBlock(h: Harness) {
  h.editor.commands.setNodeSelection(0);
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});
function track(h: Harness) {
  cleanups.push(h.cleanup);
  return h;
}

const embedContent = (url: string): JSONContent => ({
  type: "doc",
  content: [
    { type: "embed", attrs: { url, provider: "youtube", title: null, height: null } },
    { type: "paragraph" },
  ],
});

describe("EDIT-42 · embeds.md §3.3 — 붙여 넣기 메뉴의 「임베드」 자리", () => {
  it("알려진 서비스 주소는 링크 · 칩 · 카드 · 임베드를 보인다", () => {
    const h = track(mount());
    paste(h, YT_URL);
    expect(h.menu()?.items).toEqual(["link", "chip", "card", "embed"]);
  });

  it("알 수 없는 주소는 임베드를 보이지 않는다", () => {
    const h = track(mount());
    paste(h, PLAIN_URL);
    expect(h.menu()?.items).toEqual(["link", "chip", "card"]);
    expect(h.menu()?.items).not.toContain("embed");
  });

  it("목록 항목 안에서는 카드와 임베드를 보이지 않는다", () => {
    const h = track(
      mount({
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
          },
        ],
      }),
    );
    h.editor.commands.setTextSelection(3);
    paste(h, YT_URL);
    expect(h.menu()?.items).toEqual(["link", "chip"]);
  });
});

describe("EDIT-42 · 키보드로 임베드 고르기와 실행 취소", () => {
  it("↓ 세 번 Enter로 임베드가 되고, 한 번 실행 취소하면 링크 글자로 돌아오고, 다시 실행하면 임베드가 된다", () => {
    const h = track(mount());
    paste(h, YT_URL);
    key(h, "ArrowDown");
    key(h, "ArrowDown");
    key(h, "ArrowDown");
    expect(h.menu()?.active).toBe(3);
    key(h, "Enter");
    expect(h.menu()).toBeNull();

    const embeds = nodesOf(h.editor.state.doc, "embed");
    expect(embeds).toHaveLength(1);
    expect(embeds[0].attrs.provider).toBe("youtube");
    expect(embeds[0].attrs.url).toBe(YT_URL);

    h.editor.commands.undo();
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(0);
    expect(linkedTextLength(h.editor.state.doc)).toBe(YT_URL.length);

    h.editor.commands.redo();
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(1);
  });

  it("pickLinkPaste로 「임베드」를 고르면 같은 결과다 (마우스 경로)", () => {
    const h = track(mount());
    paste(h, YT_URL);
    pickLinkPaste(h.editor.view, "embed");
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(1);
  });
});

describe("EDIT-43 · 카드 ⋯ · 임베드 ⋯ 바꾸기 (embeds.md §3.3)", () => {
  it("카드 → 임베드: 알려진 서비스 주소만 바꿀 수 있고 한 번 실행 취소로 카드가 돌아온다", () => {
    const h = track(
      mount({
        type: "doc",
        content: [{ type: "linkCard", attrs: { url: YT_URL } }, { type: "paragraph" }],
      }),
    );
    selectFirstBlock(h);
    expect(canConvertLinkNodeToEmbed(h.editor.state, 0)).toBe(true);
    expect(h.editor.commands.convertLinkNodeTo("embed")).toBe(true);
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(1);
    expect(nodesOf(h.editor.state.doc, "linkCard")).toHaveLength(0);

    h.editor.commands.undo();
    expect(nodesOf(h.editor.state.doc, "linkCard")).toHaveLength(1);
    expect(h.editor.can().undo()).toBe(false);
  });

  it("GitHub 이슈 카드는 「임베드로 바꾸기」 대상이 아니다", () => {
    const h = track(
      mount({
        type: "doc",
        content: [{ type: "linkCard", attrs: { url: GH_URL } }, { type: "paragraph" }],
      }),
    );
    selectFirstBlock(h);
    expect(canConvertLinkNodeToEmbed(h.editor.state, 0)).toBe(false);
    expect(h.editor.commands.convertLinkNodeTo("embed")).toBe(false);
    expect(nodesOf(h.editor.state.doc, "linkCard")).toHaveLength(1);
  });

  it("임베드 → 카드: url만 남은 linkCard가 되고 실행 취소 한 번으로 임베드가 돌아온다", () => {
    const h = track(mount(embedContent(YT_URL)));
    selectFirstBlock(h);
    expect(h.editor.commands.convertEmbedTo("card")).toBe(true);
    const cards = nodesOf(h.editor.state.doc, "linkCard");
    expect(cards).toHaveLength(1);
    expect(cards[0].attrs.url).toBe(YT_URL);
    expect(cards[0].attrs.snapshot ?? null).toBeNull();

    h.editor.commands.undo();
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(1);
    expect(h.editor.can().undo()).toBe(false);
  });

  it("임베드 → 링크: 링크 mark가 걸린 문단이 되고 실행 취소 한 번으로 임베드가 돌아온다", () => {
    const h = track(mount(embedContent(YT_URL)));
    selectFirstBlock(h);
    expect(h.editor.commands.convertEmbedTo("link")).toBe(true);
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(0);
    expect(linkedTextLength(h.editor.state.doc)).toBe(YT_URL.length);

    h.editor.commands.undo();
    expect(nodesOf(h.editor.state.doc, "embed")).toHaveLength(1);
    expect(h.editor.can().undo()).toBe(false);
  });
});
