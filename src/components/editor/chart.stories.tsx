// ED-Chart 스토리 견본. 실제 노트에 붙일 법한 한국어 데이터로 쓴다. (i18n-ignore-file: 견본 데이터)
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { parseChart } from "@/lib/chart/parse";
import { Chart } from "./chart";
import { pieSlices } from "@/lib/chart/scale";

const chart = (text: string) => parseChart(text, { seriesLabel: (n) => `계열 ${n}` });

const BAR_SINGLE = `type: bar
title: 월별 지출
월, 지출
1월, 1240000
2월, 980000
3월, 1510000
4월, 1130000
5월, 870000
6월, 1320000`;

const BAR_GROUPED = `type: bar
title: 분기별 매출
분기, 국내, 해외, 온라인
1분기, 120, 80, 45
2분기, 150, 95, 62
3분기, 138, 110, 71
4분기, 170, 128, 90`;

const LINE = `type: line
title: 스프린트 속도
스프린트, 속도, 목표
S1, 21, 22
S2, 24, 24
S3, 19, 25
S4, 27, 26
S5, 30, 27
S6, 26, 28
S7, 32, 29`;

const AREA = `type: area
title: 월별 노트 작성 수
월, 작성
1월, 42
2월, 58
3월, 51
4월, 77
5월, 69
6월, 92`;

const PIE = `type: pie
title: 카테고리별 지출
항목, 금액
식비, 420000
교통, 130000
주거, 780000
여가, 210000
기타, 90000`;

const NEGATIVE = `type: bar
title: 월별 손익 (만원)
월, 손익
1월, 320
2월, -180
3월, 95
4월, -240
5월, 410
6월, -60`;

const MANY_LABELS = [
  "항목, 방문, 가입",
  ...Array.from(
    { length: 40 },
    (_, i) => `${i + 1}일, ${((i * 37) % 90) + 10}, ${((i * 53) % 70) + 5}`,
  ),
].join("\n");

const EIGHT_SERIES = `type: bar
title: 채널별 주문
월, 국내, 해외, 온라인, 매장, 파트너, 기타, 신규, 재구매
1월, 40, 12, 33, 25, 18, 6, 22, 41
2월, 46, 15, 30, 27, 21, 7, 25, 44
3월, 52, 18, 36, 24, 19, 9, 28, 47
4월, 49, 21, 40, 30, 23, 8, 31, 50
5월, 55, 24, 42, 33, 25, 11, 34, 53
6월, 58, 27, 45, 35, 28, 12, 37, 57`;

const NO_DATA = `type: bar
title: 아직 비어 있는 차트
항목, 값
가, 없음
나, 비어 있음`;

const TRUNCATED = [
  "type: line",
  "title: 일별 방문 (최근 205일)",
  "날짜, 방문",
  ...Array.from({ length: 205 }, (_, i) => `${i + 1}, ${((i * 29) % 140) + 20}`),
].join("\n");

const FROM_MARKDOWN_TABLE = `| 분기 | 국내 | 해외 |
|---|---:|---:|
| 1분기 | 1,200 | 800 |
| 2분기 | 1,500 | 950 |
| 3분기 | 1,380 | 1,100 |
| 4분기 | 1,720 | 1,280 |`;

