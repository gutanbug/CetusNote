import { launchGate } from "@/features/app/lifecycle";
import { pagesStore } from "@/features/pages";
import { sessionStore, TAB_LIMIT, type Tab } from "@/features/session";
import { openPage } from "./actions";
import {
  addBackgroundTab,
  capTabs,
  closeAllTabs,
  closeOtherTabs,
  closeTab,
  closeTabsToRight,
  emptyHistory,
  indexOfTab,
  recordVisit,
  stepHistory,
  cycleTab,
  navigateTo,
  openNewTab,
  pruneTabs,
  pushClosed,
  reopenClosed,
  startTabs,
  tabOpenable,
  tabOfView,
  type ClosedTab,
  type TabHistory,
  type Tabs,
} from "./tab-model";
import { useMainUi } from "./ui-store";

/**
 * 페이지 탭 동작 (SHELL-11). 화면에 보이는 것(useMainUi.view + session.activeId)이 늘 "지금 탭"이고,
 * 이동하면 installTabSync가 지금 탭을 고쳐 적는다. 탭을 바꾸면 그 탭의 내용을 화면에 연다(applyTab).
 * 이미 열린 페이지로 가면 새로 만들지 않고 그 탭을 활성화한다(tab-model navigateTo·openNewTab).
 */

const read = (): Tabs => {
  const s = sessionStore.getState();
  return { tabs: s.tabs, active: s.activeTab };
};
/** 탭을 고쳐 적는다. 상한을 넘으면 오래된(왼쪽) 탭부터 닫아 맞춘다. 실제로 적은 상태를 돌려준다 */
const write = (state: Tabs): Tabs => {
  const r = capTabs(state, closed, TAB_LIMIT);
  if (r.stack !== closed) setClosed(r.stack);
  sessionStore.getState().setTabs(r.state.tabs, r.state.active);
  return r.state;
};
const alive = (id: string) => tabOpenable(pagesStore.getState().pages, id);

/** 탭의 내용을 화면에 연다. 열 수 없는 페이지면 홈 */
function applyTab(tab: Tab | undefined) {
  const ui = useMainUi.getState();
  if (!tab || tab.kind === "home") ui.setView({ kind: "home" });
  else if (tab.kind === "tag") ui.setView({ kind: "tag", tag: tab.tag });
  else if (alive(tab.id)) openPage(tab.id);
  else ui.setView({ kind: "home" });
}

/** 닫은 탭 기록 (⌘⇧T). 이 창·이 워크스페이스에서만, 저장하지 않는다 */
let closed: ClosedTab[] = [];
const closedListeners = new Set<() => void>();
function setClosed(next: ClosedTab[]) {
  if (next === closed) return;
  closed = next;
  closedListeners.forEach((f) => f());
}
/** 닫은 탭 기록이 있는지 (탭 우클릭 메뉴의 "닫은 탭 다시 열기") */
export const hasClosedTabs = () => closed.length > 0;
export function subscribeClosedTabs(f: () => void) {
  closedListeners.add(f);
  return () => void closedListeners.delete(f);
}

/**
 * 탭별 이동 기록 (SHELL-21). 탭 객체를 키로 쓴다 — 탭을 옮기거나 닫았다 다시 열어도(⌘⇧T) 같은 객체라 기록이 따라간다.
 * 지금 탭의 내용이 바뀌면 새 탭 객체가 생기므로 installTabSync가 옛 기록을 넘겨준다.
 */
let histories = new WeakMap<Tab, TabHistory>();
const historyOf = (tab: Tab) => histories.get(tab) ?? emptyHistory();

/** 같은 화면을 다시 적지 않게 지금 탭을 고르는 동안은 동기화를 멈춘다 */
let ready = false;
/** 탭을 쓰고 그 내용을 여는 동안(activate) 화면→탭 동기화를 멈춘다. 옛 activeId가 새 탭을 덮어쓰지 않게 */
let muted = false;

