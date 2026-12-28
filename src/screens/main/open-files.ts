import type { JSONContent } from "@tiptap/core";
import { toast } from "@/components/ui/toast";
import { importSummary, type ImportFailure } from "@/features/import/summary";
import { pagesStore } from "@/features/pages";
import { hashBytes, sessionStore } from "@/features/session";
import { msg } from "@/lib/i18n";
import { StorageError, type Page, type Storage } from "@/lib/storage";
import { getStorage } from "@/lib/storage/default";
import { ulid } from "@/lib/storage/ulid";
import { ancestors, createDocument, nearActiveParentId } from "./actions";
import { openDroppedFile } from "./open-dropped";
import { tabOpenable } from "./tab-model";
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
 *
 * 파일은 워크스페이스로 복사해 가져온다(원본은 그대로 — 토스트로 알린다). 이미 가져온 파일(내용 · 이름이 같다)은
 * 문서를 또 만들지 않고 그 문서를 연다 (EDIT-51). 토스트의 「새 문서로 가져오기」(force)는 그래도 새로 만든다.
 */
export function openFilesInNewTabs(
  files: File[],
  failed: ImportFailure[] = [],
  storage: Storage = getStorage(),
  options: { force?: boolean } = {},
): Promise<Page[]> {
  // 한 번에 한 묶음씩 처리한다. 빠르게 두 번 놓으면 두 묶음이 「이미 가져왔나」 확인을 함께 지나 같은 문서가 둘 생긴다
  const run = importing.then(() => importFiles(files, failed, storage, options));
  importing = run.catch(() => {});
  return run;
}

/** 앞선 묶음이 끝나기를 기다리는 줄 */
let importing: Promise<unknown> = Promise.resolve();

async function importFiles(
  files: File[],
  failed: ImportFailure[],
  storage: Storage,
  { force = false }: { force?: boolean },
): Promise<Page[]> {
  const parentId = nearActiveParentId();
  const made: Page[] = [];
  const failures = [...failed];
  /** 이미 가져온 파일과 그 문서 */
  const known: { file: File; pageId: string }[] = [];
  for (const file of files) {
    const hash = await hashBytes(await file.arrayBuffer()).catch(() => null);
    if (hash && !force) {
      const pageId = sessionStore.getState().importedPageOf(hash, file.name);
      // 탭으로 열 수 있는 문서만(지워졌거나 조상이 휴지통에 있으면 새로 가져온다)
      if (pageId && tabOpenable(pagesStore.getState().pages, pageId)) {
        known.push({ file, pageId });
        continue;
      }
    }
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
      if (hash) sessionStore.getState().rememberImported({ hash, name: file.name, pageId: id });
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
  // 이미 가져온 파일은 그 문서의 탭으로 간다(없으면 새 탭). 새로 만든 문서가 있으면 그 탭이 활성으로 남는다
  if (known.length) {
    const last = made[made.length - 1];
    for (const k of known) openInNewTab(k.pageId);
    if (last) openInNewTab(last.id);
    const t = msg().features.import;
    toast(known.length === 1 ? t.alreadyOne(known[0]!.file.name) : t.alreadyMany(known.length), {
      action: {
        label: t.importAsNew,
        onClick: () =>
          void openFilesInNewTabs(
            known.map((k) => k.file),
            [],
            storage,
            { force: true },
          ),
      },
    });
  }
  const summary = importSummary(
    made.map((p) => pagesStore.getState().pages[p.id]?.title || msg().settings.common.untitled),
    failures,
  );
  if (summary) {
    // 복사해 가져왔다는 것을 알린다 — 원본 파일은 건드리지 않는다
    const copied = made.length ? msg().features.import.copiedNote : undefined;
    const description = [copied, summary.description].filter(Boolean).join(" · ");
    toast(summary.message, description ? { description } : undefined);
  }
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
