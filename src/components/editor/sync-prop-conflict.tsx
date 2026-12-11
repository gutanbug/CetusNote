import { useId, type ReactNode } from "react";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type PropConflictSide = "ours" | "theirs";

export type PropConflictProps = {
  /** 속성 이름 (예: 상태) */
  label: string;
  ours: ReactNode;
  theirs: ReactNode;
  deviceNames: { ours: string; theirs: string };
  picked: PropConflictSide | null;
  onPick: (side: PropConflictSide) => void;
  /** 키보드로 이 행이 선택된 상태 */
  focused?: boolean;
  className?: string;
};

/**
 * SY-PropConflict — 속성 하나의 충돌 행: 이름 + 이 기기 / 원격 라디오 (sync.md §11.3).
 * 네이티브 라디오를 써서 화살표 키 이동을 브라우저에 맡긴다.
 */
function PropConflict({
  label,
  ours,
  theirs,
  deviceNames,
  picked,
  onPick,
  focused,
  className,
}: PropConflictProps) {
  const m = useMessages();
  const copy = m.page.propConflict;
  const name = useId();

  const option = (side: PropConflictSide, value: ReactNode, device: string) => {
    const checked = picked === side;
    return (
      <label className="inline-flex cursor-pointer items-center gap-2">
        <input
          type="radio"
          name={name}
          value={side}
          checked={checked}
          onChange={() => onPick(side)}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className={cn(
            "grid size-3.5 shrink-0 place-items-center rounded-pill border bg-app",
            checked ? "border-accent" : "border-line-strong",
            "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-focus-visible:outline-solid",
          )}
        >
          {checked ? <span className="size-1.5 rounded-pill bg-accent" /> : null}
        </span>
        <span className="text-primary">{value}</span>
        <span className="text-caption text-tertiary">— {device}</span>
      </label>
    );
  };

  return (
    <div
      role="radiogroup"
      aria-label={`${label} · ${copy.groupLabel}`}
      data-slot="sync-prop-conflict"
      data-picked={picked ?? undefined}
      className={cn(
        "flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-line bg-app px-3 py-2 text-caption text-primary",
        focused && "outline-2 outline-offset-2 outline-accent outline-solid",
        className,
      )}
    >
      <span className="mr-2 font-medium text-secondary">{label}</span>
      {option("ours", ours, deviceNames.ours)}
      {option("theirs", theirs, deviceNames.theirs)}
    </div>
  );
}

export { PropConflict };
