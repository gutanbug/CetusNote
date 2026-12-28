import type { Tab } from "@/features/session";
import { describe, expect, it } from "vitest";
import {
  addBackgroundTab,
  addTab,
  capTabs,
  closeAllTabs,
  closeOtherTabs,
  closeTab,
  closeTabsToRight,
  emptyHistory,
  recordVisit,
  stepHistory,
  cycleTab,
  navigateTo,
  openNewTab,
  pruneTabs,
  pushClosed,
  reopenClosed,
  replaceActive,
  startTabs,
  tabOfView,
  tabOpenable,
} from "./tab-model";

const p = (id: string): Tab => ({ kind: "page", id });
const home: Tab = { kind: "home" };
const ids = (tabs: Tab[]) => tabs.map((t) => (t.kind === "page" ? t.id : t.kind));

describe("페이지 탭 (SHELL-11)", () => {
  it("지금 탭 안에서 이동하면 그 탭이 바뀐다", () => {
    const s = replaceActive({ tabs: [p("a"), p("b")], active: 1 }, p("c"));
    expect(ids(s.tabs)).toEqual(["a", "c"]);
    expect(replaceActive({ tabs: [], active: 0 }, home)).toEqual({ tabs: [home], active: 0 });
    expect(tabOfView({ kind: "page" }, null)).toBeNull();
    expect(tabOfView({ kind: "tag", tag: "회의" }, "a")).toEqual({ kind: "tag", tag: "회의" });
  });

  it("새 탭은 지금 탭 바로 오른쪽", () => {
    const s = addTab({ tabs: [p("a"), p("b"), p("c")], active: 0 }, p("x"));
    expect(ids(s.tabs)).toEqual(["a", "x", "b", "c"]);
    expect(s.active).toBe(1);
  });

  it("닫기: 지금 탭이면 오른쪽(끝이면 왼쪽)으로, 왼쪽 탭을 닫으면 번호가 당겨진다, 마지막이면 홈", () => {
    const tabs = [p("a"), p("b"), p("c")];
    expect(closeTab({ tabs, active: 1 }, 1)).toEqual({ tabs: [p("a"), p("c")], active: 1 });
    expect(closeTab({ tabs, active: 2 }, 2).active).toBe(1);
    expect(closeTab({ tabs, active: 2 }, 0)).toEqual({ tabs: [p("b"), p("c")], active: 1 });
    expect(closeTab({ tabs: [p("a")], active: 0 }, 0)).toEqual({ tabs: [home], active: 0 });
  });

  it("열 수 없는 탭을 빼고, 지금 탭이 그런 탭이면 그 자리를 홈으로 바꾼다", () => {
    const s = pruneTabs(
      { tabs: [p("x"), p("a"), p("y"), p("b")], active: 2 },
      (id) => id !== "x" && id !== "y",
    );
    expect(ids(s.tabs)).toEqual(["a", "home", "b"]);
    expect(s.active).toBe(1);
    const same = { tabs: [p("a"), home], active: 0 };
    expect(pruneTabs(same, () => true)).toBe(same);
  });

  it("시작: 저장된 탭이 없으면 마지막 페이지. 홈이면 탭 하나는 홈으로 바꾸고, 여럿이면 홈 탭으로", () => {
    expect(startTabs({ tabs: [p("a")], active: 0 }, "home", "a")).toEqual({
      tabs: [home],
      active: 0,
    });
    expect(startTabs({ tabs: [], active: 0 }, "home", "a")).toEqual({ tabs: [home], active: 0 });
    expect(startTabs({ tabs: [], active: 0 }, "last", "a")).toEqual({ tabs: [p("a")], active: 0 });
    expect(startTabs({ tabs: [], active: 0 }, "last", null)).toEqual({ tabs: [home], active: 0 });
    const saved = { tabs: [p("a"), p("b")], active: 0 };
    expect(startTabs(saved, "last", "a")).toBe(saved);
    expect(startTabs(saved, "home", "a")).toEqual({ tabs: [p("a"), p("b"), home], active: 2 });
    expect(startTabs({ tabs: [home, p("b")], active: 1 }, "home", null).active).toBe(0);
  });

  it("⌃Tab은 돈다", () => {
    expect(cycleTab({ tabs: [p("a"), p("b")], active: 1 }, 1)).toBe(0);
    expect(cycleTab({ tabs: [p("a"), p("b")], active: 0 }, -1)).toBe(1);
  });
});

