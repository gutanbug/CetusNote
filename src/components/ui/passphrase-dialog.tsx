import * as React from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { validatePassphrase } from "@/features/sync/encryption";
import { useMessages } from "@/lib/i18n";

export type PassphraseDialogProps = {
  /** set: 처음 정하기(암호 + 확인 + 경고 체크) · unlock: 입력 한 칸 · change: 새 암호 + 확인 (이전 암호는 묻지 않는다) */
  variant: "set" | "unlock" | "change";
  open: boolean;
  /** 호출하는 쪽이 채운 오류 문구 (예: 「암호가 맞지 않아요」). 있으면 암호 칸에 표시한다 */
  error?: string;
  /** 제출 처리 중 (버튼을 로딩으로 두고 다시 제출하지 못하게 한다) */
  busy?: boolean;
  /** 조건을 통과한 암호로 제출했을 때 (Enter 또는 버튼) */
  onSubmit: (passphrase: string) => void;
  /** Esc, 취소, × 로 닫을 때 */
  onCancel: () => void;
};

/**
 * SY-PassphraseDialog — 암호 정하기 · 입력 · 바꾸기 대화상자 (SYNC-09, docs/product/sync.md §18).
 * 검사 규칙은 features/sync/encryption.ts(validatePassphrase)에 있다. 암호는 이 컴포넌트 밖으로 저장하지 않는다.
 */
function PassphraseDialog({
  variant,
  open,
  error,
  busy = false,
  onSubmit,
  onCancel,
}: PassphraseDialogProps) {
  const m = useMessages();
  const t = m.page.passphraseDialog;
  const titles = { set: t.setTitle, unlock: t.unlockTitle, change: t.changeTitle } as const;
  const descs = { set: t.setDesc, unlock: t.unlockDesc, change: t.changeDesc } as const;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{titles[variant]}</DialogTitle>
          <DialogDescription>{descs[variant]}</DialogDescription>
        </DialogHeader>
        {/* 안의 폼은 열릴 때마다 새로 마운트되므로 입력값이 이전 열림에서 남지 않는다 */}
        <PassphraseForm
          variant={variant}
          error={error}
          busy={busy}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      </DialogContent>
    </Dialog>
  );
}

type FormProps = Pick<
  PassphraseDialogProps,
  "variant" | "error" | "busy" | "onSubmit" | "onCancel"
>;

function PassphraseForm({ variant, error, busy = false, onSubmit, onCancel }: FormProps) {
  const m = useMessages();
  const t = m.page.passphraseDialog;
  const id = React.useId();
  const passId = `${id}-pass`;
  const confirmId = `${id}-confirm`;
  const agreeId = `${id}-agree`;
  const passHintId = `${id}-pass-hint`;
  const agreeHintId = `${id}-agree-hint`;
  const confirmHintId = `${id}-confirm-hint`;

  const [pass, setPass] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [understood, setUnderstood] = React.useState(false);

  const needsConfirm = variant !== "unlock";
  const verdict = needsConfirm ? validatePassphrase(pass, confirm) : null;
  const canSubmit =
    !busy &&
    (variant === "unlock"
      ? pass.length > 0
      : verdict === null && (variant !== "set" || understood));

  const submit = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (canSubmit) onSubmit(pass);
  };

  const submitLabel = { set: t.submitSet, unlock: t.submitUnlock, change: t.submitChange }[variant];

  // 짧은 암호는 입력 중에 바로 알려 준다. 두 번째 칸은 값이 있을 때만 일치를 본다.
  const tooShort = needsConfirm && verdict === "short" && pass.length > 0;
  const mismatch = needsConfirm && verdict === "mismatch" && confirm.length > 0;

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <div className="flex flex-col gap-2">
        <label htmlFor={passId} className="text-caption text-secondary">
          {t.passphrase}
        </label>
        {/* 열리면 이 칸에 포커스 (autoFocus는 Radix 포커스 가두기가 존중한다) */}
        <Input
          id={passId}
          name="passphrase"
          type="password"
          autoFocus
          autoComplete={needsConfirm ? "new-password" : "current-password"}
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          aria-invalid={Boolean(error) || tooShort || undefined}
          aria-describedby={error || tooShort ? passHintId : undefined}
          disabled={busy}
        />
        {error ? (
          <p id={passHintId} role="alert" className="text-caption text-danger">
            {error}
          </p>
        ) : tooShort ? (
          <p id={passHintId} className="text-caption text-secondary">
            {t.tooShort}
          </p>
        ) : null}
      </div>

      {needsConfirm ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={confirmId} className="text-caption text-secondary">
            {t.confirm}
          </label>
          <Input
            id={confirmId}
            name="passphrase-confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={mismatch || undefined}
            aria-describedby={mismatch ? confirmHintId : undefined}
            disabled={busy}
          />
          {mismatch ? (
            <p id={confirmHintId} className="text-caption text-danger">
              {t.mismatch}
            </p>
          ) : null}
        </div>
      ) : null}

      {variant === "set" ? (
        <div className="flex flex-col gap-3">
          <p className="rounded-md border border-line px-3 py-2 text-ui font-medium text-primary">
            {t.warning}
          </p>
          <label htmlFor={agreeId} className="flex items-center gap-2 text-ui text-primary">
            <Checkbox
              id={agreeId}
              checked={understood}
              onCheckedChange={(next) => setUnderstood(next === true)}
              disabled={busy}
            />
            {t.understood}
          </label>
          {verdict === null && !understood ? (
            <p id={agreeHintId} className="text-caption text-secondary">
              {t.agreeHint}
            </p>
          ) : null}
        </div>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.settings.common.cancel}
        </Button>
        <Button
          type="submit"
          disabled={!canSubmit}
          loading={busy}
          aria-describedby={
            variant === "set" && verdict === null && !understood ? agreeHintId : undefined
          }
        >
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

export { PassphraseDialog };
