import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createExtensions } from "./extensions";
import type { EmbedHost } from "./embed-node";
import { EmbedRuntime, type EmbedStorage } from "./embed-node";

/*
 * 웹 임베드 노드 (EDIT-46, ADR-033). React 노드 뷰 없이 Tiptap 모델로 흐름을 돌린다.
 * 넣기 → 자리 표시 → 불러오기 → 문서에 불러온 상태가 남지 않음 → 높이 손잡이가 height를 쓴다.
 */

const URL = "https://youtu.be/dQw4w9WgXcQ?t=90";

type Harness = {
  editor: Editor;
  runtime: EmbedRuntime;
  opened: string[];
  titleCalls: string[];
  cleanup: () => void;
};

function mount(options: { fetchTitle?: EmbedHost["fetchTitle"] } = {}): Harness {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const opened: string[] = [];
  const titleCalls: string[] = [];
  const host: EmbedHost = {
    open: (url) => opened.push(url),
    copy: () => {},
    fetchTitle: options.fetchTitle
      ? (url) => {
          titleCalls.push(url);
          return options.fetchTitle!(url);
        }
      : undefined,
  };
  const editor = new Editor({
    element,
    extensions: createExtensions({ embedHost: host }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  const storage = (editor.extensionStorage as unknown as { embed: EmbedStorage }).embed;
  return {
    editor,
    runtime: storage.runtime,
    opened,
    titleCalls,
    cleanup: () => {
      editor.destroy();
      element.remove();
    },
  };
}

function selectEmbed(editor: Editor) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === "embed") at = pos;
    return at < 0;
  });
  editor.commands.setNodeSelection(at);
}

function embedNodes(editor: Editor) {
  const found: { url: string; provider: string; title: string | null; height: number | null }[] =
    [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "embed") {
      found.push({
        url: node.attrs.url,
        provider: node.attrs.provider,
        title: node.attrs.title,
        height: node.attrs.height,
      });
    }
    return true;
  });
  return found;
}

describe("embed 노드 — 넣기 · 불러오기 · 높이", () => {
  let h: Harness | null = null;
  afterEach(() => {
    h?.cleanup();
    h = null;
  });

  it("넣으면 자리 표시 상태의 임베드 노드가 생긴다 (불러오기 전에는 외부 접속 상태가 아니다)", () => {
    h = mount();
    expect(h.editor.commands.insertEmbed({ url: URL, provider: "youtube" })).toBe(true);
    expect(embedNodes(h.editor)).toEqual([
      { url: "https://youtu.be/dQw4w9WgXcQ?t=90", provider: "youtube", title: null, height: null },
    ]);
    expect(h.runtime.get(URL).loaded).toBe(false);
  });

  it("주소를 다시 판별해 넣는다 — 거부된 주소는 넣지 않는다", () => {
    h = mount();
    expect(h.editor.commands.insertEmbed({ url: "javascript:alert(1)", provider: "web" })).toBe(
      false,
    );
    expect(h.editor.commands.insertEmbed({ url: "https://127.0.0.1/", provider: "web" })).toBe(
      false,
    );
    expect(embedNodes(h.editor)).toHaveLength(0);
  });

  it("불러오기 상태는 편집기 저장소에만 있고 문서 JSON에는 남지 않는다", () => {
    h = mount();
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    h.runtime.load(URL);
    expect(h.runtime.get(URL).loaded).toBe(true);
    const json = JSON.stringify(h.editor.getJSON());
    expect(json).not.toContain("loaded");
    expect(json).not.toContain("iframe");
    expect(json).toContain(URL);
  });

  it("다시 불러오기는 틀 번호를 올린다", () => {
    h = mount();
    h.runtime.load(URL);
    const before = h.runtime.get(URL).key;
    h.runtime.reload(URL);
    expect(h.runtime.get(URL)).toEqual({ loaded: true, key: before + 1 });
  });

  it("같은 주소의 불러온 상태는 편집기가 같으면 노드 위치와 무관하게 유지된다", () => {
    h = mount();
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    h.editor.commands.focus("end");
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    h.runtime.load(URL);
    expect(embedNodes(h.editor)).toHaveLength(2);
    expect(h.runtime.get(URL).loaded).toBe(true);
  });

  it("손잡이로 고친 높이는 height 속성으로 저장되고 160~1200으로 잘린다", () => {
    h = mount();
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    selectEmbed(h.editor);
    expect(h.editor.commands.setEmbedHeight(400)).toBe(true);
    expect(embedNodes(h.editor)[0]?.height).toBe(400);
    h.editor.commands.setEmbedHeight(5000);
    expect(embedNodes(h.editor)[0]?.height).toBe(1200);
    h.editor.commands.setEmbedHeight(null);
    expect(embedNodes(h.editor)[0]?.height).toBeNull();
  });

  it("높이를 바꾸면 JSON에 height가 남는다", () => {
    h = mount();
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    selectEmbed(h.editor);
    h.editor.commands.setEmbedHeight(384);
    expect(JSON.stringify(h.editor.getJSON())).toContain('"height":384');
  });

  it("제목이 없으면 호스트의 fetchTitle을 한 번 부르고 기록 없이 제목을 적는다", async () => {
    h = mount({ fetchTitle: async () => "  영상 제목  " });
    const before = h.editor.state.doc;
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    expect(h.titleCalls).toEqual([URL]);
    await new Promise((r) => setTimeout(r, 0));
    expect(embedNodes(h.editor)[0]?.title).toBe("영상 제목");
    expect(before).not.toEqual(h.editor.state.doc);
    // 제목을 적는 변경은 되돌리기 기록에 들지 않는다 — 되돌리면 넣기 자체가 물러난다
    h.editor.commands.undo();
    expect(embedNodes(h.editor)).toHaveLength(0);
  });

  it("제목이 있으면 fetchTitle을 부르지 않는다", () => {
    h = mount({ fetchTitle: async () => "무시" });
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube", title: "직접 준 제목" });
    expect(h.titleCalls).toEqual([]);
    expect(embedNodes(h.editor)[0]?.title).toBe("직접 준 제목");
  });

  it("텍스트 추출은 「제목 주소」다", () => {
    h = mount();
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube", title: "데모" });
    expect(h.editor.getText()).toContain(`데모 ${URL}`);
  });

  it("링크로 바꾸면 제목(없으면 주소)이 링크 글자가 된다", () => {
    h = mount();
    h.editor.commands.insertEmbed({ url: URL, provider: "youtube" });
    selectEmbed(h.editor);
    expect(h.editor.commands.convertEmbedTo("link")).toBe(true);
    expect(embedNodes(h.editor)).toHaveLength(0);
    expect(h.editor.getText()).toContain(URL);
    expect(JSON.stringify(h.editor.getJSON())).toContain(`"href":"${URL}"`);
  });

  it("임베드가 선택되지 않았으면 높이 명령은 실패한다", () => {
    h = mount();
    expect(h.editor.commands.setEmbedHeight(400)).toBe(false);
  });
});
