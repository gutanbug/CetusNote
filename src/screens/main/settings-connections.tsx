import * as React from "react";
import { ConnectionForm } from "@/components/page/connection-form";
import { ConnectionList } from "@/components/page/connection-list";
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
import { linkConnections, useConnections } from "@/features/links";
import type { Connection, ConnectionInput, ConnectionKind } from "@/lib/links/connections";
import { useMessages } from "@/lib/i18n";
import { openLink } from "@/lib/storage/open-link";

/** 설정 › 연결 탭 (SET-08, external-links.md §5.2). 폼은 한 번에 하나만 펼친다 */

type FormState = {
  kind: ConnectionKind;
  mode: "create" | "edit";
  id?: string;
  site?: string;
  email?: string;
};

const sameSite = (a?: string, b?: string) => {
  try {
    return !!a && !!b && new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
};

export function SettingsConnections() {
  const m = useMessages();
  const t = m.settings.connections;
  const list = useConnections((s) => s.list);
  const loaded = useConnections((s) => s.loaded);
  const loadError = useConnections((s) => s.loadError);
  const verify = useConnections((s) => s.verifyState);
  const pending = useConnections((s) => s.pending);
  const [form, setForm] = React.useState<FormState | null>(null);
  const [confirmId, setConfirmId] = React.useState<string | null>(null);

  /** 폼 열기: 이미 같은 서비스 연결이 있으면 그 연결을 수정한다 (토큰 칸은 비워 둔다) */
  const openFor = React.useCallback(
    (kind: ConnectionKind, site?: string) => {
      const existing = list.find((c) =>
        kind === "github" ? c.kind === "github" : c.kind === "atlassian" && sameSite(c.site, site),
      );
      linkConnections.getState().resetVerify();
      if (existing) {
        setForm({
          kind,
          mode: "edit",
          id: existing.id,
          site: existing.site,
          email: existing.email,
        });
      } else {
        setForm({ kind, mode: "create", site });
      }
    },
    [list],
  );

  // 「연결하기」에서 온 요청: 렌더 중에 새 요청을 한 번만 펼친다 (설정 대화상자 탭과 같은 방식). 탭을 떠나면 요청을 버린다
  const [handled, setHandled] = React.useState<typeof pending>(null);
  if (pending && pending !== handled) {
    setHandled(pending);
    openFor(pending.kind, pending.site);
  }
  React.useEffect(
    () => () => {
      linkConnections.getState().takeConnect();
    },
    [],
  );

  const onAdd = (kind: ConnectionKind) => {
    if (kind === "github" && list.some((c) => c.kind === "github")) {
      toast.error(t.githubOnce);
      return;
    }
    openFor(kind);
  };

  const onEdit = (id: string) => {
    const c = list.find((x) => x.id === id);
    if (!c) return;
    linkConnections.getState().resetVerify();
    setForm({ kind: c.kind, mode: "edit", id: c.id, site: c.site, email: c.email });
  };

  const close = () => {
    setForm(null);
    linkConnections.getState().resetVerify();
  };

  const onSave = async (input: ConnectionInput) => {
    const saved: Connection | null = await linkConnections.getState().save(input);
    if (!saved) return;
    toast(t.connectedToast(saved.account ?? saved.site ?? saved.kind));
    close();
  };

  const remove = async () => {
    if (!confirmId) return;
    const id = confirmId;
    setConfirmId(null);
    const ok = await linkConnections.getState().remove(id);
    if (!ok) {
      toast.error(t.removeFailed);
      return;
    }
    toast(t.removedToast);
    if (form?.id === id) close();
  };

  const target = list.find((c) => c.id === confirmId);

  if (loadError) return <p className="text-ui text-danger">{t.loadFailed}</p>;
  if (!loaded) return null;

  return (
    <div className="grid gap-6">
      <ConnectionList
        connections={list}
        onAdd={onAdd}
        onEdit={onEdit}
        onRemove={(id) => setConfirmId(id)}
      />
      {form ? (
        <ConnectionForm
          key={`${form.kind}-${form.id ?? "new"}-${form.site ?? ""}`}
          kind={form.kind}
          mode={form.mode}
          initial={{ id: form.id, site: form.site, email: form.email }}
          verify={verify}
          onVerify={(input) => void linkConnections.getState().verify(input)}
          onSave={(input) => void onSave(input)}
          onCancel={close}
          onOpenHelp={(url) => void openLink(url)}
        />
      ) : null}
      <Dialog open={!!target} onOpenChange={(o) => !o && setConfirmId(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t.removeTitle(target?.site ?? target?.kind ?? "")}</DialogTitle>
            <DialogDescription>{t.removeDesc}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirmId(null)}>
              {m.settings.common.cancel}
            </Button>
            <Button type="button" variant="danger" onClick={() => void remove()}>
              {t.removeSubmit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
