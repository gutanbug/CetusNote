import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { StatusChip } from "@/components/ui/status-chip";
import { formatAgo } from "@/lib/format-date";
import { useMessages } from "@/lib/i18n";
import { describeSnapshot, PROVIDER_NAME, targetGlyph } from "@/lib/links/describe";
import { fallbackLabel, parseLinkUrl } from "@/lib/links/parse-url";
import type { LinkSnapshot, LinkState } from "@/lib/links/types";
import { cn } from "@/lib/utils";
import {
  CloudOff,
  Copy,
  Ellipsis,
  ExternalLink,
  Link2,
  RectangleHorizontal,
  RefreshCw,
  Trash,
} from "lucide-react";
import * as React from "react";
import { isBlocked, LinkIcon } from "./link-glyph";

export type LinkCardActions = {
  /** 원본 열기 (카드 본문 Enter·클릭) */
  onOpen?: () => void;
  onRefresh?: () => void;
  /** 연결 필요 상태의 「연결하기」 — 설정의 연결 화면을 연다 */
  onConnect?: () => void;
  onCopyLink?: () => void;
  /** 칩으로 보기 (EDIT-39) */
  onShowAsChip?: () => void;
  /** 일반 링크 글자로 바꾸기 */
  onShowAsLink?: () => void;
  onRemove?: () => void;
};

export type LinkCardProps = LinkCardActions & {
  url: string;
  snapshot: LinkSnapshot | null;
  fetchedAt?: string | null;
  state: LinkState;
  /** 새로 고치는 중 — 내용은 그대로 두고 새로 고침 아이콘만 돈다 */
  refreshing?: boolean;
  selected?: boolean;
  /** false면 표시 형태 바꾸기·삭제를 뺀다 */
  editable?: boolean;
  now?: Date;
  className?: string;
};

type MenuProps = {
  Item: typeof DropdownMenuItem;
  Separator: typeof DropdownMenuSeparator;
  actions: LinkCardActions;
  editable: boolean;
};

function MenuItems({ Item, Separator, actions, editable }: MenuProps) {
  const t = useMessages().editor.linkPreview;
  const viewGroup = editable && (actions.onShowAsChip || actions.onShowAsLink);
  return (
    <>
      {actions.onOpen && (
        <Item icon={<ExternalLink strokeWidth={1.5} />} onSelect={actions.onOpen}>
          {t.open}
        </Item>
      )}
      {actions.onCopyLink && (
        <Item icon={<Copy strokeWidth={1.5} />} onSelect={actions.onCopyLink}>
          {t.copyLink}
        </Item>
      )}
      {actions.onRefresh && (
        <Item icon={<RefreshCw strokeWidth={1.5} />} onSelect={actions.onRefresh}>
          {t.refresh}
        </Item>
      )}
      {viewGroup && <Separator />}
      {editable && actions.onShowAsChip && (
        <Item icon={<RectangleHorizontal strokeWidth={1.5} />} onSelect={actions.onShowAsChip}>
          {t.asChip}
        </Item>
      )}
      {editable && actions.onShowAsLink && (
        <Item icon={<Link2 strokeWidth={1.5} />} onSelect={actions.onShowAsLink}>
          {t.asLink}
        </Item>
      )}
      {editable && actions.onRemove && (
        <>
          <Separator />
          <Item icon={<Trash strokeWidth={1.5} />} variant="danger" onSelect={actions.onRemove}>
            {t.remove}
          </Item>
        </>
      )}
    </>
  );
}

/**
 * ED-LinkCard — 외부 링크 미리보기 카드 (EDIT-40). Notion Link Preview · Atlassian Smart Link card를 따랐다.
 * 아이콘 · 식별자 + 제목 · 상태와 담당자 등 한 줄 · (요약) · 서비스와 시각. 새로 고침과 ⋯ 메뉴는 오른쪽 위.
 * 가져올 수 없으면 이유와 다음 행동(연결하기 · 다시 시도)만 보인다. 오프라인이면 마지막 스냅숏을 그대로 보이고 아래에 알린다.
 * 모양은 ED-FileAttachment 카드(테두리 · bg-elevated · p-3)와 같다.
 */
