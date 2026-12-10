import type { JSONContent } from "@tiptap/core";
import { toast } from "@/components/ui/toast";
import { importSummary, type ImportFailure } from "@/features/import/summary";
import { pagesStore } from "@/features/pages";
import { sessionStore } from "@/features/session";
import { msg } from "@/lib/i18n";
import { StorageError, type Page, type Storage } from "@/lib/storage";
import { getStorage } from "@/lib/storage/default";
import { ulid } from "@/lib/storage/ulid";
import { ancestors, createDocument, nearActiveParentId } from "./actions";
import { openDroppedFile } from "./open-dropped";
import { openInNewTab } from "./tabs";

/** 파일 이름에서 확장자를 뺀 문서 제목. 이름이 점으로 시작하거나 확장자만 남으면 이름 그대로 둔다 */
export function stemOf(name: string): string {
  const stem = name.replace(/\.[^.]+$/, "");
  return stem.trim() ? stem : name;
}

/**
 * 끌어 놓거나 열기 요청으로 받은 파일마다 새 문서를 만들어 새 탭으로 연다 (EDIT-50).
 * 내용은 본문 끌어 놓기(EDIT-49)와 같은 변환을 쓰고, 열 수 없는 파일은 첨부 카드로 둔다.
 * 위치는 ⌘N과 같은 폴더. 탭은 파일 순서대로 열리고 마지막 파일 탭이 활성이 된다.
 * failed는 호출하는 쪽에서 이미 실패한 파일(읽기 실패 · 상한 초과)이다. 요약 토스트에 함께 보인다.
 */
export async function openFilesInNewTabs(
  files: File[],
  failed: ImportFailure[] = [],
  storage: Storage = getStorage(),
): Promise<Page[]> {
  const parentId = nearActiveParentId();
  const made: Page[] = [];
  const failures = [...failed];
  for (const file of files) {
    // 문서 id를 먼저 정하고(그림은 이 id 폴더에 쓴다), 내용을 다 만든 뒤에야 문서를 만든다 (가져오기와 같다)
    const id = ulid();
    try {
      const content = await contentOf(file, id, storage);
      const page = createDocument(parentId, id);
      pagesStore.getState().update(page.id, {
        title: stemOf(file.name),
        content: { type: "doc", content } as Page["content"],
      });
      made.push(page);
    } catch (error) {
      // createDocument 뒤에 실패했으면 만들다 만 문서를 휴지통을 거쳐 지운다(purge는 휴지통에 든 문서만 지운다)
      if (pagesStore.getState().pages[id]) {
        pagesStore.getState().trash(id);
        // 지우지 못해도 결과에는 영향이 없다. 정리 실패로 unhandled rejection을 남기지 않는다
        pagesStore
          .getState()
          .purge(id)
          .catch(() => {});
      }
      failures.push({
        name: file.name,
        reason: error instanceof StorageError ? error.message : msg().settings.importFile.readFail,
      });
    }
  }
  if (made.length) {
    // 새 문서가 보이도록 목적지 폴더를 펼친 뒤 파일 순서대로 탭을 연다
    if (parentId) sessionStore.getState().expand(parentId, ...ancestors(parentId).map((p) => p.id));
    for (const page of made) openInNewTab(page.id);
  }
  const summary = importSummary(
    made.map((p) => pagesStore.getState().pages[p.id]?.title || msg().settings.common.untitled),
    failures,
  );
  if (summary)
    toast(summary.message, summary.description ? { description: summary.description } : undefined);
  return made;
}

/** 파일 한 개 → 문서 블록. 그림은 자산으로 옮기고, 열 수 없는 파일은 첨부 카드 한 개가 된다 */
async function contentOf(file: File, pageId: string, storage: Storage): Promise<JSONContent[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (file.type.startsWith("image/")) {
    const src = await storage.writeAsset(pageId, bytes);
    return [{ type: "image", attrs: { src } }];
  }
  const opened = await openDroppedFile(pageId, file, storage);
  if (opened?.length) return opened;
  const info = await storage.importAttachmentBytes(pageId, {
    name: file.name,
    bytes,
    mime: file.type || undefined,
  });
  return [{ type: "attachment", attrs: { ...info } }];
}
