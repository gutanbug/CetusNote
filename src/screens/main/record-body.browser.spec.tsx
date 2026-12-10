import "@/styles/globals.css";
import { afterAll, describe, expect, it, vi } from "vitest";

/*
 * 레코드 상세 본문 (COLL-05 · SYS-10) — 본문을 아직 읽지 않은 레코드를 열면,
 * 본문을 읽은 뒤에 에디터를 그려 원래 본문이 보여야 한다.
 * 전에는 빈 자리 값으로 에디터를 만들어 본문이 안 보였고, 그 위에 입력하면 원래 본문을 덮었다.
 */

const WAIT = { timeout: 30_000 };
const BODY_TEXT = "다시 열어도 남아 있어야 하는 본문";

let root: { unmount: () => void } | null = null;
let container: HTMLDivElement | null = null;

afterAll(() => {
  root?.unmount();
  container?.remove();
});

describe("레코드 상세 본문 지연 로딩", () => {
  it("본문을 읽지 않은 레코드를 열면 디스크의 본문을 보여 주고 덮지 않는다", async () => {
    const [reactDom, { default: App }, { PlatformContext }] = await Promise.all([
      import("react-dom/client"),
      import("@/App"),
      import("@/components/ui/platform-context"),
    ]);
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { currentPlatform } = await import("@/lib/platform-labels");
    const { pagesStore } = await import("@/features/pages");
    const { isBodyLoaded } = await import("@/features/pages/body");
    const { openPageFrom } = await import("./tabs");
    const { makePerfCollection } = await import("@/features/collection/perf-fixtures");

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

    // 레코드 하나짜리 컬렉션을 만들고 본문까지 파일에 쓴다
    const { collection, pages } = makePerfCollection(1);
    const record = Object.values(pages).find((p) => p.parentId === collection.id)!;
    record.content = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: BODY_TEXT }] }],
    };
    pagesStore.setState((s) => ({ pages: { ...s.pages, ...pages } }));
    for (const p of Object.values(pages))
      pagesStore.getState().update(p.id, { title: p.title + " " });
    expect(await pagesStore.getState().flushAll()).toBe(true);

    // 앱을 다시 켠 것처럼 구조만 다시 읽는다 — 본문은 아직 없다
    await pagesStore.getState().load();
    expect(isBodyLoaded(pagesStore.getState().pages[record.id]!)).toBe(false);

    openPageFrom(collection.id, null);
    await vi.waitFor(() => {
      if (!document.querySelector("tbody tr td button")) throw new Error("표 대기 중");
    }, WAIT);
    document.querySelector<HTMLButtonElement>("tbody tr td button")!.click();

    await vi.waitFor(() => {
      const editors = [...document.querySelectorAll(".ProseMirror")];
      if (!editors.some((e) => e.textContent?.includes(BODY_TEXT)))
        throw new Error("레코드 본문 대기 중");
    }, WAIT);
    // 연 것만으로 본문이 바뀌지 않는다
    const latest = pagesStore.getState().pages[record.id]!;
    expect(JSON.stringify(latest.content)).toContain(BODY_TEXT);
  }, 120_000);
});
