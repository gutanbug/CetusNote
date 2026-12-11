import type { ReactNode } from "react";
import { focusRing } from "@/components/ui/styles";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type ConflictCardKind = "block" | "deleteEdit" | "page";
export type ConflictCardChoice = "ours" | "theirs" | "both" | "custom";
export type ConflictCardPick = Exclude<ConflictCardChoice, "custom">;

export type ConflictCardProps = {
  /** 1부터 셈 (충돌 1/3) */
  index: number;
  total: number;
  /** block: 블록 충돌 · deleteEdit: 한쪽이 지운 블록 · page: 페이지 전체 (이 기기 / 원격 / 둘 다만) */
  kind: ConflictCardKind;
  /** 이 기기 쪽 내용. null이면 이 기기에서 지운 것 */
  ours: ReactNode | null;
  /** 원격 쪽 내용. null이면 원격에서 지운 것 */
  theirs: ReactNode | null;
  deviceNames: { ours: string; theirs: string };
  /** 고른 선택. 화면이 기본 선택(삭제-수정은 남기기)을 넣어 준다 */
  picked: ConflictCardChoice | null;
  onPick: (choice: ConflictCardPick) => void;
  /** 직접 고치기. page 충돌에서는 쓰지 않는다 */
  onEdit?: () => void;
  /** 키보드로 이 카드가 선택된 상태 (↑/↓) */
  focused?: boolean;
  className?: string;
};

/**
 * SY-ConflictCard — 블록 충돌 선택 카드 (sync.md §11.3·§11.4). 충돌 자리에 끼워 쓴다.
 * 순수 UI: 고른 값과 콜백만 받는다. 키 1/2/3/E는 화면이 처리하고, 버튼에 aria-keyshortcuts만 단다.
 */
function ConflictCard({
  index,
  total,
  kind,
  ours,
  theirs,
  deviceNames,
  picked,
  onPick,
  onEdit,
  focused,
  className,
}: ConflictCardProps) {
  const m = useMessages();
  const copy = m.page.conflictCard;
  const isPage = kind === "page";
  // 삭제-수정은 한쪽에 내용이 없으면 「둘 다」가 없다 (합칠 것이 없다)
  const bothAllowed = kind !== "deleteEdit" || (ours !== null && theirs !== null);

  const oursOn = picked === "ours" || picked === "both";
  const theirsOn = picked === "theirs" || picked === "both";

  const pickButton = (label: string, on: boolean, keys: string, choice: ConflictCardPick) => (
    <button
      key={choice}
      type="button"
      aria-pressed={on}
      aria-keyshortcuts={keys}
      onClick={() => onPick(choice)}
      className={cn(
        "min-h-6 shrink-0 rounded-pill border border-line-strong px-3 text-caption font-medium text-secondary hover:bg-hover force-hover:bg-hover",
        on && "border-accent bg-accent-soft text-accent",
        focusRing,
      )}
    >
      {label}
    </button>
  );

  const actions = isPage ? (
    <>
      {pickButton(copy.pickOurs, picked === "ours", "1", "ours")}
      {pickButton(copy.pickTheirs, picked === "theirs", "2", "theirs")}
      {pickButton(copy.pageBoth, picked === "both", "3", "both")}
    </>
  ) : (
    <>
      {pickButton(copy.pickOurs, picked === "ours", "1", "ours")}
      {pickButton(copy.pickTheirs, picked === "theirs", "2", "theirs")}
      {bothAllowed ? pickButton(copy.pickBoth, picked === "both", "3", "both") : null}
      <button
        type="button"
        aria-pressed={picked === "custom"}
        aria-keyshortcuts="E"
        onClick={onEdit}
        disabled={!onEdit}
        className={cn(
          "min-h-6 shrink-0 rounded-pill border border-line-strong px-3 text-caption font-medium text-secondary hover:bg-hover disabled:opacity-40 force-hover:bg-hover",
          picked === "custom" && "border-accent bg-accent-soft text-accent",
          focusRing,
        )}
      >
        {copy.edit}
      </button>
    </>
  );

  const row = (side: "ours" | "theirs", on: boolean, node: ReactNode | null) => (
    <div
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-md px-2 py-1",
        on && "bg-accent-soft",
        node === null && "text-tertiary italic",
      )}
    >
      <span className="pt-px text-caption text-tertiary">
        {side === "ours" ? copy.ours : copy.theirs}
      </span>
      <span className="min-w-0">
        {node === null ? (side === "ours" ? copy.oursDeleted : copy.theirsDeleted) : node}
      </span>
    </div>
  );

  return (
    <div
      role="group"
      aria-label={copy.label(index, total)}
      data-slot="sync-conflict-card"
      data-kind={kind}
      data-picked={picked ?? undefined}
      className={cn(
        "grid gap-2 rounded-lg border border-line bg-app px-4 py-3 text-caption text-primary",
        focused && "outline-2 outline-offset-2 outline-accent outline-solid",
        className,
      )}
    >
      <div className="flex items-center gap-2 text-caption font-medium text-tertiary">
        <span aria-hidden className="size-1.5 shrink-0 rounded-pill bg-yellow-fg" />
        <span>{isPage ? copy.pageTitle : copy.label(index, total)}</span>
        <span className="ml-auto font-normal text-tertiary">
          {deviceNames.ours} ↔ {deviceNames.theirs}
        </span>
      </div>

      {isPage ? <p className="text-caption text-tertiary">{copy.pageHint}</p> : null}

      {row("ours", oursOn, ours)}
      {row("theirs", theirsOn, theirs)}

      <div role="group" aria-label={copy.groupLabel} className="flex flex-wrap gap-2">
        {actions}
      </div>

      {isPage ? <p className="text-caption text-tertiary">{copy.pageBothHint}</p> : null}
    </div>
  );
}

export { ConflictCard };
