import * as React from "react";
import { launchGate } from "@/features/app/lifecycle";
import type { ImportFailure } from "@/features/import/summary";
import { sessionStore } from "@/features/session";
import { msg } from "@/lib/i18n";
import type { Storage } from "@/lib/storage";
import { getStorage } from "@/lib/storage/default";
import { openFilesInNewTabs } from "./open-files";

/** 열기 요청 파일의 MIME 보정: 이름으로만 넘어온 그림은 종류를 알아야 그림 블록이 된다 */
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

/** 끌어 온 것에 파일이 들었는가. 페이지·텍스트 끌기(내부 드래그)는 Files가 없어 제외된다 */
export function isFileDrag(types: ArrayLike<string> | null | undefined): boolean {
  return !!types && Array.from(types).includes("Files");
}

/** 끌어 놓기가 에디터 본문 위인가 (그곳은 에디터가 인라인으로 연다 · EDIT-49) */
function inEditor(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(".ProseMirror");
}

/**
 * Dock·Finder「다음으로 열기」로 들어와 아직 가져가지 않은 파일을 새 탭으로 연다 (EDIT-50).
 * 앱이 준비되기 전에 받은 요청도 여기서 가져간다. 여러 번 불러도 한 번만 연다.
 */
export async function openPendingFiles(storage: Storage = getStorage()): Promise<void> {
  let batch;
  try {
    batch = await storage.takeOpenedFiles();
  } catch {
    return;
  }
  const files: File[] = [];
  const failed: ImportFailure[] = batch.skipped.map((name) => ({
    name,
    reason: msg().settings.importFile.readFail,
  }));
  for (const { id, name } of batch.files) {
    try {
      const bytes = await storage.readOpenedFile(id);
      const ext = name.split(".").pop()?.toLowerCase() ?? "";
      files.push(new File([bytes as BlobPart], name, { type: IMAGE_MIME[ext] ?? "" }));
    } catch {
      failed.push({ name, reason: msg().settings.importFile.readFail });
    }
  }
  if (files.length || failed.length) await openFilesInNewTabs(files, failed, storage);
}

/**
 * 창 어디든 파일을 끌어 오면 안내를 띄우고, 놓은 파일을 새 탭으로 연다 (EDIT-50).
 * 에디터 본문에 놓은 파일은 에디터가 먼저 받아 기본 동작을 막으므로 여기서는 건너뛴다.
 * 파일이 웹뷰 밖으로 이동하는 기본 동작은 창 전체에서 막는다.
 */
export function useFileDrop(): boolean {
  const [over, setOver] = React.useState(false);

  React.useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setOver(!inEditor(e.target));
    };
    const onDragLeave = (e: DragEvent) => {
      // 창 가장자리 밖으로 나갈 때만 끈다. 자식 요소를 지날 때마다 깜빡이지 않게
      if (
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth ||
        e.clientY >= window.innerHeight
      )
        setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      setOver(false);
      if (!isFileDrag(e.dataTransfer?.types) || e.defaultPrevented) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) void openFilesInNewTabs(files);
    };
    const onDragEnd = () => setOver(false);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", onDragEnd);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", onDragEnd);
    };
  }, []);

  React.useEffect(() => {
    const storage = getStorage();
    // 워크스페이스를 다 읽은 뒤에만 가져간다. 그 전에 문서를 만들면 뒤이은 페이지·세션 읽기가 덮어써
    // 문서와 탭이 사라진다(앱이 꺼진 상태에서 파일로 실행한 경우). 준비되면 onReady가 다시 부른다
    const take = () => {
      const workspace = sessionStore.getState().workspace;
      if (workspace && launchGate.isReady(workspace)) void openPendingFiles(storage);
    };
    take();
    const offReady = launchGate.onReady(take);
    const offOpened = storage.onOpenedFiles(take);
    return () => {
      offReady();
      offOpened();
    };
  }, []);

  return over;
}
