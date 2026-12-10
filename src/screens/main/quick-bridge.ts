import { useEffect } from "react";
import { listenAppEvent } from "@/lib/storage/quick-events";
import { remindersStore } from "@/features/reminders";
import { metaStore } from "@/features/meta";
import { pagesStore } from "@/features/pages";
import { openPageLink } from "./actions";

/**
 * 빠른 입력 창(QN-03)과의 연결. 빠른 입력이 페이지를 열어 달라고 하면 연다,
 * 빠른 입력이 알림·메모·페이지를 쓰면 메인 창의 스토어를 다시 읽는다.
 */
export function useQuickBridge() {
  useEffect(() => {
    const subs = [
      listenAppEvent<{ id: string }>("quick://open-page", ({ id }) => openPageLink(id)),
      listenAppEvent("reminders://changed", () => void remindersStore.getState().load()),
      listenAppEvent("quick://changed", () => {
        // load()는 저장 대기분을 버린다. 메인 창에서 고친 내용을 먼저 쓴 뒤 다시 읽는다
        // (메타 쓰기는 디스크의 빠른 메모를 합쳐 쓰므로 빠른 입력 창의 메모를 덮지 않는다)
        void metaStore
          .getState()
          .flush()
          .finally(() => metaStore.getState().load());
        void pagesStore
          .getState()
          .flushAll()
          .finally(() => pagesStore.getState().load());
      }),
    ];
    return () => {
      subs.forEach((p) => void p.then((off) => off()));
    };
  }, []);
}