const meta = {
  title: "L4 에디터/ED-Chart",
  component: Chart,
  decorators: [
    (Story) => (
      <div className="max-w-2xl p-4">
        <Story />
      </div>
    ),
  ],
  args: { spec: chart(BAR_SINGLE) },
  // 모든 스토리 공통: 그림 속성에 NaN·undefined가 없고, 표시 요소가 그림 상자(viewBox) 밖으로 나가지 않는다
  play: async ({ canvasElement, args }) => {
    const svg = await waitFor(
      () => {
        const found = canvasElement.querySelector<SVGSVGElement>('svg[role="img"]');
        if (!found) throw new Error("no svg");
        return found;
      },
      { timeout: 3000 },
    ).catch(() => null);
    if (!svg) return;
    const [, , vbW, vbH] = (svg.getAttribute("viewBox") ?? "0 0 0 0").split(" ").map(Number);
    const bad = /NaN|undefined|Infinity/;
    const all = [svg, ...svg.querySelectorAll<SVGElement>("*")];
    for (const el of all) {
      for (const attr of Array.from(el.attributes)) {
        if (bad.test(attr.value)) throw new Error(`${el.tagName}@${attr.name}=${attr.value}`);
      }
    }
    const svgBox = svg.getBoundingClientRect();
    for (const el of svg.querySelectorAll<SVGGraphicsElement>("rect, circle, path, text")) {
      if (el.closest("defs")) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      const tol = 1;
      const outside =
        b.left < svgBox.left - tol ||
        b.top < svgBox.top - tol ||
        b.right > svgBox.right + tol ||
        b.bottom > svgBox.bottom + tol;
      if (outside && vbW > 0 && vbH > 0) {
        throw new Error(`${el.tagName} "${el.textContent ?? ""}" leaves the svg box`);
      }
    }
    // 같은 부모의 글자(눈금 · 라벨)끼리 겹치지 않는다
    const texts = Array.from(svg.querySelectorAll<SVGTextElement>("text"));
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        if (texts[i].parentNode !== texts[j].parentNode) continue;
        const a = texts[i].getBoundingClientRect();
        const b = texts[j].getBoundingClientRect();
        const overlap =
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1;
        if (overlap)
          throw new Error(`labels overlap: "${texts[i].textContent}" / "${texts[j].textContent}"`);
      }
    }
    // 범례 항목 수 = 계열 수 (원 그래프는 조각 수)
    const legend = canvasElement.querySelector<HTMLElement>("figure ul");
    if (legend && args.spec) {
      const expected =
        args.spec.type === "pie"
          ? pieSlices(args.spec.series[0]?.values ?? []).length
          : args.spec.series.length;
      const items = legend.querySelectorAll(":scope > li").length;
      if (items !== expected) throw new Error(`legend has ${items} items, expected ${expected}`);
    }
  },
} satisfies Meta<typeof Chart>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 막대 — 계열 1개 */
export const Bar: Story = {};

/** 막대 — 계열 3개 묶음. 범례가 붙는다 */
export const GroupedBars: Story = {
  args: { spec: chart(BAR_GROUPED) },
};

/** 선 — 점 표지 + 목표 계열 */
export const Line: Story = {
  args: { spec: chart(LINE) },
};

/** 영역 */
export const Area: Story = {
  args: { spec: chart(AREA) },
};

/** 원 — 첫 계열만. 범례에 값과 퍼센트 */
export const Pie: Story = {
  args: { spec: chart(PIE) },
};

/** 파이 합계는 조각에 쓰인 값(첫 계열의 양수)만 더한다. 음수·다른 계열은 합계에 들지 않는다 */
export const PieSummaryMatchesSlices: Story = {
  args: {
    spec: chart(`type: pie
title: 음수가 섞인 파이
항목, 금액, 비용
식비, 100, 5
교통, -50, 7
주거, 300, 9`),
  },
  play: async ({ canvasElement }) => {
    const svg = await waitFor(() => {
      const found = canvasElement.querySelector<SVGSVGElement>('svg[role="img"]');
      if (!found) throw new Error("no svg");
      return found;
    });
    // 요약(aria-label)은 양수 첫 계열 조각의 합(100 + 300)이어야 한다
    expect(svg.getAttribute("aria-label")).toContain("합계 400");
    expect(svg.getAttribute("aria-label")).not.toContain("합계 371");
  },
};

