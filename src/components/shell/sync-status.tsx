import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { insetFocus } from "./parts";

export type SyncState = "synced" | "syncing" | "offline" | "conflict" | "held" | "locked" | "error";

export type SyncStatusProps = {
  state: SyncState;
  /** conflict(충돌 n)·held(보류 n)의 개수 */
  count?: number;
  /** 마지막 동기화 시각 (이미 읽기 좋게 포맷된 글) — 동기화됨일 때만 보인다 */
  lastSyncAt?: string;
  /** 누르면 설정 › 동기화를 연다. 주면 행이 버튼이 된다 */
  onClick?: () => void;
  className?: string;
};

const DOT: Record<SyncState, string> = {
  synced: "bg-green-fg",
  syncing: "bg-tertiary",
  offline: "bg-tertiary",
  conflict: "bg-yellow-fg",
  held: "bg-accent",
  locked: "bg-yellow-fg",
  error: "bg-danger",
};

/**
 * SY-SyncStatus — 폴더 동기화 상태 (sync.md §11.4). SH-SaveStatus와 같은 자리·모양.
 * 동기화됨·맞추는 중·충돌·보류·암호 필요는 조용히(role="status"), 오류는 바로(role="alert") 읽는다.
 */
function SyncStatus({ state, count = 0, lastSyncAt, onClick, className }: SyncStatusProps) {
  const m = useMessages();
  const label =
    state === "conflict"
      ? m.shell.syncStatus.conflict(count)
      : state === "held"
        ? m.shell.syncStatus.held(count)
        : m.shell.syncStatus[state];
  const body = (
    <>
      <span
        aria-hidden
        data-dot
        className={cn(
          "size-1.5 shrink-0 rounded-pill transition-colors duration-(--dur)",
          DOT[state],
        )}
      />
      <span className={cn("min-w-0 flex-1 truncate", state === "error" && "text-danger")}>
        {label}
      </span>
      {state === "synced" && lastSyncAt ? (
        <span className="min-w-0 shrink truncate text-tertiary">{lastSyncAt}</span>
      ) : null}
    </>
  );

  const shared = cn("flex w-full items-center gap-2 px-2 py-1 text-label text-tertiary", className);

  // 라이브 영역은 바깥 래퍼에 둔다 — 버튼 안의 role은 읽히지 않을 수 있다.
  // 역할이 바뀌면 새로 그려 오류가 곧바로 읽히게 한다
  const live = {
    key: state === "error" ? "alert" : "status",
    role: state === "error" ? "alert" : "status",
  } as const;

  if (onClick) {
    return (
      <div key={live.key} role={live.role} data-slot="sync-status" data-state={state}>
        <button
          type="button"
          onClick={onClick}
          className={cn(
            shared,
            "rounded-md text-left hover:bg-hover hover:text-secondary active:bg-active force-hover:bg-hover",
            insetFocus,
          )}
        >
          {body}
        </button>
      </div>
    );
  }
  return (
    <div
      key={live.key}
      role={live.role}
      data-slot="sync-status"
      data-state={state}
      className={shared}
    >
      {body}
    </div>
  );
}

export { SyncStatus };