describe("이미 열린 페이지는 그 탭으로 간다 (SHELL-11)", () => {
  it("이동: 다른 탭에 열린 페이지면 지금 탭을 바꾸지 않고 그 탭을 활성화한다", () => {
    const s = navigateTo({ tabs: [p("a"), p("b"), p("c")], active: 0 }, p("c"));
    expect(ids(s.tabs)).toEqual(["a", "b", "c"]);
    expect(s.active).toBe(2);
  });

  it("이동: 열리지 않은 페이지면 지금 탭의 내용을 바꾼다 (중복 탭 없음)", () => {
    const s = navigateTo({ tabs: [p("a"), p("b")], active: 0 }, p("x"));
    expect(ids(s.tabs)).toEqual(["x", "b"]);
    expect(s.active).toBe(0);
  });

  it("이동: 지금 탭이 이미 그 페이지면 그대로", () => {
    const tabs = [p("a"), p("b")];
    expect(navigateTo({ tabs, active: 1 }, p("b"))).toEqual({ tabs, active: 1 });
  });

  it("새 탭: 이미 열린 페이지는 새로 만들지 않고 그 탭을 활성화한다", () => {
    const s = openNewTab({ tabs: [p("a"), p("b"), p("c")], active: 0 }, p("b"));
    expect(ids(s.tabs)).toEqual(["a", "b", "c"]);
    expect(s.active).toBe(1);
  });

  it("새 탭: 열리지 않은 페이지와 새 홈은 지금 탭 오른쪽에 연다", () => {
    expect(ids(openNewTab({ tabs: [p("a"), p("b")], active: 0 }, p("x")).tabs)).toEqual([
      "a",
      "x",
      "b",
    ]);
    expect(ids(openNewTab({ tabs: [p("a")], active: 0 }, home).tabs)).toEqual(["a", "home"]);
  });

  it("백그라운드 탭: 이미 열린 페이지면 아무것도 하지 않는다", () => {
    const state = { tabs: [p("a"), p("b")], active: 0 };
    expect(addBackgroundTab(state, p("b"))).toBe(state);
    expect(ids(addBackgroundTab(state, p("c")).tabs)).toEqual(["a", "c", "b"]);
  });

  it("마지막 페이지 탭을 닫으면 홈 탭 하나만 남는다 (탭 바는 숨는다)", () => {
    const s = closeTab({ tabs: [p("a")], active: 0 }, 0);
    expect(s).toEqual({ tabs: [home], active: 0 });
    expect(s.tabs.length).toBe(1);
  });
});

describe("페이지 탭이 열 수 있는지 (PAGE-14 템플릿 편집 탭)", () => {
  const meta = (over: Record<string, unknown>) =>
    ({
      id: "x",
      kind: "page",
      title: "t",
      parentId: null,
      trashedAt: null,
      template: null,
      ...over,
    }) as never;

  it("템플릿 페이지 탭은 살아 있다 (편집하려고 여는 페이지)", () => {
    const pages = { t: meta({ id: "t", template: { category: "work", builtin: null } }) };
    expect(tabOpenable(pages, "t")).toBe(true);
  });

  it("휴지통 템플릿, 없는 페이지, 폴더는 죽은 탭이다", () => {
    const pages = {
      t: meta({ id: "t", template: { category: "work" }, trashedAt: "2026-01-01" }),
      f: meta({ id: "f", kind: "folder" }),
    };
    expect(tabOpenable(pages, "t")).toBe(false);
    expect(tabOpenable(pages, "f")).toBe(false);
    expect(tabOpenable(pages, "gone")).toBe(false);
  });

  it("일반 페이지는 휴지통 조상이 있으면 죽은 탭이다", () => {
    const pages = {
      a: meta({ id: "a", trashedAt: "2026-01-01" }),
      b: meta({ id: "b", parentId: "a" }),
      c: meta({ id: "c" }),
    };
    expect(tabOpenable(pages, "b")).toBe(false);
    expect(tabOpenable(pages, "c")).toBe(true);
  });

  it("pruneTabs는 템플릿 탭을 지우지 않는다", () => {
    const pages = { t: meta({ id: "t", template: { category: "work" } }) };
    const s = pruneTabs({ tabs: [home, p("t")], active: 0 }, (id) => tabOpenable(pages, id));
    expect(ids(s.tabs)).toEqual(["home", "t"]);
  });

  it("닫은 탭 다시 열기: 최근 것부터 원래 자리에, 홈은 기록하지 않고 지워진 페이지는 건너뛴다", () => {
    let stack = pushClosed([], home, 0);
    expect(stack).toEqual([]);
    stack = pushClosed(stack, p("a"), 0);
    stack = pushClosed(stack, p("gone"), 1);
    stack = pushClosed(stack, p("b"), 2);
    const alive = (id: string) => id !== "gone";
    const r1 = reopenClosed({ tabs: [p("x"), p("y")], active: 0 }, stack, alive)!;
    expect(ids(r1.state.tabs)).toEqual(["x", "y", "b"]);
    expect(r1.state.active).toBe(2);
    const r2 = reopenClosed(r1.state, r1.stack, alive)!;
    expect(ids(r2.state.tabs)).toEqual(["a", "x", "y", "b"]);
    expect(r2.state.active).toBe(0);
    expect(r2.stack).toEqual([]);
    expect(reopenClosed(r2.state, r2.stack, alive)).toBeNull();
  });

  it("닫은 탭 다시 열기: 이미 열린 페이지면 그 탭으로, 홈 하나만 있으면 그 자리를 바꾼다", () => {
    const stack = [{ tab: p("a"), index: 3 }];
    const open = reopenClosed({ tabs: [p("a"), p("b")], active: 1 }, stack, () => true)!;
    expect(open.state).toEqual({ tabs: [p("a"), p("b")], active: 0 });
    const lone = reopenClosed({ tabs: [home], active: 0 }, stack, () => true)!;
    expect(lone.state).toEqual({ tabs: [p("a")], active: 0 });
  });

  it("닫은 탭 기록은 최근 20개까지", () => {
    let stack: ReturnType<typeof pushClosed> = [];
    for (let i = 0; i < 25; i++) stack = pushClosed(stack, p(String(i)), 0);
    expect(stack).toHaveLength(20);
    expect(stack[0]!.tab).toEqual(p("5"));
  });
});

