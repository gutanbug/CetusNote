/**
 * 동기화 앞뒤의 저장·다시 읽기 순서 (SYNC-08). 앱 싱글턴을 직접 잡지 않고 포트로 받아 테스트한다.
 */

/** 동기화 결과 중 메타·알림 파일을 다시 썼는지 알리는 값 */
export type SyncFileFlags = { metaChanged?: boolean; remindersChanged?: boolean };

export type MetaReloadPort = {
  flushPending(): Promise<boolean>;
  reloadExternal(): Promise<boolean>;
};

export type RemindersReloadPort = { load(): Promise<void> };

/**
 * 동기화 직전 저장: 페이지 → 메타 → 알림 순서로 모두 쓴다. 한 단계가 실패해도 나머지는 계속 쓰고,
 * 하나라도 실패하면 false (동기화를 시작하지 않는다)
 */
export async function flushBeforeSync(steps: {
  pages: () => Promise<boolean>;
  meta: () => Promise<boolean>;
  reminders: () => Promise<boolean>;
}): Promise<boolean> {
  const pages = await steps.pages();
  const meta = await steps.meta();
  const reminders = await steps.reminders();
  return pages && meta && reminders;
}

/**
 * 동기화가 메타·알림 파일을 바꿨으면 화면이 다시 읽는다.
 * 메타는 대기 쓰기가 있으면 reloadExternal이 거절하므로, 한 번 쓰고 다시 시도한다.
 */
export async function reloadAfterSync(
  flags: SyncFileFlags,
  meta: MetaReloadPort,
  reminders: RemindersReloadPort,
): Promise<void> {
  if (flags.metaChanged && !(await meta.reloadExternal())) {
    await meta.flushPending();
    await meta.reloadExternal();
  }
  if (flags.remindersChanged) await reminders.load();
}
