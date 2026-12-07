import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import {
  clampEmbedHeight,
  type EmbedHeightPreset,
  EMBED_HEIGHT_MAX,
  EMBED_HEIGHT_MIN,
  EMBED_PRESET_PX,
  EMBED_RESIZE_STEP,
  type EmbedKind,
  type EmbedProvider,
  type EmbedSize,
  embedDomain,
  providerInfo,
} from "@/lib/embeds/providers";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  Copy,
  Ellipsis,
  ExternalLink,
  FileText,
  Globe,
  Link2,
  Map as MapIcon,
  Maximize2,
  Music,
  Play,
  RectangleHorizontal,
  RefreshCw,
  Shapes,
  Trash,
  type LucideIcon,
} from "lucide-react";
import * as React from "react";

export type EmbedBlockActions = {
  onLoad?: () => void;
  onOpen?: () => void;
  onCopy?: () => void;
  onReload?: () => void;
  /** 높이를 정한다(픽셀, 160~1200으로 자른 값). 손잡이 끌기 끝 · 키보드 · 메뉴 「크기」 */
  onResize?: (height: number) => void;
  onConvertToCard?: () => void;
  onConvertToLink?: () => void;
  onRemove?: () => void;
};

export type EmbedBlockProps = EmbedBlockActions & {
  url: string;
  provider: EmbedProvider;
  title?: string | null;
  /** 틀에 넣을 주소. 노드가 `embedUrlFor`로 만들어 넘긴다. 없으면 틀을 그리지 않는다 */
  embedUrl?: string | null;
  /** 사용자가 끈 높이(CSS px). 없으면 서비스 기본 크기 */
  height?: number | null;
  /** 서비스 기본 크기 (lib/embeds/providers `resolveEmbed().size`) */
  size?: EmbedSize;
  /** 불러온 상태. 읽기 전용이면 무시하고 자리 표시를 그린다 */
  loaded?: boolean;
  /** 「다시 불러오기」 때 바뀌는 번호. 틀을 새로 만든다 */
  frameKey?: number;
  selected?: boolean;
  readOnly?: boolean;
  className?: string;
};

const KIND_ICON: Record<EmbedKind, LucideIcon> = {
  video: Play,
  map: MapIcon,
  design: Shapes,
  doc: FileText,
  music: Music,
  web: Globe,
};

/** 높이 프리셋의 기본 틀 크기 (토큰 단위 Tailwind 값). 사용자가 끈 높이가 있으면 쓰지 않는다 */
const PRESET_CLASS: Record<EmbedHeightPreset, string> = {
  sm: "h-40",
  md: "h-96",
  lg: "h-128",
};

/**
 * ED-Embed — 웹 임베드 블록 (EDIT-46, embeds.md §3.2). 순수 UI: 상태와 동작은 모두 props로 받는다.
 * 자리 표시(외부 접속 없음) → 「불러오기」 → 틀(iframe) + 아래 한 줄. 선택되면 테두리 강조와 아래 가장자리 높이 손잡이.
 * 읽기 전용이면 자리 표시만 그린다(「불러오기」 없음).
 */
