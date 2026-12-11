import { IconButton } from "@/components/ui/icon-button";
import { focusRing } from "@/components/ui/styles";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CirclePause, Pencil, TriangleAlert, X } from "lucide-react";

export type SyncBannerKind = "recent-edit" | "held" | "conflict";

export type SyncBannerProps = {
  kind: SyncBannerKind;
  /** recent-edit에서 보이는 기기 이름. 없으면 "다른 기기" */
  deviceName?: string;
  /** conflict에서 보이는 충돌 곳 수. 모르면 주지 않는다(수 없는 문구로 보인다) */
  count?: number;
  /** 행동 버튼(보류: 업데이트 확인 · 충돌: 해결하기). 없으면 버튼을 그리지 않는다 */
  onAction?: () => void;
  /** 닫기(X). 없으면 닫기 버튼을 그리지 않는다 */
  onDismiss?: () => void;
  className?: string;
};

/**
 * SY-ConflictBanner — 페이지 상단의 한 줄 동기화 안내 (sync.md §6.3·§6.5·§11.4).
 * 막지 않는 힌트다. 최근 편집은 조용히 알리고, 보류·충돌은 행동 버튼을 붙인다.
 */
function SyncBanner({
  kind,
  deviceName,
  count,
  onAction,
  onDismiss,
  className,
}: SyncBannerProps) {
  const m = useMessages();
  const copy = m.page.syncBanner;

  const icon =
    kind === "recent-edit" ? (
      <Pencil aria-hidden strokeWidth={1.5} className="size-4 text-tertiary" />
    ) : kind === "held" ? (
      <CirclePause aria-hidden strokeWidth={1.5} className="size-4 text-tertiary" />
    ) : (
      <TriangleAlert aria-hidden strokeWidth={1.5} className="size-4 text-yellow-fg" />
    );

  const text =
    kind === "recent-edit"
      ? copy.recentEdit(deviceName ?? copy.otherDevice)
      : kind === "held"
        ? copy.held
        : count === undefined
          ? copy.conflictAny
          : copy.conflict(count);

  const actionLabel =
    kind === "held" ? copy.heldAction : kind === "conflict" ? copy.conflictAction : null;

  return (
    <div
      role="status"
      aria-label={copy.label}
      data-slot="sync-banner"
      data-kind={kind}
      className={cn(
        "flex min-h-8 items-center gap-2 border-b border-line bg-subtle px-6 py-1 text-caption text-secondary",
        className,
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {onAction && actionLabel ? (
        <button
          type="button"
          onClick={onAction}
          className={cn(
            "min-h-6 shrink-0 rounded-pill px-2 font-medium text-accent hover:bg-hover force-hover:bg-hover",
            focusRing,
          )}
        >
          {actionLabel}
        </button>
      ) : null}
      {onDismiss ? (
        <IconButton label={copy.dismiss} size="sm" onClick={onDismiss}>
          <X strokeWidth={1.5} />
        </IconButton>
      ) : null}
    </div>
  );
}

export { SyncBanner };
