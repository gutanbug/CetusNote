import type { Tab } from "@/features/session";
import type { PageMeta } from "@/features/pages";
import { resolveMention } from "./mention-model";
import type { MainView } from "./ui-store";

/**
 * 페이지 탭 계산 (SHELL-11, 브라우저 방식 — 2026-11-19 사용자 결정).
 * 지금 탭 안에서 이동하면 그 탭이 바뀌고, 새 탭은 ⌘T · ⌘클릭 · "새 탭에서 열기"로만 생긴다.
 */
export type Tabs = { tabs: Tab[]; active: number };

export const sameTab = (a: Tab, b: Tab) =>
  a.kind === b.kind &&
  (a.kind !== "page" || a.id === (b as typeof a).id) &&
  (a.kind !== "tag" || a.tag === (b as typeof a).tag);

/** 지금 화면 → 탭. 페이지 화면인데 열린 페이지가 없으면 null */
export function tabOfView(view: MainView, activeId: string | null): Tab | null {
  if (view.kind === "home") return { kind: "home" };
  if (view.kind === "tag") return { kind: "tag", tag: view.tag };
  if (view.kind === "reminders") return null;
  return activeId ? { kind: "page", id: activeId } : null;
}

/** 지금 탭의 내용을 바꾼다(같으면 그대로) */
export function replaceActive({ tabs, active }: Tabs, tab: Tab): Tabs {
  if (!tabs.length) return { tabs: [tab], active: 0 };
  if (tabs[active] && sameTab(tabs[active]!, tab)) return { tabs, active };
  const next = [...tabs];
  next[active] = tab;
  return { tabs: next, active };
}

/** 지금 탭 바로 오른쪽에 새 탭을 열고 그리로 간다 */
export function addTab({ tabs, active }: Tabs, tab: Tab): Tabs {
  const at = tabs.length ? active + 1 : 0;
  return { tabs: [...tabs.slice(0, at), tab, ...tabs.slice(at)], active: at };
}

/**
 * 탭 닫기. 지금 탭을 닫으면 오른쪽(없으면 왼쪽) 탭으로 간다. 마지막 탭을 닫으면 홈 탭 하나가 남는다.
 */
export function closeTab({ tabs, active }: Tabs, index: number): Tabs {
  if (index < 0 || index >= tabs.length) return { tabs, active };
  const rest = tabs.filter((_, i) => i !== index);
  if (!rest.length) return { tabs: [{ kind: "home" }], active: 0 };
  const nextActive =
    index < active ? active - 1 : index === active ? Math.min(index, rest.length - 1) : active;
  return { tabs: rest, active: nextActive };
}

/**
 * 페이지 탭이 아직 열 수 있는지. 템플릿은 트리에 없어도 편집하려고 여는 페이지라 살아 있다 (PAGE-14, editTemplate).
 * 나머지는 멘션과 같은 규칙(지워짐·폴더·휴지통 조상이면 죽음)을 쓴다.
 */
export function tabOpenable(pages: Record<string, PageMeta>, id: string): boolean {
  const p = pages[id];
  if (p?.template && !p.trashedAt && p.kind !== "folder") return true;
  return resolveMention(pages, id) !== null;
}

/**
 * 열 수 없는 페이지 탭(지워짐·휴지통)을 뺀다. 지금 탭이 그런 탭이면 자리는 두고 홈 탭으로 바꾼다 —
 * 남겨 두면 없는 문서를 가리키는 「제목 없음」 탭이 탭 바에 남는다. 바뀐 것이 없으면 받은 값을 그대로 돌려준다
 */
export function pruneTabs(state: Tabs, alive: (id: string) => boolean): Tabs {
  const { tabs, active } = state;
  const dead = tabs.map((t) => t.kind === "page" && !alive(t.id));
  if (!dead.some(Boolean)) return state;
  const keep = dead.map((d, i) => !d || i === active);
  return {
    tabs: tabs
      .map((t, i): Tab => (i === active && dead[i] ? { kind: "home" } : t))
      .filter((_, i) => keep[i]),
    active: keep.slice(0, active).filter(Boolean).length,
  };
}

/**
 * 앱을 켤 때: 저장된 탭을 쓴다. 시작 화면이 홈이면 — 탭이 하나뿐이면 그 탭을 홈으로 바꾸고
 * (탭을 안 쓰는 사람에게 탭 바가 생기지 않게), 여럿이면 홈 탭으로 간다(없으면 맨 끝에 하나 연다).
 */