/** 탭을 고쳐 적고 그 탭의 내용을 화면에 연다 */
function activate(state: Tabs) {
  muted = true;
  try {
    const written = write(state);
    applyTab(written.tabs[written.active]);
  } finally {
    muted = false;
  }
}

/** 워크스페이스를 연 뒤 한 번: 저장된 탭을 펴고 시작 화면(SET-02)을 따른다 */
export function initTabs() {
  const s = sessionStore.getState();
  let state = startTabs(read(), s.startScreen, s.activeId);
  // 저장된 탭 가운데 이제 없는 문서(다른 기기에서 지움 · 저장되지 못한 문서)는 뺀다. 「제목 없음」 탭으로 남지 않게.
  // 페이지 목록을 읽지 못했을 때는 건드리지 않는다(모든 탭을 지우게 된다)
  if (pagesStore.getState().loaded) state = pruneTabs(state, alive);
  activate(state);
  ready = true;
}

export function selectTab(index: number) {
  const { tabs } = read();
  if (index < 0 || index >= tabs.length) return;
  activate({ tabs, active: index });
}

/** ⌘T — 홈을 연 새 탭. 페이지를 주면 그 페이지(⌘클릭 · "새 탭에서 열기"). 이미 열린 페이지면 그 탭으로 간다 */
export function newTab(tab: Tab = { kind: "home" }) {
  activate(openNewTab(read(), tab));
}

export const openInNewTab = (pageId: string) => newTab({ kind: "page", id: pageId });

/** 지금 탭은 그대로 두고 바로 오른쪽에 페이지 탭을 연다 (COLL-07 ⌘클릭). 이미 열려 있으면 그대로 */
export function openInBackgroundTab(pageId: string) {
  write(addBackgroundTab(read(), { kind: "page", id: pageId }));
}

/** ⌘클릭(⌃클릭)이면 새 탭, 아니면 지금 탭에서 연다 */
export function openPageFrom(pageId: string, e?: { metaKey: boolean; ctrlKey: boolean } | null) {
  if (e && (e.metaKey || e.ctrlKey)) openInNewTab(pageId);
  else openPage(pageId);
}

/** 탭 닫기 (× · ⌘W · Delete). 없으면 지금 탭. 마지막 페이지 탭을 닫으면 홈이 남는다 */
export function closeTabAt(index = read().active) {
  const before = read();
  const state = closeTab(before, index);
  if (state !== before && state.tabs !== before.tabs)
    setClosed(pushClosed(closed, before.tabs[index], index));
  if (index === before.active) activate(state);
  else write(state);
  // 페이지 탭을 닫아 홈만 남으면(탭 바가 사라진다) 포커스를 홈 제목으로 옮긴다 — 닫힌 탭이 포커스를 가지고 있었다
  if (
    before.tabs[index]?.kind === "page" &&
    state.tabs.length === 1 &&
    state.tabs[0]?.kind === "home"
  ) {
    requestAnimationFrame(() => document.getElementById("home-title")?.focus());
  }
}

/** ⌘⇧T 닫은 탭 다시 열기. 다시 열 탭이 없으면 false */
export function reopenClosedTab(): boolean {
  const r = reopenClosed(read(), closed, alive);
  if (!r) return false;
  setClosed(r.stack);
  activate(r.state);
  return true;
}

/** 여러 탭을 닫은 결과를 쓴다. 지금 탭이 바뀌었으면 그 탭을 연다 */
function applyClose(before: Tabs, r: { state: Tabs; stack: ClosedTab[] }) {
  if (r.state === before) return;
  setClosed(r.stack);
  if (r.state.tabs[r.state.active] !== before.tabs[before.active]) activate(r.state);
  else write(r.state);
}

/** 다른 탭 닫기 (SHELL-20). 없으면 지금 탭만 남긴다 */
export function closeOtherTabsAt(index = read().active) {
  const before = read();
  applyClose(before, closeOtherTabs(before, closed, index));
}

/** 오른쪽 탭 닫기 (SHELL-20) */
export function closeTabsToRightOf(index = read().active) {
  const before = read();
  applyClose(before, closeTabsToRight(before, closed, index));
}

