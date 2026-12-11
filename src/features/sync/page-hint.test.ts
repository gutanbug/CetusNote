import { describe, expect, it } from "vitest";
import type { SyncDevice, SyncStatus } from "@/lib/storage/types";
import { EDIT_HINT_WINDOW_MS, findPageHint } from "./page-hint";

const NOW = Date.parse("2026-12-11T10:00:00.000Z");

const dev = (patch: Partial<SyncDevice>): SyncDevice => ({
  deviceId: "x",
  name: "맥미니",
  lastSeenAt: null,
  current: false,
  editing: null,
  editingAt: null,
  ...patch,
});

const status = (devices: SyncDevice[], connected = true): SyncStatus => ({
  connected,
  remotePath: "/r",
  workspaceId: "w",
  deviceId: "me",
  deviceName: "맥북",
  reachable: true,
  devices,
  initialized: true,
  lastSyncAt: null,
  blocked: [],
  conflicts: [],
  conflictCounts: {},
  encryption: { state: "off", unlocked: false, convertLeft: 0, keychainSaved: false },
});

const recent = new Date(NOW - 60_000).toISOString();

describe("findPageHint (SYNC-05 §6.3)", () => {
  it("다른 기기가 3분 안에 이 페이지를 편집했으면 그 기기 이름", () => {
    const s = status([dev({ name: "맥미니", editing: "P1", editingAt: recent })]);
    expect(findPageHint(s, "P1", NOW)).toEqual({ deviceName: "맥미니" });
  });

  it("이 기기 항목은 무시한다", () => {
    const s = status([dev({ current: true, name: "맥북", editing: "P1", editingAt: recent })]);
    expect(findPageHint(s, "P1", NOW)).toBeNull();
  });

  it("다른 페이지, 3분이 지난 힌트, 힌트 없음, 깨진 시각은 null", () => {
    const old = new Date(NOW - EDIT_HINT_WINDOW_MS - 1_000).toISOString();
    expect(findPageHint(status([dev({ editing: "P2", editingAt: recent })]), "P1", NOW)).toBeNull();
    expect(findPageHint(status([dev({ editing: "P1", editingAt: old })]), "P1", NOW)).toBeNull();
    expect(findPageHint(status([dev({ editing: null })]), "P1", NOW)).toBeNull();
    expect(
      findPageHint(status([dev({ editing: "P1", editingAt: "not-a-date" })]), "P1", NOW),
    ).toBeNull();
  });

  it("기기 시계가 조금 빨라도 3분 안이면 보여 준다", () => {
    const ahead = new Date(NOW + 30_000).toISOString();
    expect(
      findPageHint(status([dev({ editing: "P1", editingAt: ahead })]), "P1", NOW),
    ).not.toBeNull();
  });

  it("연결하지 않았거나 상태가 없으면 null", () => {
    expect(findPageHint(null, "P1", NOW)).toBeNull();
    expect(
      findPageHint(status([dev({ editing: "P1", editingAt: recent })], false), "P1", NOW),
    ).toBeNull();
  });
});