export function LinkCard({
  url,
  snapshot,
  fetchedAt,
  state,
  refreshing = false,
  selected = false,
  editable = true,
  now,
  className,
  ...actions
}: LinkCardProps) {
  const m = useMessages();
  const t = m.editor.linkPreview;
  const descId = React.useId();
  const target = parseLinkUrl(url);
  const blocked = isBlocked(state);
  const view = snapshot && !blocked ? describeSnapshot(snapshot) : null;
  const glyph = view?.glyph ?? targetGlyph(target);
  const provider = PROVIDER_NAME[snapshot?.provider ?? target?.provider ?? "web"];
  const fetched = fetchedAt ? formatAgo(fetchedAt, now) : null;

  const reason =
    state === "unauthorized"
      ? t.unauthorized(provider)
      : state === "forbidden"
        ? t.forbidden
        : state === "notFound"
          ? t.notFound
          : state === "error"
            ? t.error
            : null;

  const footer = [
    provider,
    view?.updated ? t.updated(formatAgo(view.updated, now)) : null,
    state === "resolved" && fetched ? t.fetched(fetched) : null,
  ].filter(Boolean);

  const hasMenu = Boolean(
    actions.onOpen ||
    actions.onCopyLink ||
    actions.onRefresh ||
    (editable && (actions.onShowAsChip || actions.onShowAsLink || actions.onRemove)),
  );

  const card = (
    <div
      data-slot="link-card"
      data-state={state}
      data-provider={snapshot?.provider ?? target?.provider}
      data-selected={selected || undefined}
      aria-busy={state === "loading" || refreshing || undefined}
      className={cn(
        "group relative w-full rounded-lg border bg-elevated p-3 transition-colors motion-reduce:transition-none",
        selected ? "border-accent bg-active" : "border-line",
        "hover:bg-hover force-hover:bg-hover",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <button
          type="button"
          data-slot="link-card-open"
          aria-describedby={descId}
          onClick={() => actions.onOpen?.()}
          className={cn(
            "flex min-w-0 flex-1 items-start gap-3 rounded-md text-left outline-none",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent focus-visible:outline-solid",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "grid size-8 shrink-0 place-items-center rounded-md bg-subtle text-secondary",
              blocked && "text-tertiary",
              state === "error" && "text-danger",
            )}
          >
            <LinkIcon glyph={glyph} state={state} className="size-4" />
          </span>
          <span className="grid min-w-0 flex-1 gap-1">
            <span
              className={cn(
                "flex min-w-0 items-baseline gap-2 text-ui",
                blocked || state === "loading" ? "text-secondary" : "text-primary",
              )}
            >
              {view?.prefix ? (
                <span className="shrink-0 font-mono text-code text-secondary">{view.prefix}</span>
              ) : null}
              <span className="line-clamp-2 min-w-0 font-medium" title={view?.title}>
                {view ? view.title : fallbackLabel(target, url)}
              </span>
            </span>

            {state === "loading" ? (
              <span id={descId} className="grid gap-1.5 pt-1" aria-label={t.loading}>
                <span className="block h-2 w-2/3 rounded-xs bg-subtle" />
                <span className="block h-2 w-1/3 rounded-xs bg-subtle" />
              </span>
            ) : reason ? (
              <span
                id={descId}
                className={cn(
                  "block text-caption",
                  state === "error" ? "text-danger" : "text-tertiary",
                )}
              >
                {reason}
              </span>
            ) : view ? (
              <>
                {view.status || view.meta.length ? (
                  <span id={descId} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {view.status ? (
                      <StatusChip status={view.status.label} color={view.status.color} />
                    ) : null}
                    {view.meta.length ? (
                      <span className="truncate text-caption text-secondary">
                        {view.meta.join(" · ")}
                      </span>
                    ) : null}
                  </span>
                ) : null}
                {view.excerpt ? (
                  <span className="line-clamp-2 text-caption text-secondary">{view.excerpt}</span>
                ) : null}
                <span className="flex min-w-0 items-center gap-1 text-caption text-tertiary">
                  {state === "stale" ? (
                    <>
                      <CloudOff strokeWidth={1.5} aria-hidden className="size-3.5 shrink-0" />
                      <span
                        className="truncate"
                        title={fetched ? t.staleNotice(fetched) : undefined}
                      >
                        {[provider, t.staleShort, fetched ? t.fetched(fetched) : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </>
                  ) : (
                    <span className="truncate">{footer.join(" · ")}</span>
                  )}
                </span>
              </>
            ) : null}
          </span>
        </button>

        <span className="flex shrink-0 items-center gap-1">
          {actions.onRefresh && !blocked && state !== "loading" ? (
            <IconButton
              label={refreshing ? t.refreshing : t.refresh}
              aria-busy={refreshing || undefined}
              disabled={refreshing}
              onClick={actions.onRefresh}
              className={cn(
                "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 force-hover:opacity-100",
                refreshing && "opacity-100",
              )}
            >
              <RefreshCw
                strokeWidth={1.5}
                className={cn(refreshing && "animate-spin motion-reduce:animate-none")}
              />
            </IconButton>
          ) : null}
          {hasMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label={t.menu} noTooltip>
                  <Ellipsis strokeWidth={1.5} />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <MenuItems
                  Item={DropdownMenuItem}
                  Separator={DropdownMenuSeparator}
                  actions={actions}
                  editable={editable}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      </div>

      {state === "unauthorized" && actions.onConnect ? (
        <div className="mt-3 pl-11">
          <Button size="sm" variant="secondary" onClick={actions.onConnect}>
            {t.connect}
          </Button>
        </div>
      ) : state === "error" && actions.onRefresh ? (
        <div className="mt-3 pl-11">
          <Button size="sm" variant="secondary" onClick={actions.onRefresh}>
            {t.retry}
          </Button>
        </div>
      ) : null}
    </div>
  );

  if (!hasMenu) return card;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
      <ContextMenuContent>
        <MenuItems
          Item={ContextMenuItem as unknown as typeof DropdownMenuItem}
          Separator={ContextMenuSeparator as unknown as typeof DropdownMenuSeparator}
          actions={actions}
          editable={editable}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
