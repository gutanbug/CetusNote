import { Editor, type JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { afterEach, describe, expect, it } from "vitest";
import { createLinkLoader, type LinkFetchOutcome } from "@/lib/links/link-loader";
import type { LinkSnapshot } from "@/lib/links/types";
import { snapshotLabel } from "@/lib/links/snapshot";
import { getHeadings } from "./outline";
import type { LinkPreviewHost } from "./link-preview-host";
import { createExtensions } from "./extensions";
import { pickLinkPaste, type LinkPasteState } from "./link-paste-plugin";

/*
 * 외부 링크 (ED-LinkPasteMenu · ED-LinkChip · ED-LinkCard, external-links.md §2–§4).
 * React 노드 뷰 없이 Tiptap 모델·키 이벤트·붙여 넣기 이벤트로 흐름을 돌린다.
 * 가져오기는 가짜 fetch(짧은 지연)를 주입한 createLinkLoader로 한다.
 */

const GH_URL = "https://github.com/cetusnote/cetusnote/issues/12";
const GH_SNAP: LinkSnapshot = {
  provider: "github",
  kind: "issue",
  repo: "cetusnote/cetusnote",
  number: 12,
  title: "목록 스크롤 복원",
  state: "open",
};
const FETCHED = "2026-12-04T00:00:00.000Z";

type Harness = {
  editor: Editor;
  host: LinkPreviewHost;
  menu: () => LinkPasteState | null;
  fetchCalls: string[];
  setFetch: (f: (url: string) => Promise<LinkFetchOutcome>) => void;
  cleanup: () => void;
};

function mount(content?: JSONContent): Harness {
  const element = document.createElement("div");
  document.body.appendChild(element);
  let menuState: LinkPasteState | null = null;
  const fetchCalls: string[] = [];
  let fetcher: (url: string) => Promise<LinkFetchOutcome> = async () => ({
    ok: true,
    snapshot: GH_SNAP,
  });
  const loader = createLinkLoader({
    fetch: async (url) => {
      fetchCalls.push(url);
      await new Promise((r) => setTimeout(r, 5));
      return fetcher(url);
    },
    onSnapshot: (url, snapshot, fetchedAt) => {
      editor.commands.updateLinkSnapshots(url, snapshot, fetchedAt);
    },
  });
  const host: LinkPreviewHost = {
    get: (url) => loader.get(url),
    subscribe: (l) => loader.subscribe(l),
    request: (url, opts) => loader.request(url, opts),
    isAvailable: () => true,
    open: () => {},
    copy: () => {},
    connect: () => {},
  };
  const editor = new Editor({
    element,
    extensions: createExtensions({
      linkPreview: host,
      linkPasteMenu: (s) => {
        menuState = s;
      },
    }),
    content: content ?? { type: "doc", content: [{ type: "paragraph" }] },
  });
  return {
    editor,
    host,
    menu: () => menuState,
    fetchCalls,
    setFetch: (f) => {
      fetcher = f;
    },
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

/** 문서에서 노드 타입 이름과 속성을 모은다 */
function nodesOf(doc: PMNode, name: string) {
  const out: PMNode[] = [];
  doc.descendants((n) => {
    if (n.type.name === name) out.push(n);
  });
  return out;
}

/** 본문 텍스트 중 링크 mark가 걸린 글자 수 */
function linkedTextLength(doc: PMNode): number {
  let n = 0;
  doc.descendants((node) => {
    if (node.isText && node.marks.some((m) => m.type.name === "link")) n += node.text?.length ?? 0;
  });
  return n;
}

async function waitFor(check: () => boolean, ms = 500) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});
function track(h: Harness) {
  cleanups.push(h.cleanup);
  return h;
}

describe("ED-LinkPasteMenu: 붙여 넣기 메뉴", () => {
  it("(a) GitHub 이슈 주소 붙여 넣기 → 메뉴 → ↓ Enter로 칩이 되고 가져온 내용이 붙는다", async () => {
    const h = track(mount());
    paste(h, GH_URL);
    expect(h.menu()?.items).toEqual(["link", "chip", "card"]);
    expect(linkedTextLength(h.editor.state.doc)).toBe(GH_URL.length);

    key(h, "ArrowDown");
    expect(h.menu()?.active).toBe(1);
    key(h, "Enter");
    expect(h.menu()).toBeNull();

    const chips = nodesOf(h.editor.state.doc, "linkChip");
    expect(chips.length).toBe(1);
    expect(chips[0].attrs.url).toBe(GH_URL);
    // 칩 노드 뷰가 하는 「넣은 직후 가져오기」를 호스트 요청으로 흉내 낸다
    h.host.request(GH_URL);
    await waitFor(() => !!nodesOf(h.editor.state.doc, "linkChip")[0]?.attrs.snapshot);
    const snap = nodesOf(h.editor.state.doc, "linkChip")[0].attrs.snapshot as LinkSnapshot;
    expect(snap).toEqual(GH_SNAP);
    expect(h.fetchCalls).toEqual([GH_URL]);
  });

  it("(b) Esc는 일반 링크로 남기고 메뉴를 닫는다", () => {
    const h = track(mount());
    paste(h, GH_URL);
    key(h, "Escape");
    expect(h.menu()).toBeNull();
    expect(linkedTextLength(h.editor.state.doc)).toBe(GH_URL.length);
    expect(nodesOf(h.editor.state.doc, "linkChip").length).toBe(0);
  });

  it("(c) 글자를 입력하면 메뉴가 닫히고 링크는 남는다", () => {
    const h = track(mount());
    paste(h, GH_URL);
    expect(h.menu()).not.toBeNull();
    h.editor.commands.insertContent("x");
    expect(h.menu()).toBeNull();
    // 캐럿이 링크 끝에 있어 입력한 글자도 링크에 든다(Tiptap 링크의 기본 동작). URL 글자는 그대로 링크다
    expect(linkedTextLength(h.editor.state.doc)).toBeGreaterThanOrEqual(GH_URL.length);
  });

  it("(d) 코드 블록 안에서 붙여 넣으면 메뉴를 띄우지 않는다", () => {
    const h = track(mount({ type: "doc", content: [{ type: "codeBlock", content: [] }] }));
    h.editor.commands.setTextSelection(1);
    paste(h, GH_URL);
    expect(h.menu()).toBeNull();
    expect(linkedTextLength(h.editor.state.doc)).toBe(0);
  });

  it("(f) 링크 → 칩 변환 후 실행 취소 한 번으로 링크가 돌아온다", () => {
    const h = track(mount());
    paste(h, GH_URL);
    key(h, "Escape");
    // 링크 글자 안으로 캐럿을 옮긴 뒤 칩으로 바꾼다
    h.editor.commands.setTextSelection(3);
    expect(h.editor.commands.convertLinkMarkTo("chip")).toBe(true);
    expect(nodesOf(h.editor.state.doc, "linkChip").length).toBe(1);
    expect(h.editor.can().undo()).toBe(true);
    h.editor.commands.undo();
    expect(nodesOf(h.editor.state.doc, "linkChip").length).toBe(0);
    expect(linkedTextLength(h.editor.state.doc)).toBe(GH_URL.length);
  });

  it("(g) 스냅숏 갱신은 실행 취소 기록에 남지 않는다", () => {
    const h = track(mount());
    paste(h, GH_URL);
    key(h, "Escape");
    h.editor.commands.setTextSelection(3);
    h.editor.commands.convertLinkMarkTo("chip");
    // 칩 뒤에 글자를 하나 더 쓰고, 스냅숏을 갱신한 다음 실행 취소
    const end = h.editor.state.doc.content.size - 1;
    // 다른 실행 취소 단위로 한 글자 쓴다
    h.editor.view.dispatch(closeHistory(h.editor.state.tr.insertText("y", end)));
    h.editor.commands.updateLinkSnapshots(GH_URL, GH_SNAP, FETCHED);
    h.editor.commands.undo();
    const chip = nodesOf(h.editor.state.doc, "linkChip")[0];
    expect(chip).toBeDefined();
    expect(chip.attrs.snapshot).toEqual(GH_SNAP);
    expect(chip.attrs.fetchedAt).toBe(FETCHED);
  });

  it("(j) HTML 왕복 후 칩·카드의 url · 스냅숏 · fetchedAt이 남는다", () => {
    const h = track(mount());
    const chipAttrs = { url: GH_URL, snapshot: GH_SNAP, fetchedAt: FETCHED };
    h.editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "linkChip", attrs: chipAttrs }] },
        { type: "linkCard", attrs: chipAttrs },
      ],
    });
    const html = h.editor.getHTML();
    const back = track(mount());
    back.editor.commands.setContent(html);
    const chip = nodesOf(back.editor.state.doc, "linkChip")[0];
    const card = nodesOf(back.editor.state.doc, "linkCard")[0];
    expect(chip?.attrs.url).toBe(GH_URL);
    expect(chip?.attrs.snapshot).toEqual(GH_SNAP);
    expect(chip?.attrs.fetchedAt).toBe(FETCHED);
    expect(card?.attrs.url).toBe(GH_URL);
    expect(card?.attrs.snapshot).toEqual(GH_SNAP);
    expect(card?.attrs.fetchedAt).toBe(FETCHED);
  });

  it("(k) 칩만 있는 제목은 목차에 스냅숏 이름으로 보인다", () => {
    const h = track(mount());
    h.editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [
            {
              type: "linkChip",
              attrs: { url: GH_URL, snapshot: GH_SNAP, fetchedAt: FETCHED },
            },
          ],
        },
      ],
    });
    const heads = getHeadings(h.editor);
    expect(heads.map((x) => x.text)).toContain(snapshotLabel(GH_SNAP));
  });
});

// 메뉴 항목 클릭 경로 (pickLinkPaste)도 같은 결과여야 한다
describe("ED-LinkPasteMenu: 항목 고르기", () => {
  it("pickLinkPaste(card)는 카드를 만들고 실행 취소 한 번으로 링크로 돌아온다", () => {
    const h = track(mount());
    paste(h, GH_URL);
    pickLinkPaste(h.editor.view, "card");
    expect(nodesOf(h.editor.state.doc, "linkCard").length).toBe(1);
    h.editor.commands.undo();
    expect(nodesOf(h.editor.state.doc, "linkCard").length).toBe(0);
    expect(linkedTextLength(h.editor.state.doc)).toBe(GH_URL.length);
  });
});
