import { atlassianHtmlToDoc, isEmptyDoc, siteBaseOf } from "@/components/editor/atlassian-content";
import type { ImageSource } from "@/components/editor/image";
import { NoteEditor } from "@/components/editor/note-editor";
import { LinkReader, type LinkReaderComment } from "@/components/editor/link-reader";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { LinkContent } from "@/components/editor/link-preview-host";
import { linkPreviewHost, linkReader, useLinkReader } from "@/features/links";
import { useMessages } from "@/lib/i18n";
import type { LinkSearchFailReason } from "@/lib/links/search";
import { snapshotLabel } from "@/lib/links/snapshot";
import type { LinkSnapshot } from "@/lib/links/types";
import { getStorage } from "@/lib/storage/default";
import { openLink } from "@/lib/storage/open-link";
import type { JSONContent } from "@tiptap/core";
import * as React from "react";

/**
 * 외부 링크 읽기 창 (EDIT-47). 링크 호스트의 `openReader` 요청을 받아 대화상자를 연다.
 * 요청마다 새 패널을 만든다(key = seq), 그래서 늦게 온 이전 응답은 무시된다.
 */
export function LinkReaderDialog() {
  const request = useLinkReader((s) => s.request);
  const close = useLinkReader((s) => s.close);
  return (
    <Dialog open={!!request} onOpenChange={(next) => !next && close()}>
      {request ? (
        <LinkReaderPanel key={request.seq} url={request.url} onImport={request.onImport} />
      ) : null}
    </Dialog>
  );
}

type ReaderData =
  | { status: "loading" }
  | { status: "failed"; reason: LinkSearchFailReason }
  | {
      status: "ready";
      snapshot: LinkSnapshot;
      html: string;
      doc: JSONContent;
      empty: boolean;
      comments: { id: string; author?: string; created?: string; html: string; doc: JSONContent }[];
    };

function LinkReaderPanel({
  url,
  onImport,
}: {
  url: string;
  onImport?: (content: LinkContent) => void;
}) {
  const m = useMessages();
  const r = m.editor.linkReader;
  const [data, setData] = React.useState<ReaderData>({ status: "loading" });
  const [attempt, setAttempt] = React.useState(0);

  // 주소나 다시 시도할 때마다 읽는다. 떠난 응답은 버린다
  React.useEffect(() => {
    let alive = true;
    const base = siteBaseOf(url);
    getStorage()
      .readLink(url)
      .then((result) => {
        if (!alive) return;
        if (!result.ok) {
          setData({ status: "failed", reason: result.reason });
          return;
        }
        const doc = atlassianHtmlToDoc(result.html, { base, mode: "view" });
        setData({
          status: "ready",
          snapshot: result.snapshot,
          html: result.html,
          doc,
          empty: isEmptyDoc(doc),
          comments: (result.comments ?? []).map((c, i) => ({
            id: String(i),
            author: c.author,
            created: c.created,
            html: c.html,
            doc: atlassianHtmlToDoc(c.html, { base, mode: "view" }),
          })),
        });
      })
      .catch(() => {
        if (alive) setData({ status: "failed", reason: "network" });
      });
    return () => {
      alive = false;
    };
  }, [url, attempt]);

  const images = React.useMemo<ImageSource>(
    () => ({
      load: async (src) => {
        const result = await getStorage().fetchLinkImage(src);
        if (!result.ok) throw new Error(result.reason);
        return result.dataUrl;
      },
      upload: () => Promise.reject(new Error(r.imageFailed)),
      pick: async () => null,
    }),
    [r.imageFailed],
  );

  const ready = data.status === "ready" ? data : null;
  const label = ready ? snapshotLabel(ready.snapshot) : url;

  const comments: LinkReaderComment[] | undefined = ready?.comments.map((c, i) => ({
    id: c.id,
    author: c.author,
    created: c.created,
    body: (
      <NoteEditor
        content={c.doc}
        editable={false}
        label={r.commentBy(c.author ?? r.commentAuthorFallback, i + 1)}
        images={images}
        spellCheck={false}
      />
    ),
  }));

  const importNote =
    onImport && ready
      ? () => {
          const imported = atlassianHtmlToDoc(ready.html, {
            base: siteBaseOf(url),
            mode: "import",
          });
          onImport({ url, snapshot: ready.snapshot, doc: imported });
          linkReader.getState().close();
          toast(r.imported);
        }
      : undefined;

  return (
    <DialogContent
      size="xl"
      scrollable
      // 첫 포커스는 동작 줄의 첫 버튼으로 — 본문 첫 링크에 가면 Enter 한 번에 원문이 열린다
      onOpenAutoFocus={(e) => {
        const first = (e.target as HTMLElement | null)?.querySelector<HTMLElement>(
          '[data-slot="link-reader-actions"] button',
        );
        if (!first) return;
        e.preventDefault();
        first.focus();
      }}
    >
      <LinkReader
        url={url}
        snapshot={ready?.snapshot ?? null}
        status={data.status}
        reason={data.status === "failed" ? data.reason : undefined}
        empty={ready?.empty ?? false}
        body={
          ready && !ready.empty ? (
            <NoteEditor
              content={ready.doc}
              editable={false}
              label={label}
              images={images}
              spellCheck={false}
            />
          ) : undefined
        }
        comments={comments}
        onOpen={() => void openLink(url)}
        onRetry={() => {
          setData({ status: "loading" });
          setAttempt((n) => n + 1);
        }}
        onConnect={() => {
          linkPreviewHost.connect(url);
          linkReader.getState().close();
        }}
        onCopyLink={() => linkPreviewHost.copy(url)}
        onImport={importNote}
      />
    </DialogContent>
  );
}
