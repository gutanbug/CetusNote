import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cancelQuitAsked, confirmQuitAsked, quitPhaseStore } from "@/features/app/lifecycle";
import { useMessages } from "@/lib/i18n";
import { useStore } from "zustand";

/**
 * 종료 확인 창 (SYS-17). ⌘Q · Ctrl+Q · Dock · 메뉴의 종료가 바로 끝나지 않게 한 번 묻는다.
 * Enter는 「종료」(처음 포커스), Esc · 취소는 그대로 남는다. 저장하는 동안은 닫을 수 없다.
 */
export function QuitConfirmDialog() {
  const m = useMessages();
  const phase = useStore(quitPhaseStore, (s) => s.phase);
  const saving = phase === "saving";
  const t = m.features.app;
  return (
    <Dialog open={phase !== "idle"} onOpenChange={(open) => !open && !saving && cancelQuitAsked()}>
      <DialogContent size="sm" showClose={!saving}>
        <DialogHeader>
          <DialogTitle>{t.quitConfirmTitle}</DialogTitle>
          <DialogDescription>{t.quitConfirmDescription}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={saving} onClick={cancelQuitAsked}>
            {m.screens.dialogs.cancel}
          </Button>
          <Button type="button" autoFocus disabled={saving} onClick={confirmQuitAsked}>
            {saving ? t.quitConfirmSaving : t.quitConfirmAction}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
