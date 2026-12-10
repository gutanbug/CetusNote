import { describe, expect, it, vi } from "vitest";
import { createMemoryStorage } from "@/lib/storage/memory";
import type { MemorySyncOptions } from "@/lib/storage/memory-sync";
import { PAGE_SCHEMA_VERSION } from "@/lib/storage/schema";
import { createSyncStore, type SyncHooks } from "./sync-store";

const COPY_SUFFIX = " (충돌 사본 · {device})";

/** 연결하고 (원하면) 처음 맞추기까지 끝낸 스토어 */
async function ready(sync: MemorySyncOptions, hooks?: SyncHooks, first = true) {
  const storage = createMemoryStorage({ sync });
  const store = createSyncStore(storage, hooks);
  await store.getState().load();
  await store.getState().pick();
  expect(await store.getState().connect("이 기기")).toBe(true);
  if (first) expect(await store.getState().runFirst(COPY_SUFFIX)).not.toBeNull();
  return { storage, store };
}

describe("지금 동기화 (SYNC-03)", () => {
  it("저장 → 실행 → 반영 순서로 돌고, 마지막 동기화 시각을 다시 읽는다", async () => {
    const order: string[] = [];
    const hooks: SyncHooks = {
      flush: async () => {
        order.push("flush");
        return true;
      },
      applyOutside: async (r) => {
        order.push(`apply:${r.written.join(",")}|${r.removed.join(",")}`);
      },
    };
    const { storage, store } = await ready(
      { nowResult: { downloaded: 1, written: ["P1"], removed: ["P2"] } },
      hooks,
    );
    order.length = 0;
    const call = vi.spyOn(storage, "syncNow");
    expect(store.getState().status?.lastSyncAt).toBeNull();

    const result = await store.getState().syncNow(COPY_SUFFIX);
    expect(result).toMatchObject({ downloaded: 1, written: ["P1"] });
    expect(call).toHaveBeenCalledWith({
      maxSchema: PAGE_SCHEMA_VERSION,
      conflictSuffix: COPY_SUFFIX,
    });
    expect(order).toEqual(["flush", "apply:P1|P2"]);
    expect(store.getState().syncing).toBe(false);
    expect(store.getState().status?.lastSyncAt).toEqual(expect.any(String));
  });

  it("저장을 끝내지 못하면 시작하지 않는다", async () => {
    let flushOk = true;
    const { storage, store } = await ready(
      {},
      { flush: async () => flushOk, applyOutside: async () => undefined },
    );
    flushOk = false;
    const call = vi.spyOn(storage, "syncNow");
    expect(await store.getState().syncNow(COPY_SUFFIX)).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(store.getState().errorCode).toBe("io");
  });

  it("두 번 눌러도 한 번만 돈다", async () => {
    let release!: () => void;
    let gate: Promise<void> = Promise.resolve();
    const { storage, store } = await ready(
      {},
      {
        flush: async () => {
          await gate;
          return true;
        },
        applyOutside: async () => undefined,
      },
    );
    gate = new Promise<void>((r) => (release = r));
    const call = vi.spyOn(storage, "syncNow");
    const first = store.getState().syncNow(COPY_SUFFIX);
    expect(store.getState().syncing).toBe(true);
    expect(await store.getState().syncNow(COPY_SUFFIX)).toBeNull();
    release();
    expect(await first).not.toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("화면 반영에 실패해도 결과는 돌려주고 sync_apply_failed를 남긴다", async () => {
    let failApply = false;
    const { store } = await ready(
      { nowResult: { downloaded: 1, written: ["P1"] } },
      {
        flush: async () => true,
        applyOutside: async () => {
          if (failApply) throw new Error("boom");
        },
      },
    );
    failApply = true;
    expect(await store.getState().syncNow(COPY_SUFFIX)).toMatchObject({ downloaded: 1 });
    expect(store.getState().errorCode).toBe("sync_apply_failed");
    expect(store.getState().syncing).toBe(false);
    // 다음에 성공하면 지운다
    failApply = false;
    await store.getState().syncNow(COPY_SUFFIX);
    expect(store.getState().errorCode).toBeNull();
  });

  it("처음 맞추기 전에는 sync_not_initialized", async () => {
    const { store } = await ready({}, undefined, false);
    expect(await store.getState().syncNow(COPY_SUFFIX)).toBeNull();
    expect(store.getState().errorCode).toBe("sync_not_initialized");
    expect(store.getState().syncing).toBe(false);
  });
});
