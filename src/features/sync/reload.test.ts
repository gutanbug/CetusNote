import { createMemoryStorage } from "@/lib/storage";
import { describe, expect, it, vi } from "vitest";
import { createSyncStore } from "./sync-store";
import { flushBeforeSync, reloadAfterSync } from "./reload";

const ports = (reloadResults: boolean[] = [true]) => {
  const calls: string[] = [];
  const results = [...reloadResults];
  const meta = {
    flushPending: vi.fn(async () => {
      calls.push("meta.flushPending");
      return true;
    }),
    reloadExternal: vi.fn(async () => {
      calls.push("meta.reloadExternal");
      return results.shift() ?? true;
    }),
  };
  const reminders = {
    load: vi.fn(async () => {
      calls.push("reminders.load");
    }),
  };
  return { calls, meta, reminders };
};

describe("동기화 전 저장 순서 (SYNC-08)", () => {
  it("페이지 → 메타 → 알림 순서로 쓴다", async () => {
    const calls: string[] = [];
    const ok = await flushBeforeSync({
      pages: async () => (calls.push("pages"), true),
      meta: async () => (calls.push("meta"), true),
      reminders: async () => (calls.push("reminders"), true),
    });
    expect(ok).toBe(true);
    expect(calls).toEqual(["pages", "meta", "reminders"]);
  });

  it("한 단계가 실패해도 나머지를 쓰고, 결과는 false", async () => {
    const calls: string[] = [];
    const ok = await flushBeforeSync({
      pages: async () => (calls.push("pages"), false),
      meta: async () => (calls.push("meta"), true),
      reminders: async () => (calls.push("reminders"), true),
    });
    expect(ok).toBe(false);
    expect(calls).toEqual(["pages", "meta", "reminders"]);
  });

  it("동기화 스토어는 실행 전에 저장 단계를 먼저 끝낸다", async () => {
    const storage = createMemoryStorage();
    const calls: string[] = [];
    vi.spyOn(storage, "syncNow").mockImplementation(async () => {
      calls.push("syncNow");
      throw new Error("stop");
    });
    const store = createSyncStore(storage, {
      flush: async () => (calls.push("flush"), true),
      applyOutside: async () => undefined,
    });
    await store.getState().syncNow("충돌");
    expect(calls).toEqual(["flush", "syncNow"]);
  });
});

describe("동기화 뒤 다시 읽기 (SYNC-08)", () => {
  it("플래그가 모두 false면 아무것도 다시 읽지 않는다", async () => {
    const p = ports();
    await reloadAfterSync({ metaChanged: false, remindersChanged: false }, p.meta, p.reminders);
    expect(p.calls).toEqual([]);
    await reloadAfterSync({}, p.meta, p.reminders);
    expect(p.calls).toEqual([]);
  });

  it("metaChanged면 메타를, remindersChanged면 알림을 다시 읽는다", async () => {
    const p = ports();
    await reloadAfterSync({ metaChanged: true, remindersChanged: true }, p.meta, p.reminders);
    expect(p.calls).toEqual(["meta.reloadExternal", "reminders.load"]);
  });

  it("메타 다시 읽기가 대기 때문에 거절되면 한 번 쓰고 다시 시도한다", async () => {
    const p = ports([false, true]);
    await reloadAfterSync({ metaChanged: true }, p.meta, p.reminders);
    expect(p.calls).toEqual(["meta.reloadExternal", "meta.flushPending", "meta.reloadExternal"]);
    expect(p.reminders.load).not.toHaveBeenCalled();
  });
});