export function EmbedBlock({
  url,
  provider,
  title,
  embedUrl,
  height,
  size = { height: "md" },
  loaded = false,
  frameKey = 0,
  selected = false,
  readOnly = false,
  className,
  onLoad,
  onOpen,
  onCopy,
  onReload,
  onResize,
  onConvertToCard,
  onConvertToLink,
  onRemove,
}: EmbedBlockProps) {
  const t = useMessages().editor.embed;
  const info = providerInfo(provider);
  const Icon = KIND_ICON[info.kind];
  const domain = embedDomain(url);
  const label = title?.trim() || domain;
  const showFrame = loaded && !readOnly;
  const shownHeight = height ?? EMBED_PRESET_PX[size.height ?? "md"];

  const frameRef = React.useRef<HTMLDivElement>(null);
  const dragRef = React.useRef<{ startY: number; startH: number } | null>(null);
  const [dragH, setDragH] = React.useState<number | null>(null);

  const frameSizeClass =
    height != null
      ? undefined
      : size.ratio === "16/9"
        ? "aspect-video"
        : size.ratio === "4/3"
          ? "aspect-4/3"
          : PRESET_CLASS[size.height ?? "md"];

  const hasMenu = Boolean(
    onOpen ||
    onCopy ||
    (showFrame && onReload) ||
    (showFrame && onResize) ||
    (!readOnly && (onConvertToCard || onConvertToLink || onRemove)),
  );

  const onHandleDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onResize) return;
    e.preventDefault();
    const startH = frameRef.current?.getBoundingClientRect().height ?? shownHeight;
    dragRef.current = { startY: e.clientY, startH };
    setDragH(startH);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHandleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setDragH(clampEmbedHeight(drag.startH + e.clientY - drag.startY) ?? drag.startH);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragH(null);
    if (!drag || !commit || !onResize) return;
    const next = clampEmbedHeight(drag.startH + e.clientY - drag.startY);
    if (next !== undefined) onResize(next);
  };
  const onHandleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onResize) return;
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      onResize(e.key === "Home" ? EMBED_HEIGHT_MIN : EMBED_HEIGHT_MAX);
      return;
    }
    const delta =
      e.key === "ArrowUp" ? -EMBED_RESIZE_STEP : e.key === "ArrowDown" ? EMBED_RESIZE_STEP : 0;
    if (!delta) return;
    e.preventDefault();
    const next = clampEmbedHeight(shownHeight + delta);
    if (next !== undefined) onResize(next);
  };

  const frame = showFrame ? (
    <div
      ref={frameRef}
      data-slot="embed-frame"
      className={cn("relative w-full bg-subtle", frameSizeClass)}
      // 사용자가 끌어서 정한 높이만 인라인 px를 쓴다 (토큰 규칙의 예외 — 저장된 높이 그대로, 160~1200 범위)
      style={dragH != null ? { height: dragH } : height != null ? { height } : undefined}
    >
      {embedUrl ? (
        <iframe
          key={frameKey}
          src={embedUrl}
          title={title?.trim() || t.frameTitle(info.name)}
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation"
          allow="fullscreen; picture-in-picture; encrypted-media; clipboard-write"
          referrerPolicy="strict-origin-when-cross-origin"
          loading="lazy"
          className="absolute inset-0 size-full border-0"
        />
      ) : (
        <div className="grid h-full place-items-center p-3 text-label text-tertiary">
          {t.webHint}
        </div>
      )}
      {dragH != null ? (
        <div data-slot="embed-drag-shield" className="absolute inset-0 z-10 cursor-row-resize" />
      ) : null}
    </div>
  ) : null;

  return (
    <figure
      data-slot="embed-block"
      data-provider={provider}
      data-state={showFrame ? "loaded" : "placeholder"}
      data-selected={selected || undefined}
      data-read-only={readOnly || undefined}
      className={cn("group relative my-2 w-full", className)}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-lg border bg-elevated",
          selected
            ? "border-accent outline-2 outline-offset-2 outline-accent outline-solid"
            : "border-line",
        )}
      >
        {showFrame ? (
          frame
        ) : (
          <div className={cn("flex min-w-0 items-center gap-3 p-3 pr-12")}>
            <span
              aria-hidden
              className="grid size-8 shrink-0 place-items-center rounded-md bg-subtle text-secondary"
            >
              <Icon className="size-5" strokeWidth={1.5} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui text-primary">{label}</span>
              <span className="block truncate text-label text-tertiary">
                {title?.trim() ? `${info.name} · ${domain}` : info.name}
              </span>
            </span>
            {!readOnly && onLoad ? (
              <Button size="sm" variant="secondary" onClick={onLoad} className="shrink-0">
                {t.load}
              </Button>
            ) : null}
          </div>
        )}

        {showFrame ? (
          <div className="flex min-w-0 items-center gap-2 px-3 py-2 pr-12 text-label text-tertiary">
            <span className="shrink-0 text-secondary">{info.name}</span>
            <span aria-hidden>·</span>
            <span className="min-w-0 truncate">{domain}</span>
            {onOpen ? (
              <>
                <span aria-hidden>·</span>
                <Button size="sm" variant="ghost" onClick={onOpen} className="shrink-0">
                  {t.openOriginal}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
        {showFrame && provider === "web" ? (
          <p className="px-3 pb-2 text-label text-tertiary">{t.webHint}</p>
        ) : null}
      </div>

      {hasMenu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            {/* 메뉴 트리거는 툴팁 대신 드롭다운이 설명을 맡는다. 툴팁이 메뉴와 겹치므로 끄고 title로 대신한다 */}
            <IconButton
              label={t.menu}
              noTooltip
              title={t.menu}
              className={cn(
                "absolute top-2 right-2 z-20 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 force-hover:opacity-100",
                selected && "opacity-100",
              )}
            >
              <Ellipsis strokeWidth={1.5} />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onOpen ? (
              <DropdownMenuItem icon={<ExternalLink strokeWidth={1.5} />} onSelect={onOpen}>
                {t.openOriginal}
              </DropdownMenuItem>
            ) : null}
            {onCopy ? (
              <DropdownMenuItem icon={<Copy strokeWidth={1.5} />} onSelect={onCopy}>
                {t.copyAddress}
              </DropdownMenuItem>
            ) : null}
            {showFrame && onReload ? (
              <DropdownMenuItem icon={<RefreshCw strokeWidth={1.5} />} onSelect={onReload}>
                {t.reload}
              </DropdownMenuItem>
            ) : null}
            {showFrame && onResize ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger icon={<Maximize2 strokeWidth={1.5} />}>
                  {t.size}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onSelect={() => onResize(EMBED_PRESET_PX.sm)}>
                    {t.sizeSmall}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onResize(EMBED_PRESET_PX.md)}>
                    {t.sizeMedium}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onResize(EMBED_PRESET_PX.lg)}>
                    {t.sizeLarge}
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            {!readOnly && (onConvertToCard || onConvertToLink) ? <DropdownMenuSeparator /> : null}
            {!readOnly && onConvertToCard ? (
              <DropdownMenuItem
                icon={<RectangleHorizontal strokeWidth={1.5} />}
                onSelect={onConvertToCard}
              >
                {t.toCard}
              </DropdownMenuItem>
            ) : null}
            {!readOnly && onConvertToLink ? (
              <DropdownMenuItem icon={<Link2 strokeWidth={1.5} />} onSelect={onConvertToLink}>
                {t.toLink}
              </DropdownMenuItem>
            ) : null}
            {!readOnly && onRemove ? (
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

      {showFrame && selected && onResize ? (
        <div
          role="separator"
          tabIndex={0}
          aria-label={t.resizeHandle}
          aria-orientation="horizontal"
          aria-valuemin={EMBED_HEIGHT_MIN}
          aria-valuemax={EMBED_HEIGHT_MAX}
          aria-valuenow={shownHeight}
          aria-valuetext={t.resizeValue(shownHeight)}
          data-slot="embed-resize-handle"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={(e) => endDrag(e, true)}
          onPointerCancel={(e) => endDrag(e, false)}
          onKeyDown={onHandleKey}
          className={cn(
            "group/handle mt-1 flex h-3 cursor-row-resize items-center justify-center rounded-sm outline-none",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent focus-visible:outline-solid",
          )}
        >
          <span className="h-1 w-10 rounded-pill bg-line-control transition-colors group-hover/handle:bg-tertiary motion-reduce:transition-none force-hover:bg-tertiary" />
        </div>
      ) : null}
    </figure>
  );
}
