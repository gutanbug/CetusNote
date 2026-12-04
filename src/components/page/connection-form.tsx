import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/lib/i18n";
import {
  type ConnectionInput,
  type ConnectionKind,
  TOKEN_HELP_URL,
  type VerifyReason,
} from "@/lib/links/connections";
import { cn } from "@/lib/utils";
import { CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import * as React from "react";

/** 「연결 확인」 상태 — 저장은 verified일 때만 켜진다 */
export type VerifyState =
  | { status: "idle" }
  | { status: "verifying" }
  | { status: "verified"; account: string }
  | { status: "failed"; reason: VerifyReason };

export type ConnectionFormProps = {
  kind: ConnectionKind;
  mode?: "create" | "edit";
  /** 수정일 때 채워 둔 값 (토큰은 다시 보여 주지 않는다) */
  initial?: { id?: string; site?: string; email?: string };
  verify: VerifyState;
  /** 저장하지 않고 서비스에 "나는 누구인가"를 묻는다 */
  onVerify: (input: ConnectionInput) => void;
  onSave: (input: ConnectionInput) => void;
  onCancel: () => void;
  /** 「토큰 만드는 곳」 — 외부 브라우저로 여는 것은 부르는 쪽이 한다 */
  onOpenHelp: (url: string) => void;
  className?: string;
};

/**
 * PG-ConnectionForm — 연결 추가 · 수정 폼 (SET-08, external-links §5.2).
 * Atlassian은 사이트 · 이메일 · API 토큰, GitHub는 토큰만. 토큰 칸은 password.
 * 「연결 확인」을 성공해야 「저장」이 켜진다. 확인한 뒤 입력을 바꾸면 다시 확인해야 한다.
 * 수정할 때 토큰이 비면 저장된 토큰을 그대로 쓴다.
 */
export function ConnectionForm({
  kind,
  mode = "create",
  initial,
  verify,
  onVerify,
  onSave,
  onCancel,
  onOpenHelp,
  className,
}: ConnectionFormProps) {
  const titleId = React.useId();
  const t = useMessages().page.connection;
  const ids = {
    site: React.useId(),
    email: React.useId(),
    token: React.useId(),
  };
  const [site, setSite] = React.useState(initial?.site ?? "");
  const [email, setEmail] = React.useState(initial?.email ?? "");
  const [token, setToken] = React.useState("");
  /** 마지막으로 확인한 입력 (이후 입력이 바뀌면 확인이 풀린 것으로 본다) */
  const [checkedSig, setCheckedSig] = React.useState<string | null>(null);

  const isAtlassian = kind === "atlassian";
  const sig = JSON.stringify([site.trim(), email.trim(), token]);
  const verified = verify.status === "verified" && checkedSig === sig;
  const verifying = verify.status === "verifying";
  const tokenRequired = mode === "create";
  const canVerify =
    !verifying && (!isAtlassian || site.trim() !== "") && (!tokenRequired || token !== "");

  const buildInput = (): ConnectionInput => ({
    id: initial?.id,
    kind,
    site: isAtlassian ? site.trim() || undefined : undefined,
    email: isAtlassian ? email.trim() || undefined : undefined,
    // 빈 토큰 = 그대로 둠 (수정 때)
    token: token || undefined,
  });

  const title =
    mode === "edit"
      ? t.editTitle(kind === "github" ? t.kind.github : t.kind.atlassian)
      : t.addTitle(kind === "github" ? t.kind.github : t.kind.atlassian);

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-slot="connection-form"
      data-kind={kind}
      className={cn("grid gap-4", className)}
    >
      <h3 id={titleId} className="text-ui font-medium text-primary">
        {title}
      </h3>

      <div className="grid gap-3">
        {isAtlassian ? (
          <>
            <Field id={ids.site} label={t.siteLabel}>
              <Input
                id={ids.site}
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://acme.atlassian.net"
                value={site}
                onChange={(e) => setSite(e.target.value)}
              />
            </Field>
            <Field id={ids.email} label={t.emailLabel}>
              <Input
                id={ids.email}
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
          </>
        ) : null}
        <Field id={ids.token} label={isAtlassian ? t.atlassianTokenLabel : t.githubTokenLabel}>
          <Input
            id={ids.token}
            type="password"
            autoComplete="off"
            placeholder={mode === "edit" ? t.tokenEditHint : undefined}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Field>
        <div>
          <Button size="sm" variant="ghost" onClick={() => onOpenHelp(TOKEN_HELP_URL[kind])}>
            {t.tokenHelp}
          </Button>
        </div>
      </div>

      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={!canVerify}
            aria-busy={verifying || undefined}
            onClick={() => {
              setCheckedSig(sig);
              onVerify(buildInput());
            }}
          >
            {t.verify}
          </Button>
          <VerifyStatus verify={verify} verified={verified} />
        </div>
        {!verified ? <p className="text-caption text-tertiary">{t.saveNeedsVerify}</p> : null}
      </div>

      <p className="text-caption text-tertiary">{t.keychain}</p>

      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t.cancel}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!verified}
          onClick={() => onSave(buildInput())}
        >
          {t.save}
        </Button>
      </div>
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-caption text-secondary">
        {label}
      </label>
      {children}
    </div>
  );
}

function VerifyStatus({ verify, verified }: { verify: VerifyState; verified: boolean }) {
  const t = useMessages().page.connection;
  // 입력이 바뀌어 확인이 풀렸으면 이전 결과를 보이지 않는다
  if (verify.status === "idle" || (verify.status === "verified" && !verified)) return null;
  return (
    <span
      role="status"
      aria-live="polite"
      className="flex min-w-0 items-center gap-1.5 text-caption"
    >
      {verify.status === "verifying" ? (
        <>
          <LoaderCircle
            strokeWidth={1.5}
            aria-hidden
            className="size-4 animate-spin text-secondary motion-reduce:animate-none"
          />
          <span className="text-secondary">{t.verifying}</span>
        </>
      ) : verify.status === "verified" ? (
        <>
          <CircleCheck strokeWidth={1.5} aria-hidden className="size-4 text-accent" />
          <span className="text-primary">{t.verified(verify.account)}</span>
        </>
      ) : (
        <>
          <CircleX strokeWidth={1.5} aria-hidden className="size-4 text-danger" />
          <span className="text-danger">{t.reason[verify.reason]}</span>
        </>
      )}
    </span>
  );
}
