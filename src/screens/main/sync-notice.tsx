import * as React from "react";
import { SyncBanner } from "@/components/page/sync-banner";
import { pageHint, useSync } from "@/features/sync";
import { checkForUpdates } from "@/features/updater";

/**
 * 페이지 상단 동기화 안내 (SYNC-05, sync.md §6.3·§6.5).
 * 새 버전 앱으로 고쳐 보류한 페이지면 그것을, 아니면 다른 기기가 최근 3분 안에 편집한 페이지일 때 힌트를 보인다.
 * 힌트는 막지 않고, 닫으면 이 페이지에서는 다시 보이지 않는다(앱을 켠 동안).
 */
export function SyncNotice({ pageId }: { pageId: string }) {
  const held = useSync((s) => !!s.status?.blocked.includes(pageId));
  // 상태를 다시 읽을 때(동기화마다) 힌트도 다시 본다
  const status = useSync((s) => s.status);
  const hint = React.useMemo(() => (status ? pageHint(pageId) : null), [status, pageId]);
  const [dismissed, setDismissed] = React.useState<ReadonlySet<string>>(() => new Set());

  if (held) return <SyncBanner kind="held" onAction={() => void checkForUpdates()} />;
  if (!hint || dismissed.has(pageId)) return null;
  return (
    <SyncBanner
      kind="recent-edit"
      deviceName={hint.deviceName}
      onDismiss={() => setDismissed((d) => new Set(d).add(pageId))}
    />
  );
}
