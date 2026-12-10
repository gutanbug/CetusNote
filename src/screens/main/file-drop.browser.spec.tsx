import "@/styles/globals.css";
import { afterAll, describe, expect, it, vi } from "vitest";

/*
 * 끌어 놓아 새 탭으로 열기 (EDIT-50) — 실제 App에서 합성 드롭으로 확인한다.
 * 에디터 밖에 놓으면 파일마다 새 문서·새 탭이 생기고 창은 파일로 이동하지 않는다.
 */

const WAIT = { timeout: 30_000 };
let root: { unmount: () => void } | null = null;
let container: HTMLDivElement | null = null;

afterAll(() => {
  root?.unmount();
  container?.remove();
});

function dropFiles(target: Element, files: File[]) {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
  target.dispatchEvent(new DragEvent("dragenter", opts));
  target.dispatchEvent(new DragEvent("dragover", opts));
  const drop = new DragEvent("drop", opts);
  target.dispatchEvent(drop);
  return drop;
}

describe("끌어 놓아 새 탭으로 열기 (EDIT-50)", () => {
  it("에디터 밖에 놓은 파일은 파일마다 새 탭으로 열리고 창은 그대로다", async () => {
    const [reactDom, { default: App }, { PlatformContext }] = await Promise.all([
      import("react-dom/client"),
      import("@/App"),
      import("@/components/ui/platform-context"),
    ]);
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { currentPlatform } = await import("@/lib/platform-labels");
    const { pagesStore } = await import("@/features/pages");
    const { sessionStore } = await import("@/features/session");

    container = document.createElement("div");
    document.body.appendChild(container);
    const r = reactDom.createRoot(container);
    root = r;
    r.render(
      <PlatformContext.Provider value={currentPlatform()}>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </PlatformContext.Provider>,
    );
    await vi.waitFor(() => {
      const btn = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("기본 위치에 만들기"),
      );
      if (!btn) throw new Error("첫 실행 버튼 대기 중");
      btn.click();
    }, WAIT);
    await vi.waitFor(() => {
      if (!document.querySelector('[data-slot="main-screen"]'))
        throw new Error("메인 화면 대기 중");
    }, WAIT);

    const href = location.href;
    const tabsBefore = sessionStore.getState().tabs.length;
    const md = new File(["# 제목\n\n본문 **굵게**\n"], "메모.md", { type: "text/markdown" });
    const csv = new File(["이름,값\n가,1\n나,2\n"], "data.csv", { type: "text/csv" });

    // 메인 화면(에디터 밖)에 놓는다 — 사이드바가 있으면 사이드바 쪽
    const target =
      document.querySelector('[data-slot="sidebar"]') ??
      document.querySelector('[data-slot="main-screen"]')!;
    const drop = dropFiles(target, [md, csv]);
    expect(drop.defaultPrevented).toBe(true);

    await vi.waitFor(() => {
      const titles = Object.values(pagesStore.getState().pages).map((p) => p.title);
      if (!titles.includes("메모") || !titles.includes("data")) throw new Error("문서 대기 중");
    }, WAIT);
    await vi.waitFor(() => {
      if (sessionStore.getState().tabs.length < tabsBefore + 2) throw new Error("탭 대기 중");
    }, WAIT);

    const s = sessionStore.getState();
    const pages = pagesStore.getState().pages;
    const byTitle = (t: string) => Object.values(pages).find((p) => p.title === t)!;
    const active = s.tabs[s.activeTab]!;
    expect(active).toMatchObject({ kind: "page", id: byTitle("data").id });
    expect(JSON.stringify(byTitle("메모").content)).toContain("굵게");
    expect(JSON.stringify(byTitle("data").content)).toContain("table");
    expect(location.href).toBe(href);

    // 사이드바 트리의 페이지 행 위에 놓아도 트리가 가로채지 않고 새 탭으로 연다
    await vi.waitFor(() => {
      if (!document.querySelector('[role="treeitem"]')) throw new Error("트리 행 대기 중");
    }, WAIT);
    const row = document.querySelector('[role="treeitem"]')!;
    const txt = new File(["트리에 놓은 글"], "트리.txt", { type: "text/plain" });
    expect(dropFiles(row, [txt]).defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      const t = Object.values(pagesStore.getState().pages).find((p) => p.title === "트리");
      if (!t) throw new Error("트리 문서 대기 중");
      const st = sessionStore.getState();
      expect(st.tabs[st.activeTab]).toMatchObject({ kind: "page", id: t.id });
    }, WAIT);
  }, 120_000);
});
