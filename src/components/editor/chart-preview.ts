/**
 * 차트 미리보기 렌더러 (EDIT-45). 코드 블록의 그림 레지스트리(`lib/diagram/preview`)에 등록된다.
 * 차트 컴포넌트와 react-dom/client는 첫 렌더 때 `import()`로 읽어 코드 블록 시작 비용을 늘리지 않는다.
 * 오류 줄은 두지 않는다. 숫자가 없거나 잘린 경우는 `Chart`가 직접 그린다.
 */
import { createElement } from "react";
import { parseChart } from "@/lib/chart/parse";
import { msg } from "@/lib/i18n";
import type { PreviewResult } from "@/lib/diagram/preview";

export async function renderChartPreview(code: string): Promise<PreviewResult> {
  const [{ Chart }, { createRoot }] = await Promise.all([
    import("./chart"),
    import("react-dom/client"),
  ]);
  const spec = parseChart(code, { seriesLabel: (n) => msg().editor.chart.seriesName(n) });
  return {
    ok: true,
    output: {
      kind: "mount",
      mount(container) {
        // 루트는 한 번 만들고 unmount로 정리한다. 코드가 바뀌면 레지스트리가 새로 마운트한다.
        // Chart의 문구(useMessages)와 로캘은 전역 스토어라 별도 루트에서도 같은 값을 받는다.
        const root = createRoot(container);
        root.render(createElement(Chart, { spec, className: "w-full" }));
        return () => root.unmount();
      },
    },
  };
}
