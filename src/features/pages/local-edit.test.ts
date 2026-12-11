import { createMemoryStorage, createPage, type Page } from "@/lib/storage";
import { describe, expect, it } from "vitest";
import { onLocalEdit } from "./local-edit";
import { createPagesStore } from "./store";

const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const page = (): Page => ({
  ...createPage({ title: "A" }),
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
  content: doc("본문"),
});

describe("이 기기의 편집 알림 (SYNC-04)", () => {
  it("편집은 알리고, 본문 읽어 오기는 알리지 않는다", async () => {
    const a = page();
    const store = createPagesStore(createMemoryStorage({ pages: [a] }));
    const edited: string[] = [];
    const off = onLocalEdit((id) => edited.push(id));
    try {
      await store.getState().load();
      await store.getState().ensureBody(a.id);
      expect(edited).toEqual([]);

      store.getState().update(a.id, { content: doc("고침") });
      expect(edited).toEqual([a.id]);
    } finally {
      off();
    }
  });
});
