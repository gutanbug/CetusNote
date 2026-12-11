import { isValidDeviceName } from "./sync-name";
import {
  StorageError,
  type StorageErrorCode,
  type SyncDevice,
  type SyncFirstPlan,
  type SyncFirstResult,
  type SyncGcResult,
  type SyncNowResult,
  type SyncProbe,
  type SyncProbeProblem,
  type SyncRemoteWorkspace,
  type SyncStatus,
  ConflictResolveResult,
  ConflictSession,
} from "./types";

/**
 * 메모리 저장소의 폴더 동기화 흉내 (SYNC-01·SYNC-02). 실제 원격 폴더 없이 같은 규칙을 따른다:
 * 이름 검사, 검사 결과에 따른 sync_* 오류, 워크스페이스 목록과 합류, 연결하면 기기 목록에 이 기기가 들어간다.
 * 처음 맞추기는 개수로만 흉내 낸다(실제 파일은 쓰지 않는다). id는 순서대로 만들어 항상 같은 값이 나온다 (테스트·스토리용).
 */

export type MemoryRemoteWorkspace = {
  name: string;
  /** 암호화된 워크스페이스라면 그 암호 (테스트용 더미 값을 넣는다). 이름은 풀기 전에 안 보인다 */
  passphrase?: string;
  /** 이미 연결된 기기 (이름과 마지막 확인 시각) */
  devices: { name: string; lastSeenAt: string | null }[];
};

export type MemorySyncOptions = {
  /** 연결하지 않았을 때 쓰는 기본 기기 이름 (컴퓨터 이름) */
  computerName?: string;
  /** 폴더 고르기 대화상자 결과 흉내. 없으면 문제없는 폴더. null이면 취소 */
  pickResult?: SyncProbe | null;
  /** 경로별 검사 결과 흉내. 문제가 있으면 그 문제를 돌려준다 */
  problemOf?: (path: string) => SyncProbeProblem | null;
  /** 원격 폴더에 이미 있는 워크스페이스 (경로를 처음 볼 때 한 번 넣는다) */
  remoteWorkspaces?: MemoryRemoteWorkspace[];
  /** 키체인에 저장했는가 흉내 (SYNC-09). 기본은 저장하지 않는다(메모리 저장소는 키체인이 없다) */
  keychain?: boolean;
  /** 암호화 변환 대상 파일 수 흉내 (SYNC-09). 한 번 동기화할 때마다 1개씩 줄어든다. 기본 3 */
  convertPending?: number;
  /** 처음 맞추기 개수 흉내 (SYNC-02). 원격 페이지가 0이면 upload, 이 기기가 0이면 download, 아니면 merge */
  firstCounts?: { localPages: number; remotePages: number };
  /** 지금 동기화 결과 흉내 (SYNC-03). 없으면 할 일 없음 */
  nowResult?: Partial<SyncNowResult>;
};

/** 할 일이 없던 동기화 결과 */
export const EMPTY_NOW_RESULT: SyncNowResult = {
  downloaded: 0,
  uploaded: 0,
  deleted: 0,
  tombstonesUploaded: 0,
  conflictCopies: 0,
  merged: 0,
  conflicts: 0,
  templatesRemoved: 0,
  blocked: 0,
  held: 0,
  invalid: 0,
  assetsUploaded: 0,
  assetsDownloaded: 0,
  written: [],
  removed: [],
  metaChanged: false,
  remindersChanged: false,
  gc: null,
};

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** n번째 가짜 ULID (26자). 같은 순서면 같은 값 */
function fakeId(n: number): string {
  let out = "";
  for (let i = 0, v = n + 1; i < 26; i++, v = Math.floor(v / 32)) out = ALPHABET[v % 32] + out;
  return out;
}

const PROBLEM_CODE: Record<SyncProbeProblem, StorageErrorCode> = {
  not_dir: "sync_not_dir",
  symlink: "sync_symlink",
  not_writable: "sync_not_writable",
  inside_workspace: "sync_inside_workspace",
  bad_remote: "sync_bad_remote",
};

