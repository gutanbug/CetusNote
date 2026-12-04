import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { focusRing } from "@/components/ui/styles";
import { softColor } from "@/components/ui/tag-chip";
import { formatAgo } from "@/lib/format-date";
import { useMessages } from "@/lib/i18n";
import { describeSnapshot, PROVIDER_NAME, targetGlyph } from "@/lib/links/describe";
import { fallbackLabel, parseLinkUrl } from "@/lib/links/parse-url";
import type { LinkSnapshot, LinkState } from "@/lib/links/types";
import { cn } from "@/lib/utils";
import { CloudOff } from "lucide-react";
import { useId } from "react";
import { isBlocked, LinkIcon } from "./link-glyph";

export type LinkChipProps = {
  url: string;
  snapshot: LinkSnapshot | null;
  /** 스냅숏을 가져온 시각 (ISO) — 툴팁에 보인다 */
  fetchedAt?: string | null;
  state: LinkState;
  selected?: boolean;
  /** 누르기·Enter — 원본을 연다 (⌘ 누르면 부르는 쪽이 다르게 처리할 수 있다) */
  onOpen?: (opts: { modifier: boolean }) => void;
  /** 기준 시각 (스토리·테스트) */
  now?: Date;
  className?: string;
};

/**
 * ED-LinkChip — 문장 안의 외부 링크 멘션 (EDIT-39). Notion "Paste as mention", Atlassian Smart Link inline을 따랐다.
 * [아이콘] PROJ-123 제목 [상태] 한 줄. 내용을 못 보이면(연결 필요·권한 없음·없음·오류) 식별자와 이유만 흐리게 보인다.
 * 페이지 멘션(ED-PageMention)과 같은 밑줄 칩 모양을 써서 "본문 속 참조"로 읽히게 한다.
 */
export function LinkChip({
  url,
  snapshot,
  fetchedAt,
  state,
  selected,
  onOpen,
  now,
  className,
}: LinkChipProps) {
  const m = useMessages();
  const t = m.editor.linkPreview;
  const target = parseLinkUrl(url);
  const blocked = isBlocked(state);
  const view = snapshot && !blocked ? describeSnapshot(snapshot) : null;
  const glyph = view?.glyph ?? targetGlyph(target);
  const provider = PROVIDER_NAME[snapshot?.provider ?? target?.provider ?? "web"];

  const reason =
    state === "loading"
      ? t.loading
      : state === "unauthorized"
        ? t.unauthorized(provider)
        : state === "forbidden"
          ? t.forbidden
          : state === "notFound"
            ? t.notFound
            : state === "error"
              ? t.error
              : null;

  const label = view
    ? [view.prefix, view.title].filter(Boolean).join(" ")
    : fallbackLabel(target, url);
  const descId = useId();
  const fetched = fetchedAt ? formatAgo(fetchedAt, now) : null;
  const tip = [
    view?.title ?? label,
    reason ?? (state === "stale" && fetched ? t.staleNotice(fetched) : null),
    url,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-slot="link-chip"
          data-state={state}
          data-provider={snapshot?.provider ?? target?.provider}
          data-selected={selected || undefined}
          aria-busy={state === "loading" || undefined}
          aria-describedby={reason ? descId : undefined}
          onClick={(e) => onOpen?.({ modifier: e.metaKey || e.ctrlKey })}
          className={cn(
            "inline-flex max-w-full items-baseline gap-1 rounded-sm border-b border-line px-1 align-baseline text-primary transition-colors duration-(--dur-fast) ease-(--ease) select-none motion-reduce:transition-none",
            "hover:bg-hover force-hover:bg-hover",
            selected && "bg-accent-soft",
            (blocked || state === "loading") && "text-tertiary",
            state === "stale" && "text-secondary",
            focusRing,
            className,
          )}
        >
          <LinkIcon
            glyph={glyph}
            state={state}
            className="size-[1em] shrink-0 self-center text-tertiary"
          />
          {view?.prefix ? (
            <span className="shrink-0 font-mono text-code text-secondary">{view.prefix}</span>
          ) : null}
          <span className="min-w-0 truncate font-medium">{view ? view.title : label}</span>
          {view?.status ? (
            <span
              className={cn(
                "shrink-0 self-center rounded-xs px-1 text-label font-medium",
                softColor({ color: view.status.color }),
              )}
            >
              {view.status.label}
            </span>
          ) : null}
          {state === "stale" ? (
            <CloudOff
              role="img"
              aria-label={t.staleShort}
              strokeWidth={1.5}
              className="size-[1em] shrink-0 self-center text-tertiary"
            />
          ) : null}
          {reason && state !== "loading" ? (
            <span className="shrink-0 text-caption">
              · {state === "unauthorized" ? t.needsConnect : reason}
            </span>
          ) : null}
          {reason ? (
            <span id={descId} className="sr-only">
              {reason}
            </span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-80 break-all whitespace-pre-line">{tip}</TooltipContent>
    </Tooltip>
  );
}
