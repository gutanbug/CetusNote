import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import {
  attachmentErrorMessage,
  openAttachmentConfirmed,
  openConfirmStore,
  revealAttachment,
} from "@/features/attachments";
import { useMessages } from "@/lib/i18n";
import { currentPlatform, revealLabel } from "@/lib/platform-labels";
import { useStore } from "zustand";

/**
 * 실행될 수 있는 첨부를 열기 전에 묻는다. 「Finder에서 보기」가 기본 버튼이다.
 * 열기 요청은 `openAttachment`가 만들고, 여기서는 고른 동작만 실행한다.
 */
export function ExecutableAttachmentDialog() {
  const path = useStore(openConfirmStore, (s) => s.path);
  const close = useStore(openConfirmStore, (s) => s.close);
  const m = useMessages();

  // 고르면 바로 닫고 실행한다. 실패는 토스트로 알린다
  const run = (task: (p: string) => Promise<void>) => {
    if (!path) return;
    close();
    task(path).catch((e: unknown) => toast.error(attachmentErrorMessage(e)));
  };

  return (
    <Dialog
      open={!!path}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{m.screens.dialogs.executable.title}</DialogTitle>
          <DialogDescription>{m.screens.dialogs.executable.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {m.screens.dialogs.cancel}
          </Button>
          <Button variant="secondary" onClick={() => run(openAttachmentConfirmed)}>
            {m.screens.dialogs.executable.open}
          </Button>
          <Button onClick={() => run(revealAttachment)}>{revealLabel(currentPlatform())}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
