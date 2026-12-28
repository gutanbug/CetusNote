import { PageTabs, type PageTabItem } from "@/components/shell/page-tabs";
import { displayTitle } from "@/features/pages/title";
import { usePages } from "@/features/pages";
import { useSession, type Tab } from "@/features/session";
import { hasOverlayTitleBar } from "@/lib/platform";
import * as React from "react";
import {
  closeAllTabsNow,
  closeOtherTabsAt,
  closeTabAt,
  closeTabsToRightOf,
  hasClosedTabs,
  newTab,
  reopenClosedTab,
  selectTab,
  subscribeClosedTabs,
} from "./tabs";
import { useTabBarVisible } from "./use-tab-bar";
import { useMessages } from "@/lib/i18n";

/**
 * 탭의 React key. 자리(인덱스)가 아니라 탭 객체에 번호를 붙인다 — 탭 하나를 닫아도 나머지 탭이 다시 만들어지지 않는다
 * (포커스 · 열린 메뉴가 흔들리지 않게). 탭 객체는 옮기거나 닫아도 그대로고, 그 탭 안에서 이동할 때만 바뀐다
 */
const tabKeys = new WeakMap<Tab, string>();
let nextTabKey = 0;
function keyOf(tab: Tab): string {
  let key = tabKeys.get(tab);
  if (!key) tabKeys.set(tab, (key = `t${nextTabKey++}`));
  return key;
}

/** 열린 탭 (SHELL-11) — 탭마다 지금 제목·아이콘을 읽는다 */
export function TabsBar() {
  const m = useMessages();
  const visible = useTabBarVisible();
  const tabs = useSession((s) => s.tabs);
  const active = useSession((s) => s.activeTab);
  const collapsed = useSession((s) => s.sidebarCollapsed);
  // 탭 이름은 구조(제목·종류)만 쓴다 (SYS-10)
  const pages = usePages((s) => s.structure);
  const canReopen = React.useSyncExternalStore(subscribeClosedTabs, hasClosedTabs);
  if (!visible) return null;

  const item = (t: Tab): PageTabItem => {
    const key = keyOf(t);
    if (t.kind === "home") return { key, kind: "home", title: m.screens.tabs.home };
    if (t.kind === "tag") return { key, kind: "tag", title: `#${t.tag}` };
    const p = pages[t.id];
    return { key, kind: "page", title: p ? displayTitle(p) : m.screens.untitled, emoji: p?.icon };
  };

  return (
    <PageTabs
      items={tabs.map(item)}
      activeIndex={active}
      onSelect={selectTab}
      onClose={closeTabAt}
      onAdd={() => newTab()}
      menu={{
        onCloseOthers: closeOtherTabsAt,
        onCloseRight: closeTabsToRightOf,
        onCloseAll: closeAllTabsNow,
        onReopenClosed: () => void reopenClosedTab(),
        canReopenClosed: canReopen,
      }}
      titleBar={hasOverlayTitleBar() ? (collapsed ? "inset" : "drag") : undefined}
    />
  );
}