type MemDevice = { name: string; lastSeenAt: string | null };
type MemWorkspace = {
  workspaceId: string;
  name: string;
  createdAt: string | null;
  /** deviceId → 기기 */
  devices: Map<string, MemDevice>;
  /** 원격 암호. null이면 평문 (SYNC-09) */
  key: string | null;
  /** off: 평문 · on: 암호화됨(변환 중일 수 있다) · disabling: 끄는 중 */
  state: "off" | "on" | "disabling";
  /** 아직 바뀌지 않은 파일 수 (변환 진행률) */
  convertLeft: number;
};
/** 암호 최소 길이 (docs/product/sync.md §18, features/sync/encryption.ts와 같다) */
const MIN_PASSPHRASE = 10;

export function createMemorySync(options: MemorySyncOptions = {}) {
  const computerName = options.computerName ?? "MacBook";
  let seq = 0;
  const convertPending = options.convertPending ?? 3;
  let local: {
    remotePath: string;
    workspaceId: string;
    deviceId: string;
    deviceName: string;
    initialized: boolean;
    /** 이 실행에서 암호를 맞췄는가 (SYNC-09) */
    unlocked: boolean;
    lastSyncAt?: string | null;
    editing?: { pageId: string; at: string } | null;
  } | null = null;
  /** 경로 → 그 원격 폴더의 워크스페이스들 */
  const remotes = new Map<string, MemWorkspace[]>();

  const workspacesOf = (path: string): MemWorkspace[] => {
    let list = remotes.get(path);
    if (!list) {
      list = (options.remoteWorkspaces ?? []).map((w) => ({
        workspaceId: fakeId(seq++),
        name: w.name,
        createdAt: null,
        devices: new Map(
          w.devices.map((d) => [fakeId(seq++), { name: d.name, lastSeenAt: d.lastSeenAt }]),
        ),
        key: w.passphrase ?? null,
        state: w.passphrase === undefined ? "off" : "on",
        convertLeft: 0,
      }));
      remotes.set(path, list);
    }
    return list;
  };

  const localWorkspace = (): MemWorkspace | undefined =>
    local
      ? workspacesOf(local.remotePath).find((w) => w.workspaceId === local!.workspaceId)
      : undefined;

  const devicesOf = (): SyncDevice[] => {
    if (!local) return [];
    const ws = localWorkspace();
    if (!ws) return [];
    // 이 기기를 맨 앞에 둔다
    return [...ws.devices.entries()]
      .map(([deviceId, d]) => ({
        deviceId,
        name: deviceId === local!.deviceId ? local!.deviceName : d.name,
        lastSeenAt: d.lastSeenAt,
        current: deviceId === local!.deviceId,
        editing: deviceId === local!.deviceId ? (local!.editing?.pageId ?? null) : null,
        editingAt: deviceId === local!.deviceId ? (local!.editing?.at ?? null) : null,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  };

  const encryptionOf = (): SyncStatus["encryption"] => {
    const ws = local ? localWorkspace() : undefined;
    if (!local || !ws)
      return { state: "off", unlocked: false, convertLeft: 0, keychainSaved: false };
    return {
      state: ws.state,
      unlocked: local.unlocked,
      convertLeft: ws.convertLeft,
      keychainSaved: options.keychain ?? false,
    };
  };
  /** 암호화된 워크스페이스인데 이 기기에서 아직 풀지 않았다 */
  const isLocked = (): boolean => {
    const ws = local ? localWorkspace() : undefined;
    return !!local && !!ws && ws.key !== null && !local.unlocked;
  };
  /** 변환 한 번: 남은 파일을 줄이고, 다 끝나면 상태를 정리한다 */
  const convertStep = (ws: MemWorkspace) => {
    if (ws.convertLeft === 0) return;
    ws.convertLeft = Math.max(0, ws.convertLeft - 1);
    if (ws.convertLeft === 0 && ws.state === "disabling") {
      ws.state = "off";
      ws.key = null;
    }
  };

  const status = (): SyncStatus => ({
    connected: !!local,
    remotePath: local?.remotePath ?? null,
    workspaceId: local?.workspaceId ?? null,
    deviceId: local?.deviceId ?? null,
    deviceName: local?.deviceName ?? computerName,
    reachable: !!local,
    devices: devicesOf(),
    initialized: local?.initialized ?? false,
    lastSyncAt: local?.lastSyncAt ?? null,
    blocked: [],
    conflicts: [],
    conflictCounts: {},
    encryption: encryptionOf(),
  });

  const requireName = (name: string) => {
    if (!isValidDeviceName(name)) throw new StorageError("sync_bad_name", "invalid device name");
  };

  const requireLocal = () => {
    if (!local) throw new StorageError("sync_not_connected", "not connected to sync");
    return local;
  };
  const requireKey = () => {
    requireLocal();
    if (isLocked()) throw new StorageError("sync_key_required", "passphrase required");
  };
  const requirePassphrase = (passphrase: string) => {
    if ([...passphrase].length < MIN_PASSPHRASE)
      throw new StorageError("sync_passphrase_short", "passphrase too short");
  };

  const toRemote = (w: MemWorkspace): SyncRemoteWorkspace => ({
    workspaceId: w.workspaceId,
    // 암호화된 워크스페이스의 이름은 풀기 전에는 보이지 않는다 (§18)
    name: w.key !== null ? null : w.name,
    createdAt: w.createdAt,
    devices: [...w.devices.values()].map((d) => d.name),
  });

  const planOf = (): SyncFirstPlan => {
    const counts = options.firstCounts ?? { localPages: 0, remotePages: 0 };
    const mode =
      counts.remotePages === 0 ? "upload" : counts.localPages === 0 ? "download" : "merge";
    return { mode, ...counts };
  };

  return {
    async syncStatus(): Promise<SyncStatus> {
      return status();
    },
    async syncPickRemote(): Promise<SyncProbe | null> {
      if (options.pickResult !== undefined) return options.pickResult;
      const path = "/memory/Sync";
      return {
        path,
        ok: true,
        problem: null,
        workspaces: workspacesOf(path).map(toRemote),
      };
    },
    async syncConnect(
      remotePath: string,
      deviceName: string,
      workspaceId?: string | null,
      passphrase?: string | null,
    ): Promise<SyncStatus> {
      requireName(deviceName);
      const problem = options.problemOf?.(remotePath) ?? null;
      if (problem)
        throw new StorageError(PROBLEM_CODE[problem], `sync folder unusable (${problem})`);
      const list = workspacesOf(remotePath);
      let ws: MemWorkspace | undefined;
      let unlocked = false;
      if (workspaceId) {
        // 합류: 목록에 있는 워크스페이스만 받는다
        ws = list.find((w) => w.workspaceId === workspaceId);
        if (!ws) throw new StorageError("sync_bad_remote", "no such remote workspace");
        if (ws.key !== null) {
          // 암호화된 원격: 암호가 없으면 먼저 묻고, 틀리면 아무것도 쓰지 않는다
          if (!passphrase) throw new StorageError("sync_key_required", "passphrase required");
          if (passphrase !== ws.key) throw new StorageError("sync_key_wrong", "wrong passphrase");
          unlocked = true;
        }
      } else if (passphrase) {
        // 빈 원격을 암호화해서 시작한다 (처음부터 암호화, §18)
        requirePassphrase(passphrase);
        ws = {
          workspaceId: fakeId(seq++),
          name: "CetusNote",
          createdAt: null,
          devices: new Map(),
          key: passphrase,
          state: "on",
          convertLeft: 0,
        };
        list.push(ws);
        unlocked = true;
      } else {
        ws = {
          workspaceId: fakeId(seq++),
          name: "CetusNote",
          createdAt: null,
          devices: new Map(),
          key: null,
          state: "off",
          convertLeft: 0,
        };
        list.push(ws);
      }
      const deviceId = fakeId(seq++);
      ws.devices.set(deviceId, { name: deviceName, lastSeenAt: null });
      local = {
        remotePath,
        workspaceId: ws.workspaceId,
        deviceId,
        deviceName,
        initialized: false,
        unlocked,
      };
      return status();
    },
    async syncUnlock(passphrase: string): Promise<SyncStatus> {
      requireLocal();
      const ws = localWorkspace();
      if (!ws || ws.key === null) throw new StorageError("sync_not_encrypted", "not encrypted");
      if (passphrase !== ws.key) throw new StorageError("sync_key_wrong", "wrong passphrase");
      local = { ...local!, unlocked: true };
      return status();
    },
    async syncEncryptionEnable(passphrase: string): Promise<SyncStatus> {
      requireLocal();
      requirePassphrase(passphrase);
      const ws = localWorkspace()!;
      if (ws.key !== null) throw new StorageError("sync_already_encrypted", "already encrypted");
      ws.key = passphrase;
      ws.state = "on";
      ws.convertLeft = convertPending;
      local = { ...local!, unlocked: true };
      return status();
    },
    async syncEncryptionDisable(): Promise<SyncStatus> {
      requireKey();
      const ws = localWorkspace()!;
      if (ws.key === null) throw new StorageError("sync_not_encrypted", "not encrypted");
      ws.state = "disabling";
      ws.convertLeft = convertPending;
      return status();
    },
    async syncChangePassphrase(passphrase: string): Promise<SyncStatus> {
      requireKey();
      requirePassphrase(passphrase);
      const ws = localWorkspace()!;
      if (ws.key === null) throw new StorageError("sync_not_encrypted", "not encrypted");
      ws.key = passphrase;
      return status();
    },
    async syncFirstPlan(): Promise<SyncFirstPlan> {
      requireLocal();
      return planOf();
    },
    async syncFirstRun(): Promise<SyncFirstResult> {
      const current = requireLocal();
      const plan = planOf();
      const none: SyncFirstResult = {
        uploaded: 0,
        downloaded: 0,
        same: 0,
        conflictCopies: 0,
        templatesRemoved: 0,
        blocked: 0,
        invalid: 0,
        assetsUploaded: 0,
        assetsDownloaded: 0,
        backup: null,
        written: [],
        removed: [],
      };
      // 다시 실행해도 안전하다: 이미 맞춘 뒤에는 모두 같은 것으로 본다
      if (current.initialized) return { ...none, same: plan.localPages };
      local = { ...current, initialized: true };
      return {
        ...none,
        uploaded: plan.mode === "download" ? 0 : plan.localPages,
        downloaded: plan.mode === "upload" ? 0 : plan.remotePages,
        backup: plan.mode === "merge" ? "/memory/backup/before-first-sync.zip" : null,
      };
    },
    async syncNow(): Promise<SyncNowResult> {
      const current = requireLocal();
      if (!current.initialized)
        throw new StorageError("sync_not_initialized", "first sync is not done");
      requireKey();
      const ws = localWorkspace();
      if (ws) convertStep(ws);
      local = { ...current, lastSyncAt: new Date().toISOString() };
      return { ...EMPTY_NOW_RESULT, ...options.nowResult };
    },
    async syncGc(): Promise<SyncGcResult> {
      requireLocal();
      return { revs: 0, assets: 0, logs: 0 };
    },
    async syncRenameDevice(name: string): Promise<SyncStatus> {
      const current = requireLocal();
      requireName(name);
      local = { ...current, deviceName: name };
      localWorkspace()?.devices.set(current.deviceId, { name, lastSeenAt: null });
      return status();
    },
    async syncRemoveDevice(deviceId: string): Promise<SyncStatus> {
      const current = requireLocal();
      // 이 기기는 목록에서 뺄 수 없다 (화면에서도 버튼을 숨긴다)
      if (deviceId !== current.deviceId) localWorkspace()?.devices.delete(deviceId);
      return status();
    },
    async syncSetEditing(pageId: string | null): Promise<void> {
      if (!local?.initialized) return;
      local.editing = pageId ? { pageId, at: new Date().toISOString() } : null;
    },
    // 메모리 저장소에는 충돌이 생기지 않는다 (원격 쪽 병합은 Rust 사이클만 한다)
    async syncConflictOpen(): Promise<ConflictSession | null> {
      return null;
    },
    async syncConflictSavePicks(): Promise<void> {},
    async syncConflictResolve(): Promise<ConflictResolveResult> {
      return { resolved: true, session: null, localChanged: false, changed: [] };
    },
    async syncDisconnect(): Promise<SyncStatus> {
      local = null;
      return status();
    },
  };
}
