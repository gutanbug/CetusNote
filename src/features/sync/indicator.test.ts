import { describe, expect, it } from "vitest";
import type { SyncStatus } from "@/lib/storage/types";
import { syncIndicator } from "./indicator";

const base: SyncStatus = {
  connected: true,
  remotePath: "/r",
  workspaceId: "w",
  deviceId: "d",
  deviceName: "맥북",
  reachable: true,
  devices: [],
  initialized: true,
  lastSyncAt: null,
  blocked: [],
  conflicts: [],
  conflictCounts: {},
  encryption: { state: "off", unlocked: false, convertLeft: 0, keychainSaved: false },
};

const on = (
  patch: Partial<SyncStatus> = {},
  extra: { syncing?: boolean; errorCode?: string | null } = {},
) =>
  syncIndicator({
    status: { ...base, ...patch },
    syncing: extra.syncing ?? false,
    errorCode: extra.errorCode ?? null,
  });

describe("syncIndicator (SYNC-05)", () => {
  it("연결하지 않았거나 처음 맞추기 전이면 숨긴다(null)", () => {
    expect(syncIndicator({ status: null, syncing: false, errorCode: null })).toBeNull();
    expect(on({ connected: false })).toBeNull();
    expect(on({ initialized: false })).toBeNull();
    expect(
      on({ initialized: false, reachable: false, blocked: ["a"] }, { errorCode: "x" }),
    ).toBeNull();
  });

  it("맞추는 중이면 syncing이 이긴다", () => {
    expect(on({}, { syncing: true })).toEqual({ state: "syncing", count: 0 });
    expect(on({ reachable: false }, { syncing: true, errorCode: "sync_timeout" })).toEqual({
      state: "syncing",
      count: 0,
    });
  });

  it("원격에 닿지 않거나 sync_unreachable·sync_timeout이면 offline", () => {
    expect(on({ reachable: false })).toEqual({ state: "offline", count: 0 });
    expect(on({}, { errorCode: "sync_unreachable" })).toEqual({ state: "offline", count: 0 });
    expect(on({}, { errorCode: "sync_timeout" })).toEqual({ state: "offline", count: 0 });
  });

  it("충돌 페이지가 있으면 conflict와 개수, 끊김보다는 뒤 보류보다는 앞", () => {
    expect(on({ conflicts: ["a", "b"] })).toEqual({ state: "conflict", count: 2 });
    expect(on({ conflicts: ["a"], blocked: ["b", "c"] })).toEqual({
      state: "conflict",
      count: 1,
    });
    expect(on({ conflicts: ["a"] }, { errorCode: "sync_apply_failed" })).toEqual({
      state: "conflict",
      count: 1,
    });
    expect(on({ reachable: false, conflicts: ["a"] })).toEqual({ state: "offline", count: 0 });
    expect(on({ conflicts: ["a"] }, { syncing: true })).toEqual({ state: "syncing", count: 0 });
  });

  it("보류 페이지가 있으면 held와 개수, 끊김보다는 뒤", () => {
    expect(on({ blocked: ["a", "b"] })).toEqual({ state: "held", count: 2 });
    expect(on({ blocked: ["a"] }, { errorCode: "sync_bad_remote" })).toEqual({
      state: "held",
      count: 1,
    });
    expect(on({ reachable: false, blocked: ["a"] })).toEqual({ state: "offline", count: 0 });
  });

  it("그 밖의 오류 코드는 error, 아무 문제 없으면 synced", () => {
    expect(on({}, { errorCode: "sync_apply_failed" })).toEqual({ state: "error", count: 0 });
    expect(on()).toEqual({ state: "synced", count: 0 });
  });
});

describe("암호 필요 (SYNC-09)", () => {
  const locked = {
    ...base,
    encryption: { state: "on", unlocked: false, convertLeft: 0, keychainSaved: false },
  } as SyncStatus;
  it("잠긴 원격이면 암호 필요로 본다", () => {
    expect(syncIndicator({ status: locked, syncing: false, errorCode: null })).toEqual({
      state: "locked",
      count: 0,
    });
  });
  it("sync_key_required 오류도 암호 필요로 본다", () => {
    expect(syncIndicator({ status: base, syncing: false, errorCode: "sync_key_required" })).toEqual(
      { state: "locked", count: 0 },
    );
  });
  it("맞추는 중이면 암호 필요보다 먼저 보인다", () => {
    expect(syncIndicator({ status: locked, syncing: true, errorCode: null })).toEqual({
      state: "syncing",
      count: 0,
    });
  });
});