/** 모든 탭 닫기 (SHELL-20) — 홈 탭 하나가 남고(탭 바가 사라진다) 포커스는 홈 제목으로 */
export function closeAllTabsNow() {
  const before = read();
  applyClose(before, closeAllTabs(before, closed));
  requestAnimationFrame(() => document.getElementById("home-title")?.focus());
}

/**
 * 뒤로(-1) · 앞으로(1) (SHELL-21 — 마우스 뒤로·앞으로 버튼, ⌘[ · ⌘]). 지금 탭의 이동 기록을 따른다.
 * 지워진 페이지와 다른 탭에 이미 열린 페이지는 건너뛴다. 갈 곳이 없으면 false.
 */
export function goHistory(dir: -1 | 1): boolean {
  const state = read();
  const current = state.tabs[state.active];
  if (!current) return false;
  const ok = (t: Tab) => (t.kind !== "page" || alive(t.id)) && indexOfTab(state, t) < 0;
  const r = stepHistory(historyOf(current), current, dir, ok);
  if (!r) return false;
  const to = { ...r.to };
  histories.set(to, r.history);
  const tabs = [...state.tabs];
  tabs[state.active] = to;
  activate({ tabs, active: state.active });
  return true;
}

/** ⌃Tab / ⌃⇧Tab */
export const stepTab = (step: 1 | -1) => selectTab(cycleTab(read(), step));

/** ⌘1~8은 그 번호, ⌘9는 마지막 탭 */
export const selectTabByNumber = (n: number) => selectTab(n === 9 ? read().tabs.length - 1 : n - 1);

/**
 * 화면 → 지금 탭 동기화, 지워진 페이지 탭 정리. MainScreen이 한 번 건다. 등록을 풀 함수를 돌려준다.
 * 워크스페이스가 바뀌면 멈췄다가 initTabs가 다시 켠다.
 */
export function installTabSync(): () => void {
  let prev = {
    view: useMainUi.getState().view,
    activeId: sessionStore.getState().activeId,
    workspace: sessionStore.getState().workspace,
  };
  const onChange = () => {
    const view = useMainUi.getState().view;
    const { activeId, workspace } = sessionStore.getState();
    if (workspace !== prev.workspace) {
      ready = false;
      setClosed([]);
      histories = new WeakMap();
    } else if (ready && !muted && (view !== prev.view || activeId !== prev.activeId)) {
      const tab = tabOfView(view, activeId);
      if (tab) {
        const cur = read();
        const next = navigateTo(cur, tab);
        // 지금 탭의 내용이 바뀌었으면 떠난 곳을 그 탭의 이동 기록에 남긴다 (SHELL-21)
        const left = cur.tabs[cur.active];
        const arrived = next.tabs[next.active];
        if (next.active === cur.active && left && arrived && arrived !== left)
          histories.set(arrived, recordVisit(historyOf(left), left));
        if (next.tabs !== cur.tabs || next.active !== cur.active) write(next);
      }
    }
    prev = { view, activeId, workspace };
  };
  const offUi = useMainUi.subscribe(onChange);
  const offSession = sessionStore.subscribe(onChange);
  const offPages = pagesStore.subscribe((s, old) => {
    if (!ready || s.pages === old.pages) return;
    // 워크스페이스를 바꾸는 중에는 건드리지 않는다. 새 폴더의 페이지 목록으로 옛 워크스페이스의 탭을 지우게 된다
    const workspace = sessionStore.getState().workspace;
    if (!workspace || !launchGate.isReady(workspace)) return;
    const cur = read();
    const next = pruneTabs(cur, alive);
    if (next === cur) return;
    // 지금 탭의 문서가 사라졌으면 그 탭은 홈이 된다 — 화면도 홈으로 옮긴다
    if (next.tabs[next.active] !== cur.tabs[cur.active]) activate(next);
    else write(next);
  });
  return () => {
    offUi();
    offSession();
    offPages();
    ready = false;
  };
}
