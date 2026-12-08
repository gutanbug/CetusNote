import type { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { StatusChip } from "@/components/ui/status-chip";
import { formatAgo } from "@/lib/format-date";
import { useMessages } from "@/lib/i18n";
import { describeSnapshot, PROVIDER_NAME, targetGlyph } from "@/lib/links/describe";
import { fallbackLabel, parseLinkUrl } from "@/lib/links/parse-url";
import type { LinkSnapshot, LinkState } from "@/lib/links/types";
import { cn } from "@/lib/utils";
import {
  BookOpen,
  CloudOff,
  Copy,
  ExternalLink,
  Frame,
  Link2,
  RectangleHorizontal,
  RefreshCw,
  Trash,
} from "lucide-react";
import { isBlocked, LinkIcon } from "./link-glyph";

/** 카드 · 미리보기 팝오버가 공유하는 동작 */
export type LinkCardActions = {
  /** 원본 열기 (⌘클릭·⌘Enter, 읽기 창이 없을 때의 본문 클릭) */
  onOpen?: () => void;
  /** 읽기 창으로 보기 (EDIT-47, Jira · Confluence만). 있으면 본문 클릭·Enter의 기본 동작이다 */
  onRead?: () => void;
  onRefresh?: () => void;
  /** 연결 필요 상태의 「연결하기」 — 설정의 연결 화면을 연다 */
  onConnect?: () => void;
  onCopyLink?: () => void;
  /** 칩으로 보기 (EDIT-39) */
  onShowAsChip?: () => void;
  /** 카드로 보기 (칩 미리보기 ⋯ 메뉴) */
  onShowAsCard?: () => void;
  /** 일반 링크 글자로 바꾸기 */
  onShowAsLink?: () => void;
  /** 임베드로 바꾸기 — 알려진 서비스 주소이고 자리가 맞을 때만 준다 (embeds.md §3.3) */
  onShowAsEmbed?: () => void;
  onRemove?: () => void;
};

/** 스냅숏을 그릴 입력 (카드 · 칩 · 미리보기가 같이 쓴다) */
export type LinkDisplay = {
  url: string;
  snapshot: LinkSnapshot | null;
  fetchedAt?: string | null;
  state: LinkState;
  /** 기준 시각 (스토리·테스트) */
  now?: Date;
};

/** useLinkMeta 결과 — 표시에 필요한 값을 한 번에 계산한다 */
export function useLinkMeta({ url, snapshot, fetchedAt, state, now }: LinkDisplay) {
  const t = useMessages().editor.linkPreview;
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

  return { t, url, target, blocked, view, glyph, provider, fetched, reason, footer };
}

export type LinkMeta = ReturnType<typeof useLinkMeta>;

/** 아이콘 타일 (정사각형 배경 + 서비스 아이콘) */
export function LinkTile({
  glyph,
  state,
  blocked,
}: {
  glyph: LinkMeta["glyph"];
  state: LinkState;
  blocked: boolean;
}) {
  return (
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
  );
}

/**
 * 제목 · 상태 · 요약 · 서비스와 시각 (카드와 미리보기 팝오버가 같이 쓴다).
 * `id`는 카드 버튼의 aria-describedby가 가리킨다.
 */
export function LinkInfo({
  meta,
  state,
  id,
  fullTitle = false,
}: {
  meta: LinkMeta;
  state: LinkState;
  id?: string;
  /** 제목을 자르지 않는다 (읽기 창 — 긴 제목도 다 읽을 수 있게) */
  fullTitle?: boolean;
}) {
  const { t, target, url, view, reason, footer, fetched, provider, blocked } = meta;
  return (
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
        <span
          className={cn("min-w-0 font-medium", fullTitle ? "break-words" : "line-clamp-2")}
          title={fullTitle ? undefined : view?.title}
        >
          {view ? view.title : fallbackLabel(target, url)}
        </span>
      </span>

      {state === "loading" ? (
        <span id={id} role="status" className="grid gap-1.5 pt-1" aria-label={t.loading}>
          <span className="block h-2 w-2/3 rounded-xs bg-subtle" />
          <span className="block h-2 w-1/3 rounded-xs bg-subtle" />
        </span>
      ) : reason ? (
        <span
          id={id}
          className={cn("block text-caption", state === "error" ? "text-danger" : "text-tertiary")}
        >
          {reason}
        </span>
      ) : view ? (
        <>
          {view.status || view.meta.length ? (
            <span id={id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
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
                <span className="truncate" title={fetched ? t.staleNotice(fetched) : undefined}>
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
  );
}

type MenuProps = {
  Item: typeof DropdownMenuItem;
  Separator: typeof DropdownMenuSeparator;
  actions: LinkCardActions;
  editable: boolean;
};

/** 카드 ⋯ 메뉴와 우클릭 메뉴의 항목 (표시 형태 항목은 editable일 때만) */
export function LinkMenuItems({ Item, Separator, actions, editable }: MenuProps) {
  const t = useMessages().editor.linkPreview;
  const r = useMessages().editor.linkReader;
  const viewGroup =
    editable && (actions.onShowAsChip || actions.onShowAsLink || actions.onShowAsEmbed);
  return (
    <>
      {actions.onRead && (
        <Item icon={<BookOpen strokeWidth={1.5} />} onSelect={actions.onRead}>
          {r.readLabel}
        </Item>
      )}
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
      {editable && actions.onShowAsEmbed && (
        <Item icon={<Frame strokeWidth={1.5} />} onSelect={actions.onShowAsEmbed}>
          {t.asEmbed}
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
