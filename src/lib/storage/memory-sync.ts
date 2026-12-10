import { isValidDeviceName } from "./sync-name";
import {
  StorageError,
  type StorageErrorCode,
  type SyncDevice,
  type SyncProbe,
  type SyncProbeProblem,
  type SyncStatus,
} from "./types";

/**
 * 메모리 저장소의 폴더 동기화 흉내 (SYNC-01). 실제 원격 폴더 없이 같은 규칙을 따른다:
 * 이름 검사, 검사 결과에 따른 sync_* 오류, 연결하면 기기 목록에 이 기기가 들어간다.
 * id는 시드 순서대로 만들어 항상 같은 값이 나온다 (테스트·스토리용).
 */

export type MemorySyncOptions = {
  /** 연결하지 않았을 때 쓰는 기본 기기 이름 (컴퓨터 이름) */
  computerName?: string;
  /** 폴더 고르기 대화상자 결과 흉내. 없으면 문제없는 폴더. null이면 취소 */
  pickResult?: SyncProbe | null;
  /** 경로별 검사 결과 흉내. 문제가 있으면 그 문제를 돌려준다 */
  problemOf?: (path: string) => SyncProbeProblem | null;
  /** 원격 폴더에 이미 있는 다른 기기 (처음 연결하는 경로에 한 번 넣는다) */
  otherDevices?: { name: string; lastSeenAt: string | null }[];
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

export function createMemorySync(options: MemorySyncOptions = {}) {
  const computerName = options.computerName ?? "MacBook";
  let seq = 0;
  let local: {
    remotePath: string;
    workspaceId: string;
    deviceId: string;
    deviceName: string;
  } | null = null;
  /** 경로 → 그 원격 폴더의 기기들 (연결할 때마다 같은 목록을 본다) */
  const remotes = new Map<string, Map<string, { name: string; lastSeenAt: string | null }>>();

  const devicesOf = (): SyncDevice[] => {
    if (!local) return [];
    const list = remotes.get(local.remotePath);
    if (!list) return [];
    // 이 기기를 맨 앞에 둔다
    return [...list.entries()]
      .map(([deviceId, d]) => ({
        deviceId,
        name: deviceId === local!.deviceId ? local!.deviceName : d.name,
        lastSeenAt: d.lastSeenAt,
        current: deviceId === local!.deviceId,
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
  });

  const requireName = (name: string) => {
    if (!isValidDeviceName(name)) throw new StorageError("sync_bad_name", "invalid device name");
  };

  return {
    async syncStatus(): Promise<SyncStatus> {
      return status();
    },
    async syncPickRemote(): Promise<SyncProbe | null> {
      if (options.pickResult !== undefined) return options.pickResult;
      return { path: "/memory/Sync", ok: true, problem: null };
    },
    async syncConnect(remotePath: string, deviceName: string): Promise<SyncStatus> {
      requireName(deviceName);
      const problem = options.problemOf?.(remotePath) ?? null;
      if (problem)
        throw new StorageError(PROBLEM_CODE[problem], `sync folder unusable (${problem})`);
      if (!remotes.has(remotePath)) {
        const others = new Map<string, { name: string; lastSeenAt: string | null }>();
        for (const d of options.otherDevices ?? []) others.set(fakeId(seq++), d);
        remotes.set(remotePath, others);
      }
      const workspaceId = fakeId(seq++);
      const deviceId = fakeId(seq++);
      remotes.get(remotePath)!.set(deviceId, { name: deviceName, lastSeenAt: null });
      local = { remotePath, workspaceId, deviceId, deviceName };
      return status();
    },
    async syncRenameDevice(name: string): Promise<SyncStatus> {
      if (!local) throw new StorageError("sync_not_connected", "not connected to sync");
      requireName(name);
      local = { ...local, deviceName: name };
      remotes.get(local.remotePath)?.set(local.deviceId, { name, lastSeenAt: null });
      return status();
    },
    async syncDisconnect(): Promise<SyncStatus> {
      local = null;
      return status();
    },
  };
}