/** 음수 값 — 0 기준선 아래로 내려간다 */
export const Negative: Story = {
  args: { spec: chart(NEGATIVE) },
  play: async ({ canvasElement }) => {
    const svg = await waitFor(
      () => {
        const found = canvasElement.querySelector<SVGSVGElement>('svg[role="img"]');
        if (!found) throw new Error("no svg");
        return found;
      },
      { timeout: 3000 },
    );
    // 막대 6개: 양수는 밑변이, 음수는 윗변이 0 기준선(같은 y)에 붙는다
    // 막대는 계열 묶음(g) 안의 채워진 사각형이다. 바깥 배경 사각형은 뺀다
    const bars = Array.from(svg.querySelectorAll<SVGRectElement>("g > rect"))
      .filter((r) => r.getAttribute("fill") !== "transparent")
      .map((r) => ({ y: Number(r.getAttribute("y")), h: Number(r.getAttribute("height")) }))
      .filter((r) => Number.isFinite(r.y) && r.h > 0)
      // 같은 자리의 사각형(채움 · 점선 덧칠)은 한 막대로 센다
      .filter((r, i, all) => all.findIndex((o) => o.y === r.y && o.h === r.h) === i);
    expect(bars.length).toBe(6);
    const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
    const baseline = bars
      .map((b) => b.y + b.h)
      .find(
        (cand) =>
          bars.filter((b) => near(b.y + b.h, cand)).length >= 3 &&
          bars.filter((b) => near(b.y, cand)).length >= 3,
      );
    expect(baseline).toBeDefined();
    const below = bars.filter((b) => near(b.y, baseline!) && b.y + b.h > baseline! + 0.5);
    expect(below.length).toBe(3);
    // 0 기준선: 같은 y의 가로 선이 있다
    const zeroLine = Array.from(svg.querySelectorAll<SVGLineElement>("line")).find(
      (l) =>
        near(Number(l.getAttribute("y1")), baseline!) &&
        near(Number(l.getAttribute("y2")), baseline!),
    );
    expect(zeroLine).toBeDefined();
  },
};

/** 항목 40개 — x 라벨이 솎아진다 */
export const ManyLabels: Story = {
  args: { spec: chart(MANY_LABELS) },
};

/**
 * 좁은 칸(280px)의 항목 40개: x 라벨은 솎아서 겹치지 않고, 범례는 그림 바로 아래에 붙는다.
 * 전역 play의 겹침 검사는 이 스토리가 대신하므로 여기서 다시 확인한다.
 */
export const NarrowManyLabels: Story = {
  args: { spec: chart(MANY_LABELS) },
  decorators: [
    (Story) => (
      <div className="w-70">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const svg = await waitFor(() => {
      const found = canvasElement.querySelector<SVGSVGElement>('svg[role="img"]');
      if (!found) throw new Error("no svg");
      return found;
    });
    const xs = Array.from(svg.querySelectorAll<SVGTextElement>('text[text-anchor="middle"]'));
    expect(xs.length).toBeGreaterThan(0);
    expect(xs.length).toBeLessThan(40);
    const boxes = xs.map((t) => t.getBoundingClientRect());
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap =
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1;
        if (overlap)
          throw new Error(`x labels overlap: "${xs[i]!.textContent}" / "${xs[j]!.textContent}"`);
      }
    }
    const legend = canvasElement.querySelector<HTMLElement>("figure ul");
    expect(legend).not.toBeNull();
    const gap = legend!.getBoundingClientRect().top - svg.getBoundingClientRect().bottom;
    expect(gap).toBeLessThanOrEqual(16);
  },
};

/** 계열 8개 — 색 8종 + 점 모양으로 구분한다 */
export const EightSeries: Story = {
  args: { spec: chart(EIGHT_SERIES) },
};

/** 그릴 숫자가 없음 */
export const NoData: Story = {
  args: { spec: chart(NO_DATA) },
};

/** 행 한도 초과 — 앞의 200행만 그리고 한 줄로 알린다 */
export const Truncated: Story = {
  args: { spec: chart(TRUNCATED) },
};

/** 마크다운 표에서 읽은 차트 */
export const FromMarkdownTable: Story = {
  args: { spec: chart(FROM_MARKDOWN_TABLE) },
};

/** 키보드: 그림에 포커스 → → 키로 항목을 옮기면 값 읽기 줄이 바뀐다 */
export const KeyboardReadout: Story = {
  args: { spec: chart(BAR_SINGLE) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const plot = canvas.getByRole("img");
    const live = canvasElement.querySelector('[aria-live="polite"]') as HTMLElement;
    (plot as unknown as HTMLElement).focus();
    await waitFor(() => expect(live.textContent ?? "").toContain("1월"));
    const first = live.textContent ?? "";
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(live.textContent ?? "").toContain("2월"));
    expect(live.textContent).not.toBe(first);
  },
};
