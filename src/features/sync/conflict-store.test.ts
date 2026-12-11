import { describe, expect, it, vi } from "vitest";
import { StorageError, type ConflictSession, type Page } from "@/lib/storage/types";
import { createConflictStore, picksOf, type ConflictDeps } from "./conflict-store";

const page = { id: "p1" } as unknown as Page;

const session = (patch: Partial<ConflictSession> = {}): ConflictSession => ({
  pageId: "p1",
  merged: page,
  ours: page,
  theirs: page,
  conflicts: [
    { path: "title", kind: "field", ancestor: null, ours: "A", theirs: "B" },
    { path: "block:a", kind: "block", ancestor: null, ours: null, theirs: null },
  ],
  picks: {},
  oursSide: { deviceName: "이 맥", at: null },
  theirsSide: { deviceName: "윈도 PC", at: null },
  remoteRefreshed: true,
  ...patch,
});

const make = (over: Partial<Record<keyof ConflictDeps, unknown>> = {}) => {
  const storage = {
    syncConflictOpen: vi.fn(async () => session()),
    syncConflictSavePicks: vi.fn(async () => undefined),
    syncConflictResolve: vi.fn(async () => ({ resolved: true, session: null, changed: ["p1"] })),
    ...over,
  } as unknown as ConflictDeps;
  const hooks = {
    refreshSync: vi.fn(async () => undefined),
    applyOutside: vi.fn(async () => undefined),
  };
  return { storage, hooks, store: createConflictStore(storage, hooks) };
};

describe("충돌 해결 스토어 (SYNC-07)", () => {
  it("열면 해결 중 목록에 들고 합친 결과 보기로 시작한다", async () => {
    const { store } = make();
    expect(await store.getState().open("p1")).toBe(true);
    expect(store.getState().resolving.has("p1")).toBe(true);
    expect(store.getState().sessions.p1.conflicts).toHaveLength(2);
    expect(store.getState().view).toBe("merged");
  });

  it("충돌이 없으면 닫힌 채 돌려주고 동기화 상태를 다시 읽는다", async () => {
    const { store, hooks } = make({ syncConflictOpen: vi.fn(async () => null) });
    expect(await store.getState().open("p1")).toBe(false);
    expect(store.getState().resolving.has("p1")).toBe(false);
    expect(hooks.refreshSync).toHaveBeenCalledTimes(1);
  });

  it("고른 값은 세션 picks에 쌓고, 전부 같은 쪽으로도 고른다", async () => {
    const { store } = make();
    await store.getState().open("p1");
    store.getState().pick("p1", "title", { choice: "theirs" });
    expect(picksOf(store.getState(), "p1")).toEqual({ title: { choice: "theirs" } });
    store.getState().pickAll("p1", "ours");
    expect(picksOf(store.getState(), "p1")).toEqual({
      title: { choice: "ours" },
      "block:a": { choice: "ours" },
    });
  });

  it("나중에는 고른 값을 저장하고 닫는다. 충돌은 남는다", async () => {
    const { store, storage } = make();
    await store.getState().open("p1");
    store.getState().pick("p1", "title", { choice: "both" });
    expect(await store.getState().later("p1")).toBe(true);
    expect(storage.syncConflictSavePicks).toHaveBeenCalledWith("p1", { title: { choice: "both" } });
    expect(store.getState().resolving.has("p1")).toBe(false);
    expect(store.getState().sessions.p1).toBeUndefined();
  });

  it("해결하면 저장 결과로 닫고, 페이지를 반영하고, 동기화 상태를 다시 읽는다", async () => {
    const { store, storage, hooks } = make();
    await store.getState().open("p1");
    expect(await store.getState().save("p1", page)).toBe(true);
    expect(storage.syncConflictResolve).toHaveBeenCalledWith({
      pageId: "p1",
      page,
      wholePage: undefined,
    });
    expect(store.getState().resolving.has("p1")).toBe(false);
    expect(hooks.applyOutside).toHaveBeenCalledWith(["p1"]);
    expect(hooks.refreshSync).toHaveBeenCalled();
  });

  it("새 충돌이 남으면 화면을 닫지 않고 새 세션으로 바꾼다", async () => {
    const next = session({
      conflicts: [{ path: "page", kind: "page", ancestor: null, ours: null, theirs: null }],
    });
    const { store } = make({
      syncConflictResolve: vi.fn(async () => ({ resolved: false, session: next, changed: [] })),
    });
    await store.getState().open("p1");
    expect(await store.getState().save("p1", null, "theirs")).toBe(false);
    expect(store.getState().resolving.has("p1")).toBe(true);
    expect(store.getState().sessions.p1).toBe(next);
  });

  it("저장이 실패하면 코드를 남기고 화면은 그대로 둔다", async () => {
    const { store } = make({
      syncConflictResolve: vi.fn(async () => {
        throw new StorageError("sync_unreachable", "x");
      }),
    });
    await store.getState().open("p1");
    expect(await store.getState().save("p1", page)).toBe(false);
    expect(store.getState().errorCode).toBe("sync_unreachable");
    expect(store.getState().resolving.has("p1")).toBe(true);
    expect(store.getState().busy).toBe(false);
  });

  it("보기 전환은 세션을 건드리지 않는다", async () => {
    const { store } = make();
    await store.getState().open("p1");
    store.getState().setView("compare");
    expect(store.getState().view).toBe("compare");
    expect(store.getState().sessions.p1.conflicts).toHaveLength(2);
  });
});
