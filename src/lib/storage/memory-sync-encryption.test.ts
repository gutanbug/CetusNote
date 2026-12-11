import { describe, expect, it } from "vitest";
import { StorageError } from "./types";
import { createMemoryStorage } from "./memory";

// 테스트용 더미 암호 (실제 비밀 아님)
const PASS = "test-passphrase-1";
const WRONG = "test-passphrase-2";

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof StorageError ? e.code : "other";
  }
};

describe("메모리 저장소 암호화 흉내 (SYNC-09)", () => {
  it("암호화된 원격의 워크스페이스 이름은 풀기 전에 보이지 않는다", async () => {
    const s = createMemoryStorage({
      sync: { remoteWorkspaces: [{ name: "노트", passphrase: PASS, devices: [] }] },
    });
    const probe = await s.syncPickRemote();
    expect(probe?.workspaces[0]?.name).toBeNull();
  });

  it("암호 없이 암호화된 원격에 연결하면 sync_key_required, 틀리면 sync_key_wrong", async () => {
    const s = createMemoryStorage({
      sync: { remoteWorkspaces: [{ name: "노트", passphrase: PASS, devices: [] }] },
    });
    const id = (await s.syncPickRemote())!.workspaces[0]!.workspaceId;
    expect(await codeOf(s.syncConnect("/memory/Sync", "맥북", id))).toBe("sync_key_required");
    expect(await codeOf(s.syncConnect("/memory/Sync", "맥북", id, WRONG))).toBe("sync_key_wrong");
    const status = await s.syncConnect("/memory/Sync", "맥북", id, PASS);
    expect(status.encryption).toMatchObject({ state: "on", unlocked: true, keychainSaved: false });
  });

  it("키체인 옵션을 켜면 저장한 것으로 본다", async () => {
    const s = createMemoryStorage({
      sync: { keychain: true, remoteWorkspaces: [{ name: "노트", passphrase: PASS, devices: [] }] },
    });
    const id = (await s.syncPickRemote())!.workspaces[0]!.workspaceId;
    const status = await s.syncConnect("/memory/Sync", "맥북", id, PASS);
    expect(status.encryption.keychainSaved).toBe(true);
  });

  it("빈 원격을 암호화해서 만들면 처음부터 켜져 있고 풀린 상태다", async () => {
    const s = createMemoryStorage({ sync: {} });
    const status = await s.syncConnect("/memory/Sync", "맥북", null, PASS);
    expect(status.encryption).toMatchObject({ state: "on", unlocked: true, convertLeft: 0 });
  });

  it("켜기: 짧은 암호는 거부하고, 이미 켜져 있으면 sync_already_encrypted", async () => {
    const s = createMemoryStorage({ sync: {} });
    await s.syncConnect("/memory/Sync", "맥북", null);
    expect(await codeOf(s.syncEncryptionEnable("short"))).toBe("sync_passphrase_short");
    const on = await s.syncEncryptionEnable(PASS);
    expect(on.encryption).toMatchObject({ state: "on", unlocked: true, convertLeft: 3 });
    expect(await codeOf(s.syncEncryptionEnable(PASS))).toBe("sync_already_encrypted");
  });

  it("변환 대상 파일 수는 동기화마다 줄고, 끄기는 0이 되면 평문으로 돌아간다", async () => {
    const s = createMemoryStorage({ sync: { convertPending: 2 } });
    await s.syncConnect("/memory/Sync", "맥북", null);
    await s.syncFirstRun({ maxSchema: 1, conflictSuffix: "충돌" });
    await s.syncEncryptionEnable(PASS);
    expect((await s.syncNow({ maxSchema: 1, conflictSuffix: "충돌" })).conflictCopies).toBe(0);
    expect((await s.syncStatus()).encryption.convertLeft).toBe(1);
    await s.syncNow({ maxSchema: 1, conflictSuffix: "충돌" });
    expect((await s.syncStatus()).encryption.convertLeft).toBe(0);

    const off = await s.syncEncryptionDisable();
    expect(off.encryption).toMatchObject({ state: "disabling", convertLeft: 2 });
    await s.syncNow({ maxSchema: 1, conflictSuffix: "충돌" });
    await s.syncNow({ maxSchema: 1, conflictSuffix: "충돌" });
    const done = await s.syncStatus();
    expect(done.encryption).toMatchObject({ state: "off", convertLeft: 0 });
  });

  it("암호 없이 연결하면 sync_key_required, 연결하지 않은 상태의 동작은 sync_not_connected", async () => {
    const s = createMemoryStorage({
      sync: { remoteWorkspaces: [{ name: "노트", passphrase: PASS, devices: [] }] },
    });
    const id = (await s.syncPickRemote())!.workspaces[0]!.workspaceId;
    expect(await codeOf(s.syncConnect("/memory/Sync", "맥북", id))).toBe("sync_key_required");
    expect(await codeOf(s.syncEncryptionDisable())).toBe("sync_not_connected");
    expect(await codeOf(s.syncUnlock(PASS))).toBe("sync_not_connected");
  });

  it("연결한 뒤 풀기: 틀린 암호는 sync_key_wrong, 맞는 암호는 풀린 상태", async () => {
    const s = createMemoryStorage({
      sync: { remoteWorkspaces: [{ name: "노트", passphrase: PASS, devices: [] }] },
    });
    const id = (await s.syncPickRemote())!.workspaces[0]!.workspaceId;
    await s.syncConnect("/memory/Sync", "맥북", id, PASS);
    expect(await codeOf(s.syncUnlock(WRONG))).toBe("sync_key_wrong");
    expect((await s.syncUnlock(PASS)).encryption.unlocked).toBe(true);
  });

  it("암호 바꾸기는 풀린 기기에서 새 암호로 바꾼다", async () => {
    const s = createMemoryStorage({ sync: {} });
    await s.syncConnect("/memory/Sync", "맥북", null, PASS);
    expect(await codeOf(s.syncChangePassphrase("short"))).toBe("sync_passphrase_short");
    await s.syncChangePassphrase("test-passphrase-3");
    await s.syncDisconnect();
    const id = (await s.syncPickRemote())!.workspaces[0]!.workspaceId;
    expect(await codeOf(s.syncConnect("/memory/Sync", "맥북", id, PASS))).toBe("sync_key_wrong");
    expect(
      (await s.syncConnect("/memory/Sync", "맥북", id, "test-passphrase-3")).encryption.unlocked,
    ).toBe(true);
  });
});
