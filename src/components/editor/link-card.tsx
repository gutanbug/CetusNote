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
import { cn } from "@/lib/utils";
import { Ellipsis, RefreshCw } from "lucide-react";
import * as React from "react";
import {
  type LinkCardActions,
  LinkInfo,
  LinkMenuItems,
  type LinkDisplay,
  LinkTile,
  useLinkMeta,
} from "./link-body";

export type { LinkCardActions } from "./link-body";

export type LinkCardProps = LinkCardActions &
  Omit<LinkDisplay, "now"> & {
    /** 새로 고치는 중 — 내용은 그대로 두고 새로 고침 아이콘만 돈다 */
    refreshing?: boolean;
    selected?: boolean;
    /** false면 표시 형태 바꾸기·삭제를 뺀다 */
    editable?: boolean;
    now?: Date;
    className?: string;
  };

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
  const descId = React.useId();
  const meta = useLinkMeta({ url, snapshot, fetchedAt, state, now });
  const { t, blocked } = meta;

  const hasMenu = Boolean(
    actions.onOpen ||
    actions.onCopyLink ||
    actions.onRefresh ||
    (editable &&
      (actions.onShowAsChip || actions.onShowAsLink || actions.onShowAsEmbed || actions.onRemove)),
  );

  const card = (
    <div
      data-slot="link-card"
      data-state={state}
      data-provider={snapshot?.provider ?? meta.target?.provider}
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
          onClick={(e) =>
            e.metaKey || e.ctrlKey ? actions.onOpen?.() : (actions.onRead ?? actions.onOpen)?.()
          }
          onKeyDown={(e) => {
            // Enter는 클릭으로 오는데, ⌘Enter는 원본을 연다 (클릭은 막는다)
            if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
            e.preventDefault();
            actions.onOpen?.();
          }}
          className={cn(
            "flex min-w-0 flex-1 items-start gap-3 rounded-md text-left outline-none",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent focus-visible:outline-solid",
          )}
        >
          <LinkTile glyph={meta.glyph} state={state} blocked={blocked} />
          <LinkInfo meta={meta} state={state} id={descId} />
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
                <LinkMenuItems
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
        <LinkMenuItems
          Item={ContextMenuItem as unknown as typeof DropdownMenuItem}
          Separator={ContextMenuSeparator as unknown as typeof DropdownMenuSeparator}
          actions={actions}
          editable={editable}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
