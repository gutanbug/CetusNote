import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatAgo } from "@/lib/format-date";
import { useMessages } from "@/lib/i18n";
import { fallbackLabel } from "@/lib/links/parse-url";
import type { LinkSearchFailReason } from "@/lib/links/search";
import { snapshotLabel } from "@/lib/links/snapshot";
import type { LinkSnapshot, LinkState } from "@/lib/links/types";
import { cn } from "@/lib/utils";
import { LinkInfo, LinkTile, useLinkMeta } from "./link-body";

export type LinkReaderStatus = "loading" | "ready" | "failed";

/** Jira 댓글 한 개. 본문은 화면이 읽기 전용 편집기로 그려 넘긴다 */
export type LinkReaderComment = {
  id: string;
  author?: string;
  /** 작성 시각 (ISO) */
  created?: string;
  body: ReactNode;
};

export type LinkReaderProps = {
  url: string;
  /** 헤더에 그릴 스냅숏. 읽기 전에는 카드의 것이거나 null */
  snapshot: LinkSnapshot | null;
  status: LinkReaderStatus;
  /** status가 failed일 때의 이유 */
  reason?: LinkSearchFailReason;
  /** ready인데 본문이 비었을 때 */
  empty?: boolean;
  /** 본문 슬롯 (읽기 전용 NoteEditor) */
  body?: ReactNode;
  /** Jira 댓글 목록. 없거나 비면 댓글 영역이 없다 */
  comments?: LinkReaderComment[];
  /** 원본 열기 (항상) */
  onOpen: () => void;
  /** 다시 시도 (실패 중 재시도할 수 있는 이유일 때) */
  onRetry?: () => void;
  /** 연결하기 (unauthorized) */
  onConnect?: () => void;
  onCopyLink?: () => void;
  /** 노트로 가져오기. 없으면 버튼이 보이지 않는다 */
  onImport?: () => void;
  /** 기준 시각 (스토리·테스트) */
  now?: Date;
  className?: string;
};

/** 가져오기 실패 이유 → 카드와 같은 상태 (문구와 아이콘을 카드와 맞춘다) */
function failState(reason: LinkSearchFailReason | undefined): LinkState {
  if (reason === "unauthorized") return "unauthorized";
  if (reason === "forbidden") return "forbidden";
  if (reason === "notFound") return "notFound";
  return "error";
}

/**
 * ED-LinkReader — Jira · Confluence 항목을 대화상자 안에서 읽는 창 (EDIT-47).
 * 대화상자 안(UI-Dialog, scrollable)에 놓인다. 헤더는 카드와 같다(아이콘 · 식별자 · 제목 · 상태 · 요약 · 서비스와 시각).
 * 본문 · 댓글은 화면이 그린 노드를 받는다 — 이 컴포넌트는 HTML을 다루지 않는다.
 * 실패하면 카드와 같은 이유 문구와 다음 행동(연결하기 · 다시 시도)을 보이고, 「원본 열기」는 늘 있다.
 */
export function LinkReader({
  url,
  snapshot,
  status,
  reason,
  empty = false,
  body,
  comments,
  onOpen,
  onRetry,
  onConnect,
  onCopyLink,
  onImport,
  now,
  className,
}: LinkReaderProps) {
  const m = useMessages();
  const t = m.editor.linkPreview;
  const r = m.editor.linkReader;

  const state: LinkState = status === "failed" ? failState(reason) : "resolved";
  const meta = useLinkMeta({ url, snapshot, fetchedAt: null, state, now });
  const label = snapshot ? snapshotLabel(snapshot) : fallbackLabel(meta.target, url);
  const retryable = reason !== "unauthorized" && reason !== "forbidden" && reason !== "notFound";

  return (
    <div
      data-slot="link-reader"
      data-status={status}
      className={cn("grid min-w-0 gap-4", className)}
    >
      <DialogTitle className="sr-only">{status === "loading" ? r.loadingBody : label}</DialogTitle>
      <DialogDescription className="sr-only">{url}</DialogDescription>

      <div className="flex min-w-0 items-start gap-3 pr-8">
        <LinkTile glyph={meta.glyph} state={state} blocked={meta.blocked} />
        <LinkInfo meta={meta} state={state} fullTitle />
      </div>

      {status === "loading" ? (
        <div role="status" aria-busy className="grid gap-2 py-2">
          <span className="sr-only">{r.loadingBody}</span>
          <span aria-hidden className="block h-3 w-full rounded-xs bg-hover" />
          <span aria-hidden className="block h-3 w-5/6 rounded-xs bg-hover" />
          <span aria-hidden className="block h-3 w-2/3 rounded-xs bg-hover" />
        </div>
      ) : status === "failed" ? (
        reason === "unauthorized" && onConnect ? (
          <div>
            <Button size="sm" variant="secondary" onClick={onConnect}>
              {t.connect}
            </Button>
          </div>
        ) : retryable && onRetry ? (
          <div>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {t.retry}
            </Button>
          </div>
        ) : null
      ) : empty ? (
        <p className="text-ui text-tertiary">{r.empty}</p>
      ) : (
        // 넓은 표 · 코드 · 그림은 에디터가 자기 칸 안에서 가로로 스크롤한다(editor.css tableWrapper 등)
        <div data-slot="link-reader-body" className="min-w-0">
          {body}
        </div>
      )}

      {status === "ready" && comments && comments.length > 0 ? (
        <section
          aria-label={r.commentsLabel}
          data-slot="link-reader-comments"
          className="grid gap-3 border-t border-line pt-4"
        >
          <h3 className="text-caption font-medium text-secondary">{r.comments(comments.length)}</h3>
          <ul className="grid gap-4">
            {comments.map((c) => (
              <li key={c.id} className="grid min-w-0 gap-1.5">
                <p className="flex min-w-0 items-baseline gap-2 text-caption text-tertiary">
                  <span className="truncate font-medium text-secondary">
                    {c.author ?? r.commentAuthorFallback}
                  </span>
                  {c.created ? (
                    <time dateTime={c.created} className="shrink-0">
                      {formatAgo(c.created, now)}
                    </time>
                  ) : null}
                </p>
                <div className="min-w-0">{c.body}</div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 동작 줄은 스크롤해도 아래에 붙어 있다 (긴 본문에서도 바로 닿게). 대화상자를 열면 첫 버튼이 포커스를 받는다 */}
      <div
        data-slot="link-reader-actions"
        className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-elevated px-6 pt-4 pb-6"
      >
        {onCopyLink ? (
          <Button size="sm" variant="ghost" onClick={onCopyLink}>
            {t.copyLink}
          </Button>
        ) : null}
        <Button size="sm" variant={onImport ? "secondary" : "primary"} onClick={onOpen}>
          {t.open}
        </Button>
        {onImport ? (
          <Button size="sm" variant="primary" onClick={onImport}>
            {r.importNote}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
