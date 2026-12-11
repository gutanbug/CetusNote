import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Lock, LockOpen } from "lucide-react";

export type EncryptionSectionProps = {
  /** off: 암호화 꺼짐 · on: 켜짐(또는 변환 중) · disabling: 끄는 중 */
  state: "off" | "on" | "disabling";
  /** 이 기기에 데이터 키가 있는가 (on일 때만 의미가 있다). false면 암호 입력을 먼저 요구한다 */
  unlocked: boolean;
  /** 아직 변환할 파일 수 (남은 수). 주어지면 진행률을 그린다 */
  convertLeft?: number;
  /** 변환 대상 전체 파일 수. 진행률 = (전체 − 남은 수) / 전체 */
  convertTotal?: number;
  /** 켜기·끄기·암호 바꾸기 등이 처리되는 중 (버튼을 로딩으로 두고 다시 누르지 못하게 한다) */
  busy?: boolean;
  onEnable: () => void;
  onDisable: () => void;
  onChangePassphrase: () => void;
  onUnlock: () => void;
  className?: string;
};

/**
 * SY-EncryptionSection — 설정 › 동기화 안의 암호화 영역 (SYNC-09, docs/product/sync.md §18).
 * 상태 문구·변환 진행률·버튼만 그린다. 암호 입력은 SY-PassphraseDialog가 맡는다(호출하는 쪽이 연다).
 */
function EncryptionSection({
  state,
  unlocked,
  convertLeft,
  convertTotal,
  busy = false,
  onEnable,
  onDisable,
  onChangePassphrase,
  onUnlock,
  className,
}: EncryptionSectionProps) {
  const m = useMessages();
  const t = m.page.encryptionSection;

  const total = convertTotal ?? 0;
  const left = convertLeft ?? 0;
  const done = Math.max(0, total - left);
  const hasProgress = convertLeft !== undefined && total > 0;
  const percent = hasProgress ? (done / total) * 100 : 0;

  const locked = state === "on" && !unlocked;
  const converting = state === "on" && unlocked && convertLeft !== undefined && left > 0;
  const disabling = state === "disabling";

  const busyAll = busy || converting || disabling;
  const showOn = state === "on" && unlocked && !converting;

  return (
    <section
      aria-labelledby="encryption-section-title"
      className={cn("flex flex-col gap-2 border-b border-line py-4", className)}
    >
      <header className="flex items-baseline justify-between gap-4">
        <h3 id="encryption-section-title" className="text-ui font-medium text-primary">
          {t.title}
        </h3>
        {showOn ? (
          <span className="flex items-center gap-1 text-caption text-secondary">
            <Lock strokeWidth={1.5} className="size-4" aria-hidden />
            {t.onStatus}
          </span>
        ) : null}
      </header>

      {state === "off" ? <p className="text-caption text-secondary">{t.offDesc}</p> : null}
      {locked ? (
        <p className="flex items-center gap-1 text-caption text-secondary">
          <LockOpen strokeWidth={1.5} className="size-4" aria-hidden />
          {t.lockedStatus}
        </p>
      ) : null}
      {disabling ? <p className="text-caption text-secondary">{t.disablingStatus}</p> : null}
      {converting ? (
        <p className="text-caption text-secondary tabular-nums" aria-live="polite">
          {t.convertEnable(done, total)}
        </p>
      ) : null}
      {disabling && hasProgress ? (
        <p className="text-caption text-secondary tabular-nums" aria-live="polite">
          {t.convertDisable(done, total)}
        </p>
      ) : null}
      {hasProgress && (converting || disabling) ? (
        <Progress aria-label={t.progressLabel} value={percent} className="mt-1" />
      ) : null}

      <p className="text-caption text-tertiary">{t.note}</p>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {state === "off" ? (
          <Button size="sm" loading={busy} disabled={busy} onClick={onEnable}>
            {t.enable}
          </Button>
        ) : null}
        {locked ? (
          <Button size="sm" loading={busy} disabled={busy} onClick={onUnlock}>
            {t.unlock}
          </Button>
        ) : null}
        {state === "on" && unlocked ? (
          <>
            <Button variant="secondary" size="sm" disabled={busyAll} onClick={onChangePassphrase}>
              {t.changePassphrase}
            </Button>
            <Button variant="ghost" size="sm" disabled={busyAll} onClick={onDisable}>
              {t.disable}
            </Button>
          </>
        ) : null}
      </div>
    </section>
  );
}

export { EncryptionSection };
