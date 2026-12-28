import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
import type { Storage } from "@/lib/storage";
import { pagesStore } from "@/features/pages";
import { sessionStore } from "@/features/session";
import { openFilesInNewTabs, stemOf } from "./open-files";
import { isFileDrag } from "./file-drop";
import { openInNewTab } from "./tabs";
import { openDroppedFile } from "./open-dropped";

vi.mock("@/components/ui/toast", () => ({ toast: vi.fn() }));
vi.mock("./tabs", () => ({ openInNewTab: vi.fn() }));
// 변환기(DOM·Tiptap)는 따로 테스트한다. 여기서는 어떤 파일을 어떻게 나누는지만 본다
vi.mock("./open-dropped", () => ({
  openDroppedFile: vi.fn(async (_id: string, file: File) => {
    if (file.name === "bad.md") throw new Error("boom");
    if (file.name === "a.md")
      return [{ type: "paragraph", content: [{ type: "text", text: "본문" }] }];
    return null;
  }),
}));

const fakeStorage = () =>
  ({
    writeAsset: vi.fn(async () => "assets/p/b.png"),
    importAttachmentBytes: vi.fn(async (_id: string, f: { name: string; bytes: Uint8Array }) => ({
      path: `assets/p/${f.name}`,
      name: f.name,
      size: f.bytes.length,
      mime: "application/pdf",
      kind: "pdf",
    })),
  }) as unknown as Storage & {
    writeAsset: ReturnType<typeof vi.fn>;
    importAttachmentBytes: ReturnType<typeof vi.fn>;
  };

const file = (name: string, type = "", body = "x") => new File([body], name, { type });

describe("stemOf", () => {
  it("확장자를 뺀 이름을 쓴다", () => {
    expect(stemOf("보고서.v2.md")).toBe("보고서.v2");
    expect(stemOf("README")).toBe("README");
  });
  it("점으로 시작하는 이름은 그대로 둔다", () => {
    expect(stemOf(".bashrc")).toBe(".bashrc");
  });
});

describe("isFileDrag", () => {
  it("Files가 있을 때만 파일 끌기다", () => {
    expect(isFileDrag(["Files"])).toBe(true);
    expect(isFileDrag(["text/plain", "text/html"])).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});

describe("openFilesInNewTabs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStore.setState({ imported: [] });
  });

  it("파일마다 새 문서를 만들어 순서대로 새 탭으로 연다", async () => {
    const storage = fakeStorage();
    const made = await openFilesInNewTabs(
      [file("a.md", "text/markdown"), file("b.png", "image/png"), file("c.pdf", "application/pdf")],
      [],
      storage,
    );
    expect(made.map((p) => pagesStore.getState().pages[p.id]?.title)).toEqual(["a", "b", "c"]);
    expect(vi.mocked(openInNewTab).mock.calls.map((c) => c[0])).toEqual(made.map((p) => p.id));
  });

  it("그림은 자산으로 옮기고, 열 수 없는 파일은 첨부 카드가 된다", async () => {
    const storage = fakeStorage();
    const [, img, pdf] = await openFilesInNewTabs(
      [file("a.md"), file("b.png", "image/png"), file("c.pdf", "application/pdf")],
      [],
      storage,
    );
    const contentOf = (id: string) => pagesStore.getState().pages[id]?.content?.content;
    expect(storage.writeAsset).toHaveBeenCalledTimes(1);
    expect(contentOf(img!.id)).toEqual([{ type: "image", attrs: { src: "assets/p/b.png" } }]);
    expect(storage.importAttachmentBytes).toHaveBeenCalledTimes(1);
    expect(contentOf(pdf!.id)?.[0]).toMatchObject({ type: "attachment", attrs: { name: "c.pdf" } });
    // 그림은 변환을 거치지 않는다 (a.md · c.pdf만)
    expect(vi.mocked(openDroppedFile)).toHaveBeenCalledTimes(2);
  });

  it("실패한 파일은 탭을 열지 않고 요약 토스트에 이름이 남는다", async () => {
    const storage = fakeStorage();
    const made = await openFilesInNewTabs(
      [file("a.md"), file("bad.md")],
      [{ name: "huge.txt", reason: "너무 커요" }],
      storage,
    );
    expect(made).toHaveLength(1);
    expect(vi.mocked(openInNewTab)).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
    const [, options] = vi.mocked(toast).mock.calls[0]!;
    expect(String(options?.description)).toContain("bad.md");
    expect(String(options?.description)).toContain("huge.txt");
  });

  it("가져온 문서 토스트는 복사했고 원본은 그대로라고 알린다 (EDIT-51)", async () => {
    await openFilesInNewTabs([file("a.md")], [], fakeStorage());
    const [, options] = vi.mocked(toast).mock.calls[0]!;
    expect(String(options?.description)).toContain("원본 파일은 그대로");
  });

  it("이미 가져온 파일은 문서를 또 만들지 않고 그 문서를 연다 (EDIT-51)", async () => {
    const storage = fakeStorage();
    const [first] = await openFilesInNewTabs([file("a.md")], [], storage);
    vi.clearAllMocks();
    const again = await openFilesInNewTabs([file("a.md")], [], storage);
    expect(again).toEqual([]);
    expect(vi.mocked(openInNewTab).mock.calls.map((c) => c[0])).toEqual([first!.id]);
    const [message, options] = vi.mocked(toast).mock.calls[0]!;
    expect(String(message)).toContain("이미 가져왔어요");
    // 「새 문서로 가져오기」는 그래도 새 문서를 만든다
    const before = Object.keys(pagesStore.getState().pages).length;
    (options as unknown as { action: { onClick: () => void } }).action.onClick();
    await vi.waitFor(() =>
      expect(Object.keys(pagesStore.getState().pages).length).toBe(before + 1),
    );
  });

  it("내용이 바뀌었거나 가져온 문서가 휴지통에 있으면 새로 가져온다 (EDIT-51)", async () => {
    const storage = fakeStorage();
    const [first] = await openFilesInNewTabs([file("a.md")], [], storage);
    expect(await openFilesInNewTabs([file("a.md", "", "바뀜")], [], storage)).toHaveLength(1);
    pagesStore.getState().trash(first!.id);
    expect(await openFilesInNewTabs([file("a.md")], [], storage)).toHaveLength(1);
  });
});
