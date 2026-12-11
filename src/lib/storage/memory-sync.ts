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
};

export function createMemorySync(options: MemorySyncOptions = {}) {
  const computerName = options.computerName ?? "MacBook";
  let seq = 0;
  let local: {
    remotePath: string;
    workspaceId: string;
    deviceId: string;
    deviceName: string;
    initialized: boolean;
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
    encryption: { state: "off", unlocked: false, convertLeft: 0, keychainSaved: false },
  });

  const requireName = (name: string) => {
    if (!isValidDeviceName(name)) throw new StorageError("sync_bad_name", "invalid device name");
  };

  const requireLocal = () => {
    if (!local) throw new StorageError("sync_not_connected", "not connected to sync");
    return local;
  };

  const toRemote = (w: MemWorkspace): SyncRemoteWorkspace => ({
    workspaceId: w.workspaceId,
    name: w.name,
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
    ): Promise<SyncStatus> {
      requireName(deviceName);
      const problem = options.problemOf?.(remotePath) ?? null;
      if (problem)
        throw new StorageError(PROBLEM_CODE[problem], `sync folder unusable (${problem})`);
      const list = workspacesOf(remotePath);
      let ws: MemWorkspace | undefined;
      if (workspaceId) {
        // 합류: 목록에 있는 워크스페이스만 받는다
        ws = list.find((w) => w.workspaceId === workspaceId);
        if (!ws) throw new StorageError("sync_bad_remote", "no such remote workspace");
      } else {
        ws = {
          workspaceId: fakeId(seq++),
          name: "CetusNote",
          createdAt: null,
          devices: new Map(),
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
      };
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
