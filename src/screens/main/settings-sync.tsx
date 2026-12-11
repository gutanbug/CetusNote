import * as React from "react";
import { SettingsRow } from "@/components/page/settings-row";
import { Button } from "@/components/ui/button";
import { ChoiceCards } from "@/components/ui/choice-card";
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
import { APPLY_FAILED, syncNowAndNotify, syncStore, useSync } from "@/features/sync";
import { getLocale, useMessages } from "@/lib/i18n";
import { currentPlatform, revealLabel } from "@/lib/platform-labels";
import { canReveal, revealInFinder } from "@/lib/storage/open-link";
import { DeviceRow } from "@/components/page/device-row";
import { isInactive } from "@/features/sync/inactive";
import { isValidDeviceName } from "@/lib/storage/sync-name";
import type { SyncStatus } from "@/lib/storage/types";

/** 설정 › 동기화 탭 (SYNC-01·02·03, docs/product/sync.md §9 · §10). 원격 폴더 연결 · 이 기기 이름 · 지금 동기화 · 기기 목록 · 연결 끊기 */

/** iCloud Drive 안의 폴더인가 (§10: 「이 기기에 항상 유지」 안내) */
const isICloudPath = (path: string) => path.includes("Mobile Documents/com~apple~CloudDocs");

/** 기존 워크스페이스 대신 새로 만드는 선택지 값 (ULID와 겹치지 않는다) */
const NEW_WORKSPACE = "new";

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
  /** 목록에서 빼는 중인 기기 (SYNC-08) */
  const [removingId, setRemovingId] = React.useState<string | null>(null);
  const devicesTitleRef = React.useRef<HTMLHeadingElement>(null);
  /** 「오래 쓰지 않음」을 판단할 시각 (화면을 열 때 한 번) */
  const [now] = React.useState(() => Date.now());
  /** 원격 워크스페이스 선택 (고르지 않으면 첫 번째 워크스페이스에 합류한다) */
  const [picked, setPicked] = React.useState<string | null>(null);
  /** 처음 맞추기 확인 창. 연결했는데 아직 맞추지 않았으면 열어 두고, 닫으면 버튼 줄을 보인다 */
  // 앱을 켠 동안 워크스페이스마다 한 번만 저절로 연다. 「나중에」 뒤에는 버튼 줄로만 연다
  const [firstOpen, setFirstOpen] = React.useState(() => {
    const auto =
      status.connected && !status.initialized && !firstPrompted.has(status.workspaceId ?? "");
    if (auto) firstPrompted.add(status.workspaceId ?? "");
    return auto;
  });

  /** 스토어 동작을 부르고, 실패하면 오류 문구를 토스트로 알린다 */
  const act = async (task: () => Promise<boolean>) => {
    const ok = await task();
    if (!ok) toast.error(errorText(syncStore.getState().errorCode));
    return ok;
  };

  const pick = () => {
    setPicked(null);
    void act(async () => {
      await syncStore.getState().pick();
      return !syncStore.getState().errorCode;
    });
  };

  const nameOk = isValidDeviceName(draft);
  const trimmed = draft.trim();
  const workspaces = probe?.ok ? probe.workspaces : [];
  const choice = picked ?? workspaces[0]?.workspaceId ?? NEW_WORKSPACE;
  const joinId = workspaces.some((w) => w.workspaceId === choice) ? choice : null;

  const connect = async () => {
    if (!nameOk) {
      setNameError(true);
      return;
    }
    if (await act(() => syncStore.getState().connect(trimmed, joinId))) toast(t.connectedToast);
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

  /** 기기 목록에서 한 대를 뺀다 (SYNC-08). 확인 창은 DeviceRow가 연다 */
  const removeDevice = async (deviceId: string) => {
    setRemovingId(deviceId);
    const ok = await act(() => syncStore.getState().removeDevice(deviceId));
    setRemovingId(null);
    if (!ok) return;
    toast(t.deviceRemovedToast);
    // 행이 사라지므로 키보드 포커스를 목록 제목으로 옮긴다
    devicesTitleRef.current?.focus();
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

      {!status.connected && workspaces.length > 0 ? (
        <SettingsRow name={t.workspace} description={t.workspaceDesc} stacked>
          <ChoiceCards
            label={t.workspace}
            columns={2}
            value={choice}
            onValueChange={setPicked}
            options={[
              ...workspaces.map((w) => ({
                value: w.workspaceId,
                title: t.joinWorkspace(w.name ?? t.workspace),
                description: t.joinDevices(w.devices.join(", ")),
              })),
              { value: NEW_WORKSPACE, title: t.newWorkspace, description: t.newWorkspaceDesc },
            ]}
          />
        </SettingsRow>
      ) : null}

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

      {status.connected && status.initialized ? <SyncNowRow status={status} /> : null}

      {status.connected ? (
        <section aria-labelledby="sync-devices-title" className="grid gap-2">
          <h3
            ref={devicesTitleRef}
            tabIndex={-1}
            id="sync-devices-title"
            className="pb-1 text-label font-semibold tracking-(--tracking-label) text-tertiary"
          >
            {t.devices}
          </h3>
          <ul className="grid">
            {status.devices.map((d) => (
              <DeviceRow
                key={d.deviceId}
                name={d.name}
                current={d.current}
                lastSeenLabel={
                  d.lastSeenAt ? t.lastSeen(formatWhen(d.lastSeenAt)) : t.lastSeenNever
                }
                inactive={isInactive(d.lastSeenAt, now)}
                removing={removingId === d.deviceId}
                onRemove={() => void removeDevice(d.deviceId)}
              />
            ))}
          </ul>
          <div className="flex justify-end pt-2">
            <Button variant="secondary" loading={loading} onClick={() => setConfirming(true)}>
              {t.disconnect}
            </Button>
          </div>
        </section>
      ) : null}

      {status.connected && !status.initialized && !firstOpen ? (
        <SettingsRow name={t.firstSync} description={t.firstSyncDesc}>
          <Button variant="secondary" size="sm" onClick={() => setFirstOpen(true)}>
            {t.firstSync}
          </Button>
        </SettingsRow>
      ) : null}

      {status.connected && !status.initialized ? (
        <FirstSyncDialog open={firstOpen} onClose={() => setFirstOpen(false)} />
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

/** 날짜·시각 표시 (기기 목록·마지막 동기화) */
const formatWhen = (iso: string) =>
  new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(iso),
  );

/** 지금 동기화 (SYNC-03): 받기 → 올리기. 결과는 토스트로 알린다. 같은 동작을 ⌘K 명령과 자동 시점(SYNC-04)도 쓴다 */
function SyncNowRow({ status }: { status: SyncStatus }) {
  const t = useMessages().settings.sync;
  const syncing = useSync((s) => s.syncing);
  const loading = useSync((s) => s.loading);

  const start = () => syncNowAndNotify();

  return (
    <SettingsRow
      name={t.syncNow}
      description={t.syncNowDesc(status.lastSyncAt ? formatWhen(status.lastSyncAt) : null)}
    >
      <Button
        variant="secondary"
        size="sm"
        loading={syncing}
        disabled={loading || syncing}
        onClick={() => void start()}
      >
        {t.syncNow}
      </Button>
    </SettingsRow>
  );
}

/** 처음 맞추기 창을 저절로 연 워크스페이스 (앱을 켠 동안) */
const firstPrompted = new Set<string>();

/** 처음 맞추기 확인 창 (SYNC-02, docs/product/sync.md §9). 열면 계획을 읽고, 확인하면 저장 → 실행 → 반영 순서로 한다 */
function FirstSyncDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useMessages().settings.sync;
  const plan = useSync((s) => s.firstPlan);
  const loading = useSync((s) => s.loading);
  const errorCode = useSync((s) => s.errorCode);
  const errorText = useErrorText();

  React.useEffect(() => {
    if (open) void syncStore.getState().plan();
  }, [open]);

  const start = async () => {
    const result = await syncStore.getState().runFirst(t.conflictSuffix);
    if (!result) {
      toast.error(errorText(syncStore.getState().errorCode));
      onClose();
      return;
    }
    toast(t.firstDone(result));
    if (result.backup) toast(t.firstBackup);
    if (syncStore.getState().errorCode === APPLY_FAILED) toast.error(errorText(APPLY_FAILED));
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !loading && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{plan ? t.firstTitle[plan.mode] : t.firstSync}</DialogTitle>
          <DialogDescription aria-live="polite">
            {plan
              ? t.firstCounts(plan.localPages, plan.remotePages)
              : errorCode
                ? errorText(errorCode)
                : t.firstLoading}
          </DialogDescription>
        </DialogHeader>
        {plan ? <p className="text-ui text-secondary">{t.firstModeDesc[plan.mode]}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={loading} onClick={onClose}>
            {t.firstLater}
          </Button>
          <Button
            type="button"
            loading={loading}
            disabled={!plan || loading}
            onClick={() => void start()}
          >
            {t.firstStart}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