export function startTabs(saved: Tabs, start: "home" | "last", lastPageId: string | null): Tabs {
  const state: Tabs = saved.tabs.length
    ? saved
    : { tabs: [lastPageId ? { kind: "page", id: lastPageId } : { kind: "home" }], active: 0 };
  if (start !== "home") return state;
  if (state.tabs.length === 1) return { tabs: [{ kind: "home" }], active: 0 };
  const home = state.tabs.findIndex((t) => t.kind === "home");
  return home >= 0
    ? { ...state, active: home }
    : addTab({ ...state, active: state.tabs.length - 1 }, { kind: "home" });
}

/** ⌃Tab / ⌃⇧Tab — 끝에서 처음으로 돈다 */
export const cycleTab = ({ tabs, active }: Tabs, step: 1 | -1) =>
  tabs.length ? (active + step + tabs.length) % tabs.length : 0;

/** 같은 탭이 열려 있는 위치 (없으면 -1). 페이지·태그·홈 모두 같은 것으로 본다 */
export const indexOfTab = ({ tabs }: Tabs, tab: Tab) => tabs.findIndex((t) => sameTab(t, tab));

/**
 * 이동(사이드바·팔레트·멘션·백링크·홈 카드): 이미 다른 탭에 열린 페이지면 그 탭으로 간다(중복 탭을 만들지 않는다).
 * 아니면 지금 탭의 내용을 바꾼다.
 */
export function navigateTo(state: Tabs, tab: Tab): Tabs {
  if (tab.kind === "page") {
    const j = indexOfTab(state, tab);
    if (j >= 0 && j !== state.active) return { tabs: state.tabs, active: j };
  }
  return replaceActive(state, tab);
}

/** 새 탭(⌘T · ⌘클릭 · "새 탭에서 열기"): 이미 열린 페이지면 그 탭을 활성화하고, 아니면 오른쪽에 연다 */
export function openNewTab(state: Tabs, tab: Tab): Tabs {
  const j = tab.kind === "page" ? indexOfTab(state, tab) : -1;
  if (j >= 0) return { tabs: state.tabs, active: j };
  return addTab(state, tab);
}

/** 백그라운드 탭(⌘클릭 COLL-07): 이미 열린 페이지면 아무것도 하지 않는다 */
export function addBackgroundTab(state: Tabs, tab: Tab): Tabs {
  if (indexOfTab(state, tab) >= 0) return state;
  const before = state;
  const added = addTab(state, tab);
  return { tabs: added.tabs, active: before.tabs.length ? before.active : added.active };
}

/** 닫은 탭 기록 — 다시 열 때 원래 자리에 넣는다. 홈 탭은 적지 않는다 */
export type ClosedTab = { tab: Tab; index: number };
export const CLOSED_TABS_MAX = 20;

/** 닫은 탭을 기록 끝에 더한다(오래된 것부터 버린다) */
export function pushClosed(stack: ClosedTab[], tab: Tab | undefined, index: number): ClosedTab[] {
  if (!tab || tab.kind === "home") return stack;
  return [...stack, { tab, index }].slice(-CLOSED_TABS_MAX);
}

/**
 * ⌘⇧T 닫은 탭 다시 열기. 가장 최근에 닫은 탭부터, 열 수 없는 페이지(지워짐·휴지통)는 건너뛴다.
 * 이미 열린 페이지면 그 탭으로 간다. 홈 탭 하나만 남았으면 그 자리를 바꾼다. 다시 열 탭이 없으면 null.
 */
export function reopenClosed(
  state: Tabs,
  stack: ClosedTab[],
  alive: (id: string) => boolean,
): { state: Tabs; stack: ClosedTab[] } | null {
  const rest = [...stack];
  while (rest.length) {
    const { tab, index } = rest.pop()!;
    if (tab.kind === "page" && !alive(tab.id)) continue;
    const j = indexOfTab(state, tab);
    if (j >= 0) return { state: { tabs: state.tabs, active: j }, stack: rest };
    if (state.tabs.length === 1 && state.tabs[0]!.kind === "home")
      return { state: { tabs: [tab], active: 0 }, stack: rest };
    const at = Math.min(Math.max(index, 0), state.tabs.length);
    return {
      state: { tabs: [...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)], active: at },
      stack: rest,
    };
  }
  return null;
}

/**
 * 탭 여러 개 닫기 (SHELL-20 탭 우클릭 메뉴). keep(i)가 false인 탭을 닫는다. 지금 탭이 닫히면 `fallback` 탭으로 간다.
 * 남는 탭이 없으면 홈 탭 하나. 닫은 탭은 ⌘⇧T가 원래 자리로 되돌리도록 오른쪽부터 기록에 넣는다.
 */
