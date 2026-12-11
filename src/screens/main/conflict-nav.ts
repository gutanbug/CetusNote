import { conflictStore } from "@/features/sync";
import { openPage } from "./actions";

/** 충돌 페이지를 연다: 페이지로 가고 해결 화면을 올린다 (SYNC-07 · 배너 · 상태 목록) */
export function openConflict(pageId: string): void {
  openPage(pageId);
  void conflictStore.getState().open(pageId);
}
