import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type EmbedProvider, providerInfo, resolveEmbed } from "@/lib/embeds/providers";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import * as React from "react";

export type EmbedInsertPayload = { url: string; provider: EmbedProvider };

export type EmbedInsertProps = {
  onInsert: (payload: EmbedInsertPayload) => void;
  onCancel?: () => void;
  /** 처음 칸에 채울 글자 (주소 또는 iframe 코드) */
  initialValue?: string;
  className?: string;
};

/**
 * ED-EmbedInsert — 임베드 넣기 (EDIT-46, embeds.md §3.3). 슬래시 「임베드」의 주소 입력.
 * 입력 칸 하나에 주소나 iframe 코드를 넣는다. 알아본 서비스 이름은 칸 아래에 바로 보인다.
 * 거부한 주소의 오류는 넣기를 누른 뒤에만 보이고, 글자를 고치면 사라진다.
 * Enter로 넣고(한글 조합 중에는 무시) Esc로 취소한다.
 */
export function EmbedInsert({
  onInsert,
  onCancel,
  initialValue = "",
  className,
}: EmbedInsertProps) {
  const t = useMessages().editor.embed;
  const inputId = React.useId();
  const msgId = React.useId();
  const errId = React.useId();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [value, setValue] = React.useState(initialValue);
  const [rejected, setRejected] = React.useState(false);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const trimmed = value.trim();
  const preview = trimmed ? resolveEmbed(trimmed) : null;
  const recognised = preview?.ok ? preview : null;

  const submit = () => {
    const r = resolveEmbed(value);
    if (!r.ok) {
      setRejected(true);
      return;
    }
    setRejected(false);
    onInsert({ url: r.url, provider: r.provider });
  };

  // 안내(status)와 오류(alert)는 항상 마운트된 두 요소로 나눈다. 빈 요소를 바꿔 끼우면 낭독되지 않는다
  let message: string | null = null;
  if (recognised) {
    message = recognised.known ? t.recognised(providerInfo(recognised.provider).name) : t.webNotice;
  }

  return (
    <form
      data-slot="embed-insert"
      className={cn(
        "grid w-lg max-w-full gap-2 rounded-lg border border-line bg-elevated p-3",
        className,
      )}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={inputId} className="text-label text-tertiary">
        {t.inputLabel}
      </label>
      <Input
        id={inputId}
        ref={inputRef}
        value={value}
        placeholder={t.inputPlaceholder}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={rejected || undefined}
        aria-describedby={rejected ? errId : message ? msgId : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setRejected(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel?.();
          }
        }}
      />
      <div className="grid min-h-5 text-label">
        <p
          id={msgId}
          role="status"
          data-slot="embed-insert-message"
          data-state={
            rejected ? "rejected" : recognised ? (recognised.known ? "known" : "web") : "empty"
          }
          className="text-tertiary"
        >
          {message}
        </p>
        <p id={errId} role="alert" data-slot="embed-insert-error" className="text-danger">
          {rejected ? t.rejected : null}
        </p>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => onCancel?.()}>
          {t.cancel}
        </Button>
        <Button type="submit" size="sm">
          {t.insert}
        </Button>
      </div>
    </form>
  );
}
