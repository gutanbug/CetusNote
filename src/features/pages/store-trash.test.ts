import { createMemoryStorage, createPage, type Page } from "@/lib/storage";
import { describe, expect, it, vi } from "vitest";
import type { HistoryRecorder } from "../history/recorder";
import { createPagesStore } from "./store";

const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe("휴지통 전 스냅샷과 영구 삭제 (DATA-09)", () => {
  it("영구 삭제는 휴지통 전 스냅샷이 끝난 뒤에 지운다", async () => {
    const page: Page = {
      ...createPage({ title: "회의록" }),
      content: doc("글") as Page["content"],
    };
    const storage = createMemoryStorage({ pages: [page] });
    const log: string[] = [];
    let finishSnapshot!: (ok: boolean) => void;
    const history = {
      observe: () => {},
      markSaved: () => {},
      cancel: vi.fn(),
      snapshot: () =>
        new Promise<boolean>((resolve) => {
          finishSnapshot = (ok) => {
            log.push("snapshot-done");
            resolve(ok);
          };
        }),
    } as unknown as HistoryRecorder;
    const purge = vi.spyOn(storage, "purgePage").mockImplementation(async () => {
      log.push("purge");
    });
    const pages = createPagesStore(storage, { delay: 0, history });
    await pages.getState().load();
    pages.getState().trash(page.id);
    const done = pages.getState().purge(page.id);
    // 스냅샷이 아직 끝나지 않았으면 지우지 않는다
    await new Promise((r) => setTimeout(r, 0));
    expect(purge).not.toHaveBeenCalled();
    finishSnapshot(true);
    await done;
    expect(log).toEqual(["snapshot-done", "purge"]);
  });
});
