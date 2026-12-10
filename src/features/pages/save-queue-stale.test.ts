import { describe, expect, it, vi } from "vitest";
import type { Page } from "@/lib/storage";
import { StorageError } from "@/lib/storage";
import { createSaveQueue } from "./save-queue";

const page = (id: string) => ({ id }) as unknown as Page;

describe("워크스페이스가 바뀐 뒤 도착한 쓰기 (DATA-03)", () => {
  it("stale_workspace는 다시 쓰지 않고 한 번만 시도한 뒤 버리되, 오류는 다시 시도할 때까지 보인다", async () => {
    const write = vi.fn().mockRejectedValue(new StorageError("stale_workspace", "x"));
    const q = createSaveQueue({ write, delay: 0 });
    q.schedule(page("p1"));
    await vi.waitFor(() => expect(q.state).toBe("error"));
    // 버린 내용은 대기·실패 목록에 없다: 영구 삭제·flush를 막지 않는다
    expect(q.hasUnsaved).toBe(false);
    expect(await q.flush()).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await q.retry()).toBe(true);
    expect(q.state).toBe("saved");
  });

  it("세대가 바뀐 뒤 버린 내용은 영구 삭제 전 flush를 막지 않는다", async () => {
    let gen = 1;
    const write = vi.fn().mockResolvedValue(undefined);
    const q = createSaveQueue({ write, delay: 0, generation: () => gen });
    q.schedule(page("p1"));
    gen = 2;
    await vi.waitFor(() => expect(q.state).toBe("error"));
    expect(await q.flushPage("p1")).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("일반 오류는 내용을 들고 있다가 다시 쓴다", async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(new StorageError("disk_full", "x"))
      .mockResolvedValue(undefined);
    const q = createSaveQueue({ write, delay: 0 });
    q.schedule(page("p1"));
    await vi.waitFor(() => expect(q.state).toBe("error"));
    expect(await q.retry()).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
  });
});
