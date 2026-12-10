import { describe, expect, it, vi } from "vitest";
import { createMemoryStorage } from "@/lib/storage/memory";
import type { MemorySyncOptions } from "@/lib/storage/memory-sync";
import { PAGE_SCHEMA_VERSION } from "@/lib/storage/schema";
import { StorageError } from "@/lib/storage/types";
import { createSyncStore } from "./sync-store";

const COPY_SUFFIX = " (충돌 사본 · {device})";

/** 연결까지 해 둔 스토어 (처음 맞추기 직전 상태) */
async function connected(sync: MemorySyncOptions, hooks?: Parameters<typeof createSyncStore>[1]) {
  const storage = createMemoryStorage({ sync });
  const store = createSyncStore(storage, hooks);
  await store.getState().load();
  await store.getState().pick();
  expect(await store.getState().connect("이 기기")).toBe(true);
  return { storage, store };
}

describe("처음 맞추기 계획 (SYNC-02)", () => {
  it("원격이 비었으면 upload, 이 기기가 비었으면 download, 둘 다 있으면 merge", async () => {
    const up = await connected({ firstCounts: { localPages: 3, remotePages: 0 } });
    expect(await up.store.getState().plan()).toEqual({
      mode: "upload",
      localPages: 3,
      remotePages: 0,
    });

    const down = await connected({ firstCounts: { localPages: 0, remotePages: 4 } });
    expect(await down.store.getState().plan()).toEqual({
      mode: "download",
      localPages: 0,
      remotePages: 4,
    });

    const merge = await connected({ firstCounts: { localPages: 2, remotePages: 5 } });
    expect(await merge.store.getState().plan()).toEqual({
      mode: "merge",
      localPages: 2,
      remotePages: 5,
    });
    expect(merge.store.getState().firstPlan).toMatchObject({ mode: "merge" });
  });

  it("계획만 읽으면 아직 맞추지 않은 상태로 남는다 (취소)", async () => {
    const { store } = await connected({ firstCounts: { localPages: 1, remotePages: 1 } });
    await store.getState().plan();
    expect(store.getState().status).toMatchObject({ connected: true, initialized: false });
  });

  it("연결하지 않은 상태에서 계획을 읽으면 sync_not_connected", async () => {
    const store = createSyncStore(createMemoryStorage());
    expect(await store.getState().plan()).toBeNull();
    expect(store.getState().errorCode).toBe("sync_not_connected");
  });
});

describe("처음 맞추기 실행 (SYNC-02)", () => {
  it("저장을 먼저 쓰고, 실행한 뒤, 바깥 변경 확인을 한 번 돌린다", async () => {
    const order: string[] = [];
    const storage = createMemoryStorage({
      sync: { firstCounts: { localPages: 2, remotePages: 3 } },
    });
    const realRun = storage.syncFirstRun;
    const run = vi.fn(async (args: Parameters<typeof realRun>[0]) => {
      order.push("run");
      return realRun(args);
    });
    storage.syncFirstRun = run;
    const store = createSyncStore(storage, {
      flush: async () => {
        order.push("flush");
        return true;
      },
      applyOutside: async () => {
        order.push("scan");
        return undefined;
      },
    });
    await store.getState().load();
    await store.getState().pick();
    await store.getState().connect("이 기기");

    const result = await store.getState().runFirst(COPY_SUFFIX);

    expect(order).toEqual(["flush", "run", "scan"]);
    expect(run).toHaveBeenCalledWith({
      maxSchema: PAGE_SCHEMA_VERSION,
      conflictSuffix: COPY_SUFFIX,
    });
    expect(result).toMatchObject({ uploaded: 2, downloaded: 3, backup: expect.any(String) });
    expect(store.getState().status).toMatchObject({ initialized: true });
    expect(store.getState().errorCode).toBeNull();
  });

  it("병합이 아니면 백업을 만들지 않는다", async () => {
    const { store } = await connected({ firstCounts: { localPages: 0, remotePages: 2 } });
    await store.getState().plan();
    const result = await store.getState().runFirst(COPY_SUFFIX);
    expect(result).toMatchObject({ downloaded: 2, uploaded: 0, backup: null });
  });

  it("실행이 실패하면 결과를 주지 않고, 바깥 변경 확인도 하지 않으며, 맞추지 않은 상태로 남는다", async () => {
    const applyOutside = vi.fn(async () => undefined);
    const storage = createMemoryStorage({
      sync: { firstCounts: { localPages: 1, remotePages: 1 } },
    });
    storage.syncFirstRun = async () => {
      throw new StorageError("sync_unreachable", "remote gone");
    };
    const store = createSyncStore(storage, { flush: async () => true, applyOutside });
    await store.getState().load();
    await store.getState().pick();
    await store.getState().connect("이 기기");

    expect(await store.getState().runFirst(COPY_SUFFIX)).toBeNull();
    expect(store.getState().errorCode).toBe("sync_unreachable");
    expect(applyOutside).not.toHaveBeenCalled();
    expect(store.getState().status).toMatchObject({ connected: true, initialized: false });
  });

  it("저장을 끝내지 못하면 실행하지 않는다", async () => {
    const run = vi.fn();
    const storage = createMemoryStorage({
      sync: { firstCounts: { localPages: 1, remotePages: 1 } },
    });
    storage.syncFirstRun = run as never;
    const store = createSyncStore(storage, {
      flush: async () => false,
      applyOutside: async () => undefined,
    });
    await store.getState().load();
    await store.getState().pick();
    await store.getState().connect("이 기기");

    expect(await store.getState().runFirst(COPY_SUFFIX)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(store.getState().errorCode).toBe("io");
  });
});

describe("워크스페이스 합류 (SYNC-02)", () => {
  const remoteWorkspaces = [{ name: "우리 노트", devices: [{ name: "노트북", lastSeenAt: null }] }];

  it("고른 워크스페이스에 합류하면 그 기기 목록을 함께 본다", async () => {
    const storage = createMemoryStorage({ sync: { remoteWorkspaces } });
    const store = createSyncStore(storage);
    await store.getState().load();
    await store.getState().pick();
    const [ws] = store.getState().probe!.workspaces;
    expect(ws).toMatchObject({ name: "우리 노트", devices: ["노트북"] });

    expect(await store.getState().connect("내 맥", ws!.workspaceId)).toBe(true);
    expect(store.getState().status).toMatchObject({
      workspaceId: ws!.workspaceId,
      initialized: false,
    });
    expect(store.getState().status!.devices.map((d) => d.name)).toEqual(["내 맥", "노트북"]);
  });

  it("목록에 없는 워크스페이스는 sync_bad_remote로 거절한다", async () => {
    const store = createSyncStore(createMemoryStorage({ sync: { remoteWorkspaces } }));
    await store.getState().load();
    await store.getState().pick();
    expect(await store.getState().connect("내 맥", "NOPE")).toBe(false);
    expect(store.getState().errorCode).toBe("sync_bad_remote");
  });
});
