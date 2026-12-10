import * as React from "react";
import { SettingsRow } from "@/components/page/settings-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { syncStore, useSync } from "@/features/sync";
import { getLocale, useMessages } from "@/lib/i18n";
import { currentPlatform, revealLabel } from "@/lib/platform-labels";
import { canReveal, revealInFinder } from "@/lib/storage/open-link";
import { isValidDeviceName } from "@/lib/storage/sync-name";
import type { SyncStatus } from "@/lib/storage/types";

/** 설정 › 동기화 탭 (SYNC-01, docs/product/sync.md §9 · §10). 원격 폴더 연결 · 이 기기 이름 · 기기 목록 · 연결 끊기 */

/** iCloud Drive 안의 폴더인가 (§10: 「이 기기에 항상 유지」 안내) */
const isICloudPath = (path: string) => path.includes("Mobile Documents/com~apple~CloudDocs");

export function SettingsSync() {
  const m = useMessages();
  const t = m.settings.sync;
  const status = useSync((s) => s.status);
  const errorCode = useSync((s) => s.errorCode);

  React.useEffect(() => {
    void syncStore.getState().load();
  }, []);

  if (!status) {
    return errorCode ? <p className="text-ui text-danger">{t.loadFailed}</p> : null;
  }
  // 연결 상태가 바뀌면 본문을 새로 그려 입력 칸의 초깃값을 맞춘다
  return <SyncBody key={status.connected ? "on" : "off"} status={status} />;
}

/** 오류 코드를 문구로. 모르는 코드는 일반 문구 */
function useErrorText() {
  const t = useMessages().settings.sync;
  return (code: string | null) =>
    code && code in t.errors ? t.errors[code as keyof typeof t.errors] : t.errors.io;
}

function SyncBody({ status }: { status: SyncStatus }) {
  const m = useMessages();
  const t = m.settings.sync;
  const probe = useSync((s) => s.probe);
  const loading = useSync((s) => s.loading);
  const errorText = useErrorText();
  const [draft, setDraft] = React.useState(status.deviceName);
  const [nameError, setNameError] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);

  /** 스토어 동작을 부르고, 실패하면 오류 문구를 토스트로 알린다 */
  const act = async (task: () => Promise<boolean>) => {
    const ok = await task();
    if (!ok) toast.error(errorText(syncStore.getState().errorCode));
    return ok;
  };

  const pick = () =>
    void act(async () => {
      await syncStore.getState().pick();
      return !syncStore.getState().errorCode;
    });

  const nameOk = isValidDeviceName(draft);
  const trimmed = draft.trim();

  const connect = async () => {
    if (!nameOk) {
      setNameError(true);
      return;
    }
    if (await act(() => syncStore.getState().connect(trimmed))) toast(t.connectedToast);
  };

  /** 연결한 뒤 이름 바꾸기: 빠져나갈 때(blur)나 Enter에 저장한다. 같거나 잘못된 이름이면 아무것도 하지 않는다 */
  const commitRename = async () => {
    if (!nameOk) {
      setNameError(true);
      return;
    }
    setNameError(false);
    if (trimmed === status.deviceName) return;
    if (await act(() => syncStore.getState().rename(trimmed))) toast(t.renamedToast);
    else if (syncStore.getState().errorCode === "sync_bad_name") setNameError(true);
  };

  const disconnect = async () => {
    setConfirming(false);
    if (await act(() => syncStore.getState().disconnect())) toast(t.disconnectedToast);
  };

  const path = status.connected ? status.remotePath : (probe?.path ?? null);
  const nameId = "sync-device-name";
  const nameErrorId = "sync-device-name-error";

  return (
    <div className="grid gap-6">
      <p role="note" className="rounded-md bg-hover px-3 py-2 text-caption text-secondary">
        {t.notice}
      </p>

      <SettingsRow name={t.folder} description={t.folderDesc} stacked>
        <div className="grid gap-2">
          {status.connected ? (
            <div className="flex items-center justify-between gap-4">
              <span className="min-w-0 font-mono text-caption break-all text-secondary">
                {status.remotePath}
              </span>
              {canReveal() && status.remotePath ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void revealInFinder(status.remotePath!)}
                >
                  {revealLabel(currentPlatform())}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-4">
              <span className="min-w-0 font-mono text-caption break-all text-secondary">
                {path ?? t.notPicked}
              </span>
              <Button variant="secondary" size="sm" loading={loading} onClick={pick}>
                {probe ? t.repick : t.pick}
              </Button>
            </div>
          )}
          {!status.connected && probe ? (
            <p className={probe.ok ? "text-caption text-secondary" : "text-caption text-danger"}>
              {probe.ok ? t.usable : probe.problem ? t.problems[probe.problem] : t.errors.io}
            </p>
          ) : null}
          {!status.connected && !probe ? (
            <p className="text-caption text-tertiary">{t.needFolder}</p>
          ) : null}
          {path && isICloudPath(path) ? (
            <p className="text-caption text-secondary">{t.icloudHint}</p>
          ) : null}
        </div>
      </SettingsRow>

      <SettingsRow name={t.deviceName} description={t.deviceNameDesc} controlId={nameId} stacked>
        <div className="grid gap-2">
          <Input
            id={nameId}
            value={draft}
            maxLength={200}
            spellCheck={false}
            aria-describedby={nameError ? `${nameId}-desc ${nameErrorId}` : `${nameId}-desc`}
            aria-invalid={nameError || undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              setNameError(false);
            }}
            onBlur={() => {
              if (status.connected) void commitRename();
              else if (!nameOk) setNameError(true);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (status.connected) void commitRename();
              else if (probe?.ok && !loading) void connect();
            }}
          />
          {nameError ? (
            <p id={nameErrorId} className="text-caption text-danger">
              {t.errors.sync_bad_name}
            </p>
          ) : null}
          {!status.connected ? (
            <div className="flex justify-end">
              <Button
                disabled={!probe?.ok || !nameOk}
                loading={loading}
                onClick={() => void connect()}
              >
                {t.connect}
              </Button>
            </div>
          ) : null}
        </div>
      </SettingsRow>

      {status.connected ? (
        <section aria-labelledby="sync-devices-title" className="grid gap-2">
          <h3
            id="sync-devices-title"
            className="pb-1 text-label font-semibold tracking-(--tracking-label) text-tertiary"
          >
            {t.devices}
          </h3>
          <ul className="grid">
            {status.devices.map((d) => (
              <li
                key={d.deviceId}
                className="flex items-baseline justify-between gap-4 border-b border-line py-2 last:border-b-0"
              >
                <span className="min-w-0 truncate text-ui text-primary">
                  {d.name}
                  {d.current ? (
                    <span className="ml-2 text-caption text-tertiary">{t.thisDevice}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-caption text-secondary tabular-nums">
                  {d.lastSeenAt
                    ? t.lastSeen(
                        new Intl.DateTimeFormat(getLocale(), {
                          dateStyle: "medium",
                          timeStyle: "short",
                        }).format(new Date(d.lastSeenAt)),
                      )
                    : t.lastSeenNever}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end pt-2">
            <Button variant="secondary" loading={loading} onClick={() => setConfirming(true)}>
              {t.disconnect}
            </Button>
          </div>
        </section>
      ) : null}

      <Dialog open={confirming} onOpenChange={(o) => !o && setConfirming(false)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t.disconnectTitle}</DialogTitle>
            <DialogDescription>{t.disconnectDesc}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
              {m.settings.common.cancel}
            </Button>
            <Button type="button" variant="danger" onClick={() => void disconnect()}>
              {t.disconnectSubmit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
