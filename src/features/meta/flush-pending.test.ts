import { createMemoryStorage } from "@/lib/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMetaStore } from "./store";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("메타 스토어 flushPending (SYNC-08)", () => {
  it("사용자 변경이 대기 중이면 바로 쓰고, 그 뒤 바깥 변경 다시 읽기를 허용한다", async () => {
    const storage = createMemoryStorage();
    await storage.openDefaultWorkspace();
    const store = createMetaStore(storage, { delay: 400 });
    await store.getState().load();
    store.getState().setTagColor("회의", "blue");
    // 타이머가 남아 있으면 바깥 변경 다시 읽기를 거절한다
    expect(await store.getState().reloadExternal()).toBe(false);
    expect(await store.getState().flushPending()).toBe(true);
    expect((await storage.readWorkspace()).tags).toMatchObject({ 회의: "blue" });
    expect(await store.getState().reloadExternal()).toBe(true);
  });

  it("예약된 쓰기(사용자 변경이 아닌 templatesSeeded)만 남아 있어도 쓰고 타이머를 비운다", async () => {
    const storage = createMemoryStorage();
    await storage.openDefaultWorkspace();
    const store = createMetaStore(storage, { delay: 400 });
    await store.getState().load();
    store.getState().markTemplatesSeeded();
    expect(await store.getState().flushPending()).toBe(true);
    expect((await storage.readWorkspace()).templatesSeeded).toBe(true);
    expect(await store.getState().reloadExternal()).toBe(true);
  });

  it("대기가 없으면 아무것도 쓰지 않는다", async () => {
    const storage = createMemoryStorage();
    await storage.openDefaultWorkspace();
    const store = createMetaStore(storage, { delay: 400 });
    await store.getState().load();
    const write = vi.spyOn(storage, "writeWorkspace");
    expect(await store.getState().flushPending()).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });
});
