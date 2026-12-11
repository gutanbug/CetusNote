import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type DeviceRowProps = {
  /** 기기 이름 */
  name: string;
  /** 이 기기인가. 이 기기는 목록에서 뺄 수 없다 (버튼을 그리지 않는다) */
  current: boolean;
  /** 마지막으로 본 시각 문구 (호출하는 쪽에서 이미 맞춘 문구. 한 번도 못 봤으면 그 문구) */
  lastSeenLabel: string;
  /** 오래 쓰지 않음 배지 (isInactive 결과) */
  inactive: boolean;
  /** 확인 창에서 「제거」를 눌렀을 때 */
  onRemove: () => void;
  /** 제거하는 중 (버튼을 로딩으로 두고 다시 누르지 못하게 한다) */
  removing?: boolean;
  className?: string;
};

/**
 * SY-DeviceRow — 설정 › 동기화 기기 목록의 한 행 (SYNC-08, docs/product/sync.md).
 * 제거는 확인 창을 거친다. 이 기기가 올린 내용은 제거해도 남는다.
 */
function DeviceRow({
  name,
  current,
  lastSeenLabel,
  inactive,
  onRemove,
  removing = false,
  className,
}: DeviceRowProps) {
  const m = useMessages();
  const t = m.page.deviceRow;
  const [confirming, setConfirming] = React.useState(false);

  const confirm = () => {
    setConfirming(false);
    onRemove();
  };

  return (
    <li
      className={cn(
        "flex items-baseline justify-between gap-4 border-b border-line py-2 last:border-b-0",
        className,
      )}
    >
      <span className="flex min-w-16 items-baseline gap-2">
        <span className="min-w-0 truncate text-ui text-primary">{name}</span>
        {current ? (
          <span className="shrink-0 text-caption text-tertiary">{m.settings.sync.thisDevice}</span>
        ) : null}
        {inactive ? (
          <span className="shrink-0 rounded-pill bg-hover px-2 text-caption text-secondary">
            {t.inactive}
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-baseline gap-3">
        <span className="min-w-0 truncate text-caption text-secondary tabular-nums">
          {lastSeenLabel}
        </span>
        {!current ? (
          <Dialog open={confirming} onOpenChange={setConfirming}>
            {/* 트리거로 열어야 닫을 때 포커스가 이 버튼으로 돌아온다 */}
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                loading={removing}
                disabled={removing}
                aria-label={t.removeLabel(name)}
                className="shrink-0"
              >
                {t.remove}
              </Button>
            </DialogTrigger>
            <DialogContent size="sm">
              <DialogHeader>
                <DialogTitle>{t.removeTitle(name)}</DialogTitle>
                <DialogDescription>{t.removeDesc}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                  {m.settings.common.cancel}
                </Button>
                <Button type="button" variant="danger" onClick={confirm}>
                  {t.removeSubmit}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        ) : null}
      </span>
    </li>
  );
}

export { DeviceRow };
