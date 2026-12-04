import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { useMessages } from "@/lib/i18n";
import { parseLinkUrl } from "@/lib/links/parse-url";
import * as React from "react";

export type LinkInsertForm = "chip" | "card";

export type LinkInsertFormProps = {
  /** 입력 칸 기본값 (빈 줄이 아니면 부르는 쪽이 채운다) */
  initialUrl?: string;
  /** 기본 표시 형태 — 빈 줄이면 카드, 아니면 칩 */
  defaultForm?: LinkInsertForm;
  onInsert: (url: string, form: LinkInsertForm) => void;
  /** 아무것도 넣지 않고 닫는다 */
  onCancel: () => void;
};

/**
 * ED-LinkInsert — 슬래시 「외부 링크」의 URL 입력 팝오버 내용 (EDIT-40, §2.2).
 * 입력 칸 하나 + 「칩」「카드」 고르기. Enter로 넣고, URL이 아니면 「주소를 확인해 주세요」를 보이고 닫지 않는다.
 * 팝오버 자체(위치·열기)는 부르는 쪽이 OV-Popover로 감싼다.
 */
export function LinkInsertForm({
  initialUrl = "",
  defaultForm = "card",
  onInsert,
  onCancel,
}: LinkInsertFormProps) {
  const t = useMessages().editor.linkPreview.insert;
  const inputId = React.useId();
  const errorId = React.useId();
  const [url, setUrl] = React.useState(initialUrl);
  const [form, setForm] = React.useState<LinkInsertForm>(defaultForm);
  const [invalid, setInvalid] = React.useState(false);

  const submit = () => {
    const value = url.trim();
    if (!parseLinkUrl(value)) {
      setInvalid(true);
      return;
    }
    onInsert(value, form);
  };

  return (
    <div data-slot="link-insert" className="grid w-80 gap-3">
      <div className="grid gap-1.5">
        <label htmlFor={inputId} className="text-caption text-secondary">
          {t.url}
        </label>
        <Input
          id={inputId}
          autoFocus
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={t.placeholder}
          value={url}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => {
            setUrl(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        {invalid ? (
          <p id={errorId} role="alert" className="text-caption text-danger">
            {t.invalid}
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2">
        <Segmented<LinkInsertForm>
          label={t.form}
          value={form}
          onValueChange={setForm}
          options={[
            { value: "chip", label: t.chip },
            { value: "card", label: t.card },
          ]}
        />
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t.cancel}
          </Button>
          <Button size="sm" variant="primary" onClick={submit}>
            {t.insert}
          </Button>
        </div>
      </div>
    </div>
  );
}
