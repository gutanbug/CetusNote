import { describe, expect, it } from "vitest";
import { createMemoryStorage } from "@/lib/storage/memory";
import { createSyncStore } from "./sync-store";

const make = (options: Parameters<typeof createMemoryStorage>[0] = {}) => {
  const storage = createMemoryStorage(options);
  return { storage, store: createSyncStore(storage) };
};

describe("동기화 스토어 (SYNC-01)", () => {
  it("처음에는 연결하지 않은 상태이고 기본 기기 이름을 쓴다", async () => {
    const { store } = make({ sync: { computerName: "맥북" } });
    await store.getState().load();
    expect(store.getState().status).toMatchObject({
      connected: false,
      deviceName: "맥북",
      devices: [],
    });
  });

  it("폴더를 고르면 검사 결과를 두고, 문제없는 폴더에만 연결한다", async () => {
    const { store } = make();
    await store.getState().load();
    await store.getState().pick();
    expect(store.getState().probe).toEqual({
      path: "/memory/Sync",
      ok: true,
      problem: null,
      workspaces: [],
    });
    expect(await store.getState().connect("내 맥")).toBe(true);
    expect(store.getState().status).toMatchObject({
      connected: true,
      reachable: true,
      deviceName: "내 맥",
    });
    expect(store.getState().status?.devices).toEqual([
      expect.objectContaining({ name: "내 맥", current: true }),
    ]);
  });

  it("취소하면 이전 검사 결과를 그대로 둔다", async () => {
    const { store } = make({ sync: { pickResult: null } });
    await store.getState().pick();
    expect(store.getState().probe).toBeNull();
  });

  it("문제가 있는 폴더는 연결하지 않는다", async () => {
    const { store } = make({
      sync: {
        pickResult: { path: "/memory/A", ok: false, problem: "not_writable", workspaces: [] },
      },
    });
    await store.getState().pick();
    expect(store.getState().probe?.ok).toBe(false);
    expect(await store.getState().connect("내 맥")).toBe(false);
    expect(store.getState().status?.connected ?? false).toBe(false);
  });

  it("검사 문제는 sync_* 코드로 남긴다", async () => {
    const { store } = make({ sync: { problemOf: () => "inside_workspace" } });
    await store.getState().pick();
    expect(await store.getState().connect("내 맥")).toBe(false);
    expect(store.getState().errorCode).toBe("sync_inside_workspace");
    expect(store.getState().loading).toBe(false);
  });

  it("이름이 올바르지 않으면 sync_bad_name", async () => {
    const { store } = make();
    await store.getState().pick();
    expect(await store.getState().connect("   ")).toBe(false);
    expect(store.getState().errorCode).toBe("sync_bad_name");
    expect(await store.getState().connect("가".repeat(61))).toBe(false);
    expect(await store.getState().connect("a\u0007b")).toBe(false);
  });

  it("이름을 바꾸면 목록의 이 기기 이름도 바뀐다", async () => {
    const { store } = make({
      sync: {
        remoteWorkspaces: [{ name: "노트", devices: [{ name: "아이패드", lastSeenAt: null }] }],
      },
    });
    await store.getState().pick();
    await store.getState().connect("내 맥", store.getState().probe!.workspaces[0]!.workspaceId);
    expect(await store.getState().rename("맥 스튜디오")).toBe(true);
    const names = store.getState().status?.devices.map((d) => `${d.name}${d.current ? "*" : ""}`);
    expect(names).toEqual(["맥 스튜디오*", "아이패드"]);
  });

  it("연결하지 않은 상태에서 이름을 바꾸면 sync_not_connected", async () => {
    const { store } = make();
    expect(await store.getState().rename("새 이름")).toBe(false);
    expect(store.getState().errorCode).toBe("sync_not_connected");
  });

  it("끊으면 로컬 연결만 사라지고 원격 기기 목록은 빈다", async () => {
    const { store } = make();
    await store.getState().pick();
    await store.getState().connect("내 맥");
    expect(await store.getState().disconnect()).toBe(true);
    expect(store.getState().status).toMatchObject({ connected: false, devices: [] });
  });

  it("clearError는 오류 코드를 지운다", async () => {
    const { store } = make();
    await store.getState().rename("x");
    store.getState().clearError();
    expect(store.getState().errorCode).toBeNull();
  });
});

describe("동기화 스토어 암호화 (SYNC-09)", () => {
  // 테스트용 더미 암호 (실제 비밀 아님)
  const PASS = "test-passphrase-1";
  const WRONG = "test-passphrase-2";

  const encryptedRemote = () =>
    make({
      sync: {
        remoteWorkspaces: [{ name: "노트", passphrase: PASS, devices: [] }],
        convertPending: 2,
      },
    });

  it("암호화된 원격에 암호 없이 연결하면 암호 필요 오류를 남기고 연결하지 않는다", async () => {
    const { store } = encryptedRemote();
    await store.getState().pick();
    const id = store.getState().probe?.ok ? store.getState().probe!.workspaces[0]!.workspaceId : "";
    expect(await store.getState().connect("맥북", id)).toBe(false);
    expect(store.getState().errorCode).toBe("sync_key_required");
    expect(store.getState().status?.connected ?? false).toBe(false);
  });

  it("암호가 맞으면 연결하고 풀린 상태가 된다", async () => {
    const { store } = encryptedRemote();
    await store.getState().pick();
    const id = store.getState().probe!.workspaces[0]!.workspaceId;
    expect(await store.getState().connect("맥북", id, PASS)).toBe(true);
    expect(store.getState().status?.encryption).toMatchObject({ state: "on", unlocked: true });
  });

  it("틀린 암호는 sync_key_wrong으로 알린다", async () => {
    const { store } = encryptedRemote();
    await store.getState().pick();
    const id = store.getState().probe!.workspaces[0]!.workspaceId;
    expect(await store.getState().connect("맥북", id, WRONG)).toBe(false);
    expect(store.getState().errorCode).toBe("sync_key_wrong");
    expect(store.getState().status?.connected ?? false).toBe(false);
  });

  it("짧은 암호로 켜면 sync_passphrase_short, 맞는 암호로 끄는 것까지 가능", async () => {
    const { store } = make({ sync: {} });
    await store.getState().pick();
    expect(await store.getState().connect("맥북", null)).toBe(true);
    expect(await store.getState().enableEncryption("short")).toBe(false);
    expect(store.getState().errorCode).toBe("sync_passphrase_short");
    expect(await store.getState().enableEncryption(PASS)).toBe(true);
    expect(store.getState().status?.encryption.state).toBe("on");
    expect(await store.getState().disableEncryption()).toBe(true);
    expect(store.getState().status?.encryption.state).toBe("disabling");
  });

  it("변환 전체 수는 시작 때 기억하고, 끝나면 0으로 돌아간다", async () => {
    const { store } = make({ sync: { convertPending: 2 } });
    await store.getState().pick();
    await store.getState().connect("맥북", null);
    await store.getState().runFirst("충돌");
    expect(await store.getState().enableEncryption(PASS)).toBe(true);
    expect(store.getState().convertTotal).toBe(2);
    await store.getState().syncNow("충돌");
    expect(store.getState().status?.encryption.convertLeft).toBe(1);
    expect(store.getState().convertTotal).toBe(2);
    await store.getState().syncNow("충돌");
    expect(store.getState().convertTotal).toBe(0);
  });
});
