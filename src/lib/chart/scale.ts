/** 차트 축 · 숫자 표시 · 원 그래프 각도 (순수 함수, EDIT-45) */

export interface AxisScale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

export type AxisMode = "zero" | "padded";

/** 보기 좋은 간격(1 · 2 · 2.5 · 5 · 10의 거듭제곱)을 고른다. */
function niceStep(range: number, count: number): number {
  const raw = range / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const residual = raw / magnitude;
  let nice: number;
  if (residual <= 1) nice = 1;
  else if (residual <= 2) nice = 2;
  else if (residual <= 2.5) nice = 2.5;
  else if (residual <= 5) nice = 5;
  else nice = 10;
  return nice * magnitude;
}

/** 부동소수점 오차를 없앤다. */
const clean = (n: number) => Number.parseFloat(n.toPrecision(12));

/**
 * 값 범위에 맞는 눈금을 만든다.
 * - `zero`: 막대·영역. 0을 포함한다(음수면 음수쪽까지).
 * - `padded`: 선. 값 범위 주변에 여백을 둔다.
 * 모든 값이 같으면 0이면 [0, 1], 아니면 ±10%(최소 1) 여백을 둔다.
 * 값이 하나도 없으면 [0, 1].
 */
export function niceAxis(values: readonly number[], mode: AxisMode, count = 5): AxisScale {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return buildAxis(0, 1, 1);

  let lo = Math.min(...finite);
  let hi = Math.max(...finite);
  if (mode === "zero") {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  // 범위 폭이 무한대면(±1e308) 눈금 계산이 NaN·Infinity가 된다: 양 끝을 ±1e300 안으로 잘라 유한한 범위로 만든다
  if (!Number.isFinite(hi - lo)) {
    lo = Math.max(lo, -1e300);
    hi = Math.min(hi, 1e300);
  }
  if (lo === hi) {
    if (lo === 0) {
      hi = 1;
    } else {
      const pad = Math.max(Math.abs(lo) * 0.1, 1);
      lo -= pad;
      hi += pad;
    }
  } else if (mode === "padded") {
    const pad = (hi - lo) * 0.08;
    lo -= pad;
    hi += pad;
  }
  return buildAxis(lo, hi, count);
}

function buildAxis(lo: number, hi: number, count: number): AxisScale {
  const step = niceStep(hi - lo, count);
  const kMin = Math.floor(lo / step + 1e-9);
  const kMax = Math.ceil(hi / step - 1e-9);
  const ticks: number[] = [];
  for (let k = kMin; k <= kMax; k++) ticks.push(clean(k * step));
  if (ticks.length < 2) {
    ticks.length = 0;
    ticks.push(clean(kMin * step), clean((kMin + 1) * step));
  }
  return {
    min: ticks[0] ?? 0,
    max: ticks[ticks.length - 1] ?? 1,
    step,
    ticks,
  };
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatterFor(locale: string, compact: boolean, digits: number): Intl.NumberFormat {
  const key = `${locale}|${compact}|${digits}`;
  let f = formatters.get(key);
  if (!f) {
    f = compact
      ? new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 })
      : new Intl.NumberFormat(locale, { maximumFractionDigits: digits });
    formatters.set(key, f);
  }
  return f;
}

/**
 * 숫자를 현재 로캘로 쓴다. 1만 이상은 축약한다(한국어: 1.2만, 영어: 12K).
 * `digits`는 소수 자릿수 상한(축약하지 않을 때).
 */
export function formatValue(value: number, locale: string, digits = 2): string {
  if (!Number.isFinite(value)) return "";
  const compact = Math.abs(value) >= 10_000;
  return formatterFor(locale, compact, digits).format(value);
}

/** 눈금 간격에 맞춘 소수 자릿수 상한 (눈금 값이 깨지지 않게) */
export function digitsForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  return Math.min(6, Math.max(0, -Math.floor(Math.log10(step))));
}

export interface PieSlice {
  index: number;
  value: number;
  /** 0~1 비율 */
  fraction: number;
  /** 합계 100으로 맞춘 정수 퍼센트 (최대 나머지 방식) */
  percent: number;
  /** 시작 각도(라디안). 12시 방향에서 시계 방향 */
  startAngle: number;
  endAngle: number;
}

/**
 * 원 그래프 조각. null · 음수 · 0은 뺀다.
 * 퍼센트는 반올림 후 합이 정확히 100이 되도록 최대 나머지 방식으로 맞춘다.
 */
export function pieSlices(values: readonly (number | null)[]): PieSlice[] {
  const picked: { index: number; value: number }[] = [];
  values.forEach((v, index) => {
    if (v !== null && Number.isFinite(v) && v > 0) picked.push({ index, value: v });
  });
  const total = picked.reduce((sum, p) => sum + p.value, 0);
  if (total <= 0) return [];

  const exact = picked.map((p) => (p.value / total) * 100);
  const floors = exact.map((x) => Math.floor(x));
  let remain = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, rest: x - Math.floor(x) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (remain <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    remain--;
  }

  let angle = -Math.PI / 2;
  return picked.map((p, k) => {
    const fraction = p.value / total;
    const start = angle;
    angle += fraction * Math.PI * 2;
    return {
      index: p.index,
      value: p.value,
      fraction,
      percent: floors[k] ?? 0,
      startAngle: start,
      endAngle: angle,
    };
  });
}
