import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Storage } from "@/lib/storage";
import { toast } from "@/components/ui/toast";
import { pagesStore } from "@/features/pages";
import { msg } from "@/lib/i18n";
import { markdownToDoc } from "@/components/editor/markdown-import";
import { importDocuments, importPicked } from "./import-document";
import {
  answerImportDestination,
  cancelImportDestination,
  useImportDestination,
} from "./import-destination";

vi.mock("@/components/ui/toast", () => ({ toast: vi.fn() }));
// 변환기는 DOM이 필요하다 — 이 테스트는 목적지 흐름만 본다
vi.mock("@/components/editor/markdown-import", () => ({
  markdownToDoc: vi.fn(async () => ({ type: "doc", content: [] })),
  htmlToDoc: vi.fn(async () => ({ title: null, doc: { type: "doc", content: [] } })),
}));

/** pickDocuments만 바꿔 끼우는 가짜 저장소 */
const storageWith = (pickDocuments: () => Promise<unknown>) =>
  ({ pickDocuments, importDocumentImage: vi.fn() }) as unknown as Storage;

const twoFiles = async () => ({
  files: [
    { id: "0", name: "a", ext: "md", dir: "", text: "# 첫째\n\n본문 하나" },
    { id: "1", name: "b", ext: "md", dir: "", text: "# 둘째\n\n본문 둘" },
  ],
  skipped: [],
});

describe("문서 가져오기 시작 (DATA-08)", () => {
  beforeEach(() => {
    vi.mocked(toast).mockClear();
    cancelImportDestination();
  });

  it("파일 선택창을 취소하면 아무것도 보여주지 않는다", async () => {
    const made = await importDocuments(storageWith(async () => null));
    expect(made).toEqual([]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("선택 명령 호출이 실패하면 읽지 못했다고 알린다", async () => {
    const made = await importDocuments(
      storageWith(async () => {
        throw new Error("command document_pick not allowed");
      }),
    );
    expect(made).toEqual([]);
    expect(toast).toHaveBeenCalledWith("문서를 읽지 못했어요");
  });

  it("고른 파일이 모두 못 읽히면 목적지를 묻지 않고 건너뛴 파일 이름을 보여준다", async () => {
    const made = await importDocuments(
      storageWith(async () => ({ files: [], skipped: ["큰파일"] })),
    );
    expect(made).toEqual([]);
    expect(useImportDestination.getState().pending).toBeNull();
    expect(toast).toHaveBeenCalledWith("문서를 가져오지 못했어요", {
      description: "큰파일 (읽지 못했어요)",
    });
  });
});

describe("문서 가져오기 목적지 (DATA-08)", () => {
  beforeEach(() => {
    vi.mocked(toast).mockClear();
    cancelImportDestination();
  });

  it("목적지를 취소하면 아무것도 가져오지 않는다", async () => {
    const before = Object.keys(pagesStore.getState().pages).length;
    const run = importDocuments(storageWith(twoFiles));
    await vi.waitFor(() => expect(useImportDestination.getState().pending?.count).toBe(2));
    cancelImportDestination();
    expect(await run).toEqual([]);
    expect(Object.keys(pagesStore.getState().pages).length).toBe(before);
  });

  it("고른 폴더 아래에 파일 순서대로 만든다", async () => {
    const folder = pagesStore.getState().create({ kind: "folder", title: "받은 노트" });
    const run = importDocuments(storageWith(twoFiles));
    await vi.waitFor(() => expect(useImportDestination.getState().pending).not.toBeNull());
    answerImportDestination(folder.id);
    const made = await run;
    expect(made.map((p) => p.parentId)).toEqual([folder.id, folder.id]);
    expect(made.map((p) => pagesStore.getState().pages[p.id]!.title)).toEqual(["첫째", "둘째"]);
  });

  it("맨 위를 고르면 워크스페이스 최상위에 만든다", async () => {
    const run = importDocuments(storageWith(twoFiles));
    await vi.waitFor(() => expect(useImportDestination.getState().pending).not.toBeNull());
    answerImportDestination(null);
    const made = await run;
    expect(made).toHaveLength(2);
    expect(made.every((p) => p.parentId === null)).toBe(true);
  });
});

describe("문서 가져오기 변환이 끝나기 전에는 문서를 만들지 않는다 (DATA-08)", () => {
  beforeEach(() => {
    vi.mocked(toast).mockClear();
    cancelImportDestination();
  });

  const oneFile = {
    files: [{ id: "0", name: "a", ext: "md", dir: "", text: "# 가" }],
    skipped: [],
  };
  const pageCount = () => Object.keys(pagesStore.getState().pages).length;

  it("변환이 도는 동안에는 스토어에 문서가 없다", async () => {
    const before = pageCount();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    vi.mocked(markdownToDoc).mockImplementationOnce(async () => {
      await gate;
      return { type: "doc", content: [] };
    });
    const run = importPicked(
      oneFile,
      null,
      storageWith(async () => null),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(pageCount()).toBe(before);
    finish();
    const made = await run;
    expect(made).toHaveLength(1);
    expect(pageCount()).toBe(before + 1);
  });

  it("변환이 실패하면 문서가 생기지도, 지우기를 시도하지도 않는다", async () => {
    const before = pageCount();
    const realPurge = pagesStore.getState().purge;
    const purge = vi.fn(async () => {});
    pagesStore.setState({ purge });
    try {
      vi.mocked(markdownToDoc).mockRejectedValueOnce(new Error("boom"));
      const made = await importPicked(
        oneFile,
        null,
        storageWith(async () => null),
      );
      expect(made).toEqual([]);
      expect(pageCount()).toBe(before);
      expect(purge).not.toHaveBeenCalled();
      const options = vi.mocked(toast).mock.calls[0]?.[1] as { description?: string } | undefined;
      expect(options?.description).toContain(msg().settings.importFile.readFail);
      expect(options?.description).not.toContain(msg().settings.importFile.cleanupFail);
    } finally {
      pagesStore.setState({ purge: realPurge });
    }
  });

  it("성공하면 그림 경로가 새 문서 id를 가리킨다", async () => {
    const importDocumentImage = vi.fn(async (pageId: string) => `assets/${pageId}/img-1.png`);
    const storage = { pickDocuments: async () => null, importDocumentImage } as unknown as Storage;
    vi.mocked(markdownToDoc).mockImplementationOnce(async (_text, resolve) => {
      const src = await resolve!("pic.png");
      return { type: "doc", content: [{ type: "image", attrs: { src } }] };
    });
    const made = await importPicked(
      { files: [{ id: "0", name: "a", ext: "md", dir: "docs/", text: "# 그림" }], skipped: [] },
      null,
      storage,
    );
    expect(made).toHaveLength(1);
    const id = made[0]!.id;
    expect(importDocumentImage).toHaveBeenCalledWith(id, "docs/", "pic.png");
    const stored = pagesStore.getState().pages[id]!.content as unknown as {
      content: { attrs: { src: string } }[];
    };
    expect(stored.content[0]!.attrs.src).toBe(`assets/${id}/img-1.png`);
  });
});
