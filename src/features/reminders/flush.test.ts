import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRemindersStore } from "./store";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const fakeStorage = () => {
  const writes: unknown[] = [];
  return {
    writes,
    storage: {
      readReminders: async () => ({ schemaVersion: 1, reminders: [] }),
      writeReminders: async (file: unknown) => {
        writes.push(file);
      },
    },
  };
};

describe("알림 스토어 flush (SYNC-08)", () => {
  it("대기 중인 변경을 디바운스 시간을 기다리지 않고 바로 쓴다", async () => {
    const { storage, writes } = fakeStorage();
    const store = createRemindersStore(storage, { debounceMs: 400 });
    store.getState().add({ kind: "timer", durationSec: 60, label: "차", target: { type: "none" } });
    expect(writes).toHaveLength(0);
    await store.getState().flush();
    expect(writes).toHaveLength(1);
    // 쓴 뒤 타이머가 남지 않는다
    await vi.advanceTimersByTimeAsync(1000);
    expect(writes).toHaveLength(1);
  });

  it("대기가 없으면 아무것도 쓰지 않는다", async () => {
    const { storage, writes } = fakeStorage();
    const store = createRemindersStore(storage, { debounceMs: 400 });
    await store.getState().flush();
    expect(writes).toHaveLength(0);
  });
});