function closeWhere(
  state: Tabs,
  stack: ClosedTab[],
  keep: (i: number) => boolean,
  fallback: number,
): { state: Tabs; stack: ClosedTab[] } {
  const { tabs, active } = state;
  const gone = tabs.map((_, i) => i).filter((i) => !keep(i));
  if (!gone.length) return { state, stack };
  let nextStack = stack;
  for (const i of [...gone].reverse()) nextStack = pushClosed(nextStack, tabs[i], i);
  const rest = tabs.filter((_, i) => keep(i));
  if (!rest.length) return { state: { tabs: [{ kind: "home" }], active: 0 }, stack: nextStack };
  const target = keep(active) ? active : fallback;
  const nextActive = tabs.slice(0, target).filter((_, i) => keep(i)).length;
  return { state: { tabs: rest, active: Math.min(nextActive, rest.length - 1) }, stack: nextStack };
}

/** 다른 탭 닫기 — index 탭만 남기고 그 탭으로 간다 */
export function closeOtherTabs(state: Tabs, stack: ClosedTab[], index: number) {
  if (index < 0 || index >= state.tabs.length) return { state, stack };
  const r = closeWhere(state, stack, (i) => i === index, index);
  return { state: { ...r.state, active: 0 }, stack: r.stack };
}

/** 오른쪽 탭 닫기 — 지금 탭이 닫히면 index 탭으로 간다 */
export const closeTabsToRight = (state: Tabs, stack: ClosedTab[], index: number) =>
  index < 0 || index >= state.tabs.length
    ? { state, stack }
    : closeWhere(state, stack, (i) => i <= index, index);

/** 모든 탭 닫기 — 홈 탭 하나가 남는다 */
export const closeAllTabs = (state: Tabs, stack: ClosedTab[]) =>
  closeWhere(state, stack, () => false, 0);

/**
 * 탭별 이동 기록 (SHELL-21 뒤로 · 앞으로, 브라우저 방식). 지금 탭에서 다른 곳으로 가면 떠난 곳을 back에 쌓고
 * fwd를 비운다. 저장하지 않는다(앱을 다시 켜면 빈 기록).
 */
export type TabHistory = { back: Tab[]; fwd: Tab[] };
export const TAB_HISTORY_MAX = 50;
export const emptyHistory = (): TabHistory => ({ back: [], fwd: [] });

/** from에서 다른 곳으로 갔다 */
export function recordVisit(h: TabHistory, from: Tab): TabHistory {
  const last = h.back[h.back.length - 1];
  const back = last && sameTab(last, from) ? h.back : [...h.back, from].slice(-TAB_HISTORY_MAX);
  return { back, fwd: [] };
}

/**
 * 뒤로(-1) · 앞으로(1). 갈 수 없는 곳(지워진 페이지, 다른 탭에 이미 열린 페이지 — 중복 탭을 만들지 않는다)은
 * 건너뛰고 버린다. 갈 곳이 없으면 null. `to`는 새 탭 내용, `history`는 그 탭의 새 기록.
 */
export function stepHistory(
  h: TabHistory,
  current: Tab,
  dir: -1 | 1,
  ok: (tab: Tab) => boolean,
): { to: Tab; history: TabHistory } | null {
  const from = dir === -1 ? [...h.back] : [...h.fwd];
  while (from.length) {
    const to = dir === -1 ? from.pop()! : from.shift()!;
    if (sameTab(to, current) || !ok(to)) continue;
    return dir === -1
      ? { to, history: { back: from, fwd: [current, ...h.fwd] } }
      : { to, history: { back: [...h.back, current].slice(-TAB_HISTORY_MAX), fwd: from } };
  }
  return null;
}

/**
 * 탭 수 상한을 맞춘다 — 세션은 탭을 limit개까지만 저장한다. 넘치면 지금 탭이 아닌 가장 왼쪽 탭부터 닫는다
 * (새로 연 탭이 잘려 화면과 탭 바가 어긋나지 않게). 닫은 탭은 ⌘⇧T 기록에 넣는다.
 */
export function capTabs(
  state: Tabs,
  stack: ClosedTab[],
  limit: number,
): { state: Tabs; stack: ClosedTab[] } {
  let { tabs, active } = state;
  let next = stack;
  while (tabs.length > limit && tabs.length > 1) {
    const drop = active === 0 ? 1 : 0;
    next = pushClosed(next, tabs[drop], drop);
    tabs = tabs.filter((_, i) => i !== drop);
    if (drop < active) active -= 1;
  }
  return tabs === state.tabs ? { state, stack } : { state: { tabs, active }, stack: next };
}
