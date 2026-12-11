import * as React from "react";
import { SyncBanner } from "@/components/page/sync-banner";
import { pageHint, useConflict, useSync } from "@/features/sync";
import { checkForUpdates } from "@/features/updater";
import { openConflict } from "./conflict-nav";

/**
 * 페이지 상단 동기화 안내 (SYNC-05·SYNC-07, sync.md §6.3·§6.5·§11.1).
 * 충돌이 남은 페이지면 충돌 띠를 가장 먼저 보인다. 그다음 새 버전 앱으로 고쳐 보류한 페이지,
 * 아니면 다른 기기가 최근 3분 안에 편집한 페이지일 때 힌트를 보인다.
 * 힌트는 막지 않고, 닫으면 이 페이지에서는 다시 보이지 않는다(앱을 켠 동안).
 */
export function SyncNotice({ pageId }: { pageId: string }) {
  const conflict = useSync((s) => !!s.status?.conflicts.includes(pageId));
  // 충돌 수는 해결 화면을 연 동안에만 안다. 모르면 수 없는 문구를 쓴다 (Rust 상태는 id만 준다)
  const conflictCount = useConflict((s) => s.sessions[pageId]?.conflicts.length);
  const held = useSync((s) => !!s.status?.blocked.includes(pageId));
  // 상태를 다시 읽을 때(동기화마다) 힌트도 다시 본다
  const status = useSync((s) => s.status);
  const hint = React.useMemo(() => (status ? pageHint(pageId) : null), [status, pageId]);
  const [dismissed, setDismissed] = React.useState<ReadonlySet<string>>(() => new Set());

  if (conflict)
    return (
      <SyncBanner
        kind="conflict"
        count={conflictCount}
        onAction={() => openConflict(pageId)}
      />
    );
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