describe("탭 정리 메뉴 (SHELL-20)", () => {
  const four = { tabs: [p("a"), p("b"), p("c"), p("d")], active: 1 };

  it("다른 탭 닫기는 그 탭만 남기고 그리로 간다", () => {
    const r = closeOtherTabs(four, [], 2);
    expect(ids(r.state.tabs)).toEqual(["c"]);
    expect(r.state.active).toBe(0);
  });

  it("오른쪽 탭 닫기 — 지금 탭이 닫히면 누른 탭으로, 아니면 그대로", () => {
    const right = closeTabsToRight({ ...four, active: 3 }, [], 1);
    expect(ids(right.state.tabs)).toEqual(["a", "b"]);
    expect(right.state.active).toBe(1);
    const keep = closeTabsToRight({ ...four, active: 0 }, [], 1);
    expect(keep.state.active).toBe(0);
    expect(closeTabsToRight(four, [], 3).state).toBe(four);
  });

  it("모든 탭 닫기는 홈 탭 하나를 남긴다", () => {
    const r = closeAllTabs(four, []);
    expect(r.state).toEqual({ tabs: [home], active: 0 });
  });

  it("여러 개 닫은 탭을 ⌘⇧T로 하나씩 원래 자리에 되돌린다", () => {
    const r = closeOtherTabs(four, [], 2);
    let state = r.state;
    let stack = r.stack;
    for (let k = 0; k < 3; k++) {
      const back = reopenClosed(state, stack, () => true)!;
      state = back.state;
      stack = back.stack;
    }
    expect(ids(state.tabs)).toEqual(["a", "b", "c", "d"]);
    const all = closeAllTabs(four, []);
    state = all.state;
    stack = all.stack;
    while (stack.length) ({ state, stack } = reopenClosed(state, stack, () => true)!);
    expect(ids(state.tabs)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("뒤로 · 앞으로 (SHELL-21)", () => {
  const ok = () => true;

  it("떠난 곳을 쌓고, 뒤로 갔다 앞으로 돌아온다", () => {
    let h = recordVisit(emptyHistory(), p("a"));
    h = recordVisit(h, p("b"));
    const back = stepHistory(h, p("c"), -1, ok)!;
    expect(back.to).toEqual(p("b"));
    expect(ids(back.history.fwd)).toEqual(["c"]);
    const fwd = stepHistory(back.history, p("b"), 1, ok)!;
    expect(fwd.to).toEqual(p("c"));
    expect(ids(fwd.history.back)).toEqual(["a", "b"]);
    expect(stepHistory(fwd.history, p("c"), 1, ok)).toBeNull();
  });

  it("새로 이동하면 앞으로 기록을 비운다", () => {
    const h = recordVisit({ back: [p("a")], fwd: [p("z")] }, p("b"));
    expect(h.fwd).toEqual([]);
  });

  it("갈 수 없는 곳(지워짐 · 다른 탭에 열림)은 건너뛴다", () => {
    const h = { back: [p("a"), p("gone")], fwd: [] };
    const r = stepHistory(h, p("c"), -1, (t) => t.kind !== "page" || t.id !== "gone")!;
    expect(r.to).toEqual(p("a"));
    expect(stepHistory({ back: [p("gone")], fwd: [] }, p("c"), -1, () => false)).toBeNull();
  });
});

describe("탭 수 상한 (SHELL-11)", () => {
  it("넘치면 지금 탭이 아닌 왼쪽 탭부터 닫고, 지금 탭은 그대로 가리킨다", () => {
    const state = { tabs: [p("a"), p("b"), p("c"), p("d")], active: 3 };
    const r = capTabs(state, [], 2);
    expect(ids(r.state.tabs)).toEqual(["c", "d"]);
    expect(r.state.active).toBe(1);
    expect(r.stack.map((c) => (c.tab.kind === "page" ? c.tab.id : ""))).toEqual(["a", "b"]);
    const first = capTabs({ ...state, active: 0 }, [], 2);
    expect(ids(first.state.tabs)).toEqual(["a", "d"]);
    expect(first.state.active).toBe(0);
  });

  it("상한 안이면 그대로 돌려준다", () => {
    const state = { tabs: [p("a"), p("b")], active: 1 };
    expect(capTabs(state, [], 2).state).toBe(state);
  });
});
