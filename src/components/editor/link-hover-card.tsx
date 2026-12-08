import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Copy, Ellipsis, Frame, Link2, PanelTop, RefreshCw, Trash } from "lucide-react";
import * as React from "react";
import { LinkChip, type LinkChipProps } from "./link-chip";
import {
  type LinkCardActions,
  type LinkDisplay,
  LinkInfo,
  LinkTile,
  useLinkMeta,
} from "./link-body";

export type LinkHoverCardProps = LinkDisplay &
  Omit<LinkCardActions, "onShowAsChip"> & {
    refreshing?: boolean;
    /** 읽기 전용 본문(버전 미리보기 · 인쇄) — 「원본 열기」「링크 복사」만 */
    readOnly?: boolean;
  };

/**
 * ED-LinkHoverCard 본문 — 칩 미리보기 팝오버 안의 내용 (EDIT-39).
 * 카드와 같은 정보 + 아래 줄 동작. 상태별로 줄이 달라진다(§3.1).
 */
export function LinkHoverCard({
  url,
  snapshot,
  fetchedAt,
  state,
  now,
  refreshing = false,
  readOnly = false,
  onOpen,
  onRead,
  onRefresh,
  onConnect,
  onCopyLink,
  onShowAsCard,
  onShowAsLink,
  onShowAsEmbed,
  onRemove,
}: LinkHoverCardProps) {
  const meta = useLinkMeta({ url, snapshot, fetchedAt, state, now });
  const t = meta.t;
  const r = useMessages().editor.linkReader;

  // Jira · Confluence는 읽기 창이 기본이고 「원본 열기」는 보조가 된다 (EDIT-47)
  const readButton = onRead ? (
    <Button size="sm" variant="primary" onClick={onRead}>
      {r.readLabel}
    </Button>
  ) : null;
  const openButton = onOpen ? (
    <Button size="sm" variant={onRead ? "secondary" : "primary"} onClick={onOpen}>
      {t.open}
    </Button>
  ) : null;

  let actions: React.ReactNode = null;
  if (readOnly) {
    actions = (
      <>
        {readButton}
        {openButton}
        {onCopyLink ? (
          <Button size="sm" variant="secondary" onClick={onCopyLink}>
            {t.copyLink}
          </Button>
        ) : null}
      </>
    );
  } else if (state === "unauthorized") {
    actions = onConnect ? (
      <Button size="sm" variant="primary" onClick={onConnect}>
        {t.connect}
      </Button>
    ) : null;
  } else if (state === "error") {
    actions = onRefresh ? (
      <Button size="sm" variant="primary" onClick={onRefresh}>
        {t.retry}
      </Button>
    ) : null;
  } else if (state === "forbidden" || state === "notFound") {
    actions = (
      <>
        {readButton}
        {openButton}
      </>
    );
  } else if (state !== "loading") {
    const hasMenu = Boolean(
      onCopyLink || onShowAsCard || onShowAsLink || onShowAsEmbed || onRemove,
    );
    actions = (
      <>
        {readButton}
        {openButton}
        {onRefresh ? (
          <IconButton
            label={refreshing ? t.refreshing : t.refresh}
            aria-busy={refreshing || undefined}
            disabled={refreshing}
            onClick={onRefresh}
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
              {onCopyLink ? (
                <DropdownMenuItem icon={<Copy strokeWidth={1.5} />} onSelect={onCopyLink}>
                  {t.copyLink}
                </DropdownMenuItem>
              ) : null}
              {onShowAsCard ? (
                <DropdownMenuItem icon={<PanelTop strokeWidth={1.5} />} onSelect={onShowAsCard}>
                  {t.asCard}
                </DropdownMenuItem>
              ) : null}
              {onShowAsEmbed ? (
                <DropdownMenuItem icon={<Frame strokeWidth={1.5} />} onSelect={onShowAsEmbed}>
                  {t.asEmbed}
                </DropdownMenuItem>
              ) : null}
              {onShowAsLink ? (
                <DropdownMenuItem icon={<Link2 strokeWidth={1.5} />} onSelect={onShowAsLink}>
                  {t.asLink}
                </DropdownMenuItem>
              ) : null}
              {onRemove ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    icon={<Trash strokeWidth={1.5} />}
                    variant="danger"
                    onSelect={onRemove}
                  >
                    {t.remove}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </>
    );
  }

  return (
    <div data-slot="link-hover-card" data-state={state} className="grid gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <LinkTile glyph={meta.glyph} state={state} blocked={meta.blocked} />
        <LinkInfo meta={meta} state={state} />
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-1 pl-11">{actions}</div> : null}
    </div>
  );
}

export type LinkChipWithPreviewProps = Omit<LinkChipProps, "onOpen" | "tooltip"> &
  Omit<LinkCardActions, "onOpen" | "onShowAsChip"> & {
    /** 원본 열기. ⌘클릭 · ⌘Enter는 팝오버 없이 바로 부른다 (modifier: true) */
    onOpen?: LinkChipProps["onOpen"];
    readOnly?: boolean;
    refreshing?: boolean;
  };

/**
 * ED-LinkChip + 미리보기 팝오버 (EDIT-39, §3.1).
 * - 누르기·Enter: 팝오버를 연다. ⌘클릭·⌘Enter: 원본을 바로 연다.
 * - 마우스를 400ms 올리면 연다. 나가면 닫히고, 팝오버 안으로 옮기면 유지된다. 누르고 연 팝오버는 마우스로 닫히지 않는다.
 * - 포커스만으로는 열리지 않는다. Esc는 닫고 칩으로 포커스를 돌려준다.
 * - 툴팁은 뺀다 — 팝오버와 툴팁이 동시에 뜨지 않게.
 */
export function LinkChipWithPreview({
  url,
  snapshot,
  fetchedAt,
  state,
  now,
  selected,
  className,
  onOpen,
  onRead,
  onRefresh,
  onConnect,
  onCopyLink,
  onShowAsCard,
  onShowAsLink,
  onShowAsEmbed,
  onRemove,
  readOnly = false,
  refreshing = false,
}: LinkChipWithPreviewProps) {
  const t = useMessages().editor.linkPreview;
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<HTMLSpanElement>(null);
  const openTimer = React.useRef<number | undefined>(undefined);
  const closeTimer = React.useRef<number | undefined>(undefined);
  /** 마우스 올림으로 연 팝오버인지 (그렇다면 마우스가 나갈 때 닫는다, 포커스는 옮기지 않는다) */
  const byHover = React.useRef(false);
  /** Esc나 동작 뒤에 닫았을 때 칩으로 포커스를 돌려준다 */
  const returnFocus = React.useRef(false);

  const clearTimers = React.useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);
  React.useEffect(() => clearTimers, [clearTimers]);

  const openBy = (hover: boolean) => {
    clearTimers();
    byHover.current = hover;
    setOpen(true);
  };
  const close = () => {
    clearTimers();
    setOpen(false);
  };
  /** 동작을 고르면 닫고 칩으로 돌아간다 */
  const dismiss = React.useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    returnFocus.current = true;
    setOpen(false);
  }, []);
  const scheduleClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 150);
  };
  const focusChip = () =>
    anchorRef.current?.querySelector<HTMLElement>('[data-slot="link-chip"]')?.focus();

  const after = (fn?: () => void) =>
    fn
      ? () => {
          dismiss();
          fn();
        }
      : undefined;

  /** Jira · Confluence는 누르면 읽기 창을 바로 연다 (팝오버는 마우스 올림으로만 연다) */
  const openOrRead = () => {
    if (!onRead) return openBy(false);
    close();
    onRead();
  };

  const handleChipOpen = ({ modifier }: { modifier: boolean }) => {
    if (modifier) {
      onOpen?.({ modifier: true });
      return;
    }
    openOrRead();
  };

  return (
    <Popover open={open} onOpenChange={(next) => (next ? openBy(false) : close())}>
      <PopoverAnchor asChild>
        <span
          ref={anchorRef}
          className="inline"
          onPointerEnter={(e) => {
            if (e.pointerType !== "mouse") return;
            window.clearTimeout(closeTimer.current);
            if (open) return;
            openTimer.current = window.setTimeout(() => openBy(true), 400);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== "mouse") return;
            window.clearTimeout(openTimer.current);
            if (open && byHover.current) scheduleClose();
          }}
          onKeyDown={(e) => {
            const target = e.target as HTMLElement;
            if (e.key !== "Enter" || target.dataset.slot !== "link-chip") return;
            e.preventDefault();
            if (e.metaKey || e.ctrlKey) {
              onOpen?.({ modifier: true });
              return;
            }
            openOrRead();
          }}
        >
          <LinkChip
            url={url}
            snapshot={snapshot}
            fetchedAt={fetchedAt}
            state={state}
            now={now}
            selected={selected}
            className={className}
            tooltip={false}
            onOpen={handleChipOpen}
          />
        </span>
      </PopoverAnchor>
      <PopoverContent
        aria-label={t.previewLabel}
        align="start"
        className="w-80 p-3"
        onOpenAutoFocus={(e) => {
          if (byHover.current) e.preventDefault();
        }}
        onEscapeKeyDown={() => {
          returnFocus.current = true;
        }}
        onCloseAutoFocus={(e) => {
          if (!returnFocus.current) return;
          e.preventDefault();
          returnFocus.current = false;
          focusChip();
        }}
        onPointerEnter={() => window.clearTimeout(closeTimer.current)}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse" && byHover.current) scheduleClose();
        }}
      >
        <LinkHoverCard
          url={url}
          snapshot={snapshot}
          fetchedAt={fetchedAt}
          state={state}
          now={now}
          readOnly={readOnly}
          refreshing={refreshing}
          onOpen={after(() => onOpen?.({ modifier: false }))}
          onRead={after(onRead)}
          onRefresh={onRefresh}
          onConnect={after(onConnect)}
          onCopyLink={onCopyLink}
          onShowAsCard={after(onShowAsCard)}
          onShowAsLink={after(onShowAsLink)}
          onShowAsEmbed={after(onShowAsEmbed)}
          onRemove={after(onRemove)}
        />
      </PopoverContent>
    </Popover>
  );
}
