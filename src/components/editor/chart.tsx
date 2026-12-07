import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { focusRing } from "@/components/ui/styles";
import { intlLocale, useLocale, useMessages } from "@/lib/i18n";
import { MAX_CHART_ROWS, MAX_CHART_SERIES, type ChartSpec } from "@/lib/chart/parse";
import { digitsForStep, formatValue, niceAxis, pieSlices } from "@/lib/chart/scale";
import { cn } from "@/lib/utils";

/**
 * ED-Chart — 차트 그림 (EDIT-45, embeds.md §2.5). 순수 UI: spec과 className만 받는다.
 * 색은 tokens.css의 색 토큰만 쓴다. 첫 계열은 포인트 색(accent), 다음은 태그 색 순서.
 * 8개를 넘어 겹치면 색이 같아도 점 모양 · 점선으로 구분한다. 색만으로 계열을 가르지 않는다.
 */

/** 계열 색 순서. 반복은 `i % length`로 돌고, 반복 계열은 점선으로 그린다. */
const TONES = [
  "text-accent",
  "text-green-fg",
  "text-orange-fg",
  "text-purple-fg",
  "text-pink-fg",
  "text-brown-fg",
  "text-yellow-fg",
  "text-gray-fg",
] as const;

const toneOf = (i: number) => TONES[i % TONES.length] ?? "text-accent";
const isRepeat = (i: number) => i >= TONES.length;

/** 점 모양 4종. 계열 번호 % 4 */
function markerPath(index: number, x: number, y: number, r: number): string {
  switch (index % 4) {
    case 0:
      return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    case 1:
      return `M${x - r} ${y - r}h${2 * r}v${2 * r}h${-2 * r}z`;
    case 2:
      return `M${x} ${y - r}L${x + r} ${y + r}L${x - r} ${y + r}Z`;
    default:
      return `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`;
  }
}

const f2 = (n: number) => n.toFixed(2);

function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1);
  const y1 = cy + r * Math.sin(a1);
  return `M${f2(cx)} ${f2(cy)}L${f2(x0)} ${f2(y0)}A${r} ${r} 0 ${large} 1 ${f2(x1)} ${f2(y1)}Z`;
}

/** 라벨을 코드포인트 기준으로 자른다. 전체 글자는 호출하는 쪽이 따로 보인다. */
function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

export interface ChartProps {
  spec: ChartSpec;
  className?: string;
}

export function Chart({ spec, className }: ChartProps) {
  const m = useMessages().editor.chart;
  const locale = intlLocale(useLocale());
  const hintId = useId();
  const [active, setActive] = useState<number | null>(null);

  const isPie = spec.type === "pie";
  const slices = useMemo(
    () => (isPie ? pieSlices(spec.series[0]?.values ?? []) : []),
    [isPie, spec.series],
  );
  const values = spec.series
    .flatMap((s) => s.values)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const empty = values.length === 0 || (isPie && slices.length === 0);
  // viewBox를 실제 CSS 픽셀 폭으로 맞춘다 → 글자 크기가 캡션 토큰 그대로 보인다(축소 배율 없음)
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setBoxW(Math.round(entry?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [empty]);
  const W = boxW > 0 ? boxW : 480;
  // 좁은 칸은 낮게 잡는다. 높이는 폭의 절반을 넘지 않는다
  const H = Math.round(Math.min(240, Math.max(160, W * 0.5)));
  const PAD = { l: 52, r: 12, t: 12, b: 32 };
  // 바깥 라벨(반지름 + 18)과 글자 반 높이가 그림 상자 안에 들도록 여백을 둔다
  const PIE = { cx: W / 2, cy: H / 2, r: Math.min(H / 2 - 28, 108) };
  const count = isPie ? slices.length : spec.labels.length;

  const axis = niceAxis(values, spec.type === "line" ? "padded" : "zero");
  const tickDigits = digitsForStep(axis.step);
  const typeLabel = m.types[spec.type];
  const minStr = formatValue(Math.min(...values), locale);
  const maxStr = formatValue(Math.max(...values), locale);
  const summary = isPie
    ? m.pieSummary(typeLabel, slices.length, formatValue(sum(slices.map((sl) => sl.value)), locale))
    : m.summary(typeLabel, spec.series.length, minStr, maxStr);

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (count === 0) return;
    const cur = active ?? -1;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(count - 1, cur + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, cur - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = count - 1;
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  };

  const notes: string[] = [];
  if (spec.notices.includes("truncatedRows")) notes.push(m.truncatedRows(MAX_CHART_ROWS));
  if (spec.notices.includes("truncatedSeries")) notes.push(m.truncatedSeries(MAX_CHART_SERIES));

  const header = spec.title ? (
    <figcaption className="mb-2 text-ui font-medium text-primary">{spec.title}</figcaption>
  ) : null;

  if (empty) {
    return (
      <figure className={cn("m-0 w-full", className)}>
        {header}
        <div className="flex flex-col items-center gap-1 rounded-lg py-6 text-center">
          <p className="text-ui text-secondary">{m.empty}</p>
          <p className="text-caption text-tertiary">{m.emptyHint}</p>
        </div>
      </figure>
    );
  }

  const readout = (() => {
    if (active === null) return "";
    if (isPie) {
      const sl = slices[active];
      if (!sl) return "";
      return m.pieReadout(spec.labels[sl.index] ?? "", formatValue(sl.value, locale), sl.percent);
    }
    const label = spec.labels[active];
    if (label === undefined) return "";
    return [
      label,
      ...spec.series.map((s) => {
        const v = s.values[active];
        return `${s.name} ${v === null || v === undefined ? m.noValue : formatValue(v, locale)}`;
      }),
    ].join(m.readoutSep);
  })();

  const table = (
    <table className="sr-only">
      <caption>{spec.title ?? typeLabel}</caption>
      <thead>
        <tr>
          <th scope="col">{m.itemHeader}</th>
          {spec.series.map((s, si) => (
            <th scope="col" key={si}>
              {s.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {spec.labels.map((label, i) => (
          <tr key={i}>
            <th scope="row">{label}</th>
            {spec.series.map((s, si) => {
              const v = s.values[i];
              return (
                <td key={si}>
                  {v === null || v === undefined ? m.noValue : formatValue(v, locale)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );

  const plot = isPie ? renderPie() : renderCartesian();

  function renderPie() {
    const total = slices.reduce((s, sl) => s + sl.fraction, 0) || 1;
    return (
      <g>
        {slices.map((sl, k) => {
          const tone = toneOf(k);
          const dashed = isRepeat(k);
          // 조각 사이 구분선은 바탕색 토큰(stroke-app)으로 긋는다
          const fillAttrs = dashed
            ? { fill: "none", stroke: "currentColor", strokeDasharray: "4 3", strokeWidth: 2 }
            : { fill: "currentColor", strokeWidth: 2, className: "stroke-app" };
          const full = sl.fraction / total >= 0.9999;
          const mid = (sl.startAngle + sl.endAngle) / 2;
          const lx = PIE.cx + (PIE.r + 18) * Math.cos(mid);
          const ly = PIE.cy + (PIE.r + 18) * Math.sin(mid);
          const anchor = Math.cos(mid) > 0.2 ? "start" : Math.cos(mid) < -0.2 ? "end" : "middle";
          return (
            <g key={sl.index} className={tone} onPointerEnter={() => setActive(k)}>
              {full ? (
                <circle cx={PIE.cx} cy={PIE.cy} r={PIE.r} {...fillAttrs} />
              ) : (
                <path
                  d={arcPath(PIE.cx, PIE.cy, PIE.r, sl.startAngle, sl.endAngle)}
                  {...fillAttrs}
                />
              )}
              {sl.fraction >= 0.04 && (
                <text
                  x={f2(lx)}
                  y={f2(ly)}
                  textAnchor={anchor}
                  dy="0.32em"
                  className="fill-secondary text-caption"
                >
                  {`${clip(spec.labels[sl.index] ?? "", 6)} ${sl.percent}%`}
                </text>
              )}
            </g>
          );
        })}
      </g>
    );
  }

  function renderCartesian() {
    const plotW = W - PAD.l - PAD.r;
    const plotH = H - PAD.t - PAD.b;
    const n = Math.max(1, spec.labels.length);
    const band = plotW / n;
    const cx = (i: number) => PAD.l + (i + 0.5) * band;
    const yOf = (v: number) =>
      PAD.t + plotH - ((v - axis.min) / (axis.max - axis.min || 1)) * plotH;
    const baseY = yOf(Math.min(Math.max(0, axis.min), axis.max));
    const S = spec.series.length;

    const maxLabels = Math.max(1, Math.floor(plotW / 64));
    const every = Math.max(1, Math.ceil(n / maxLabels));

    const grid = axis.ticks.map((t) => (
      <g key={`t-${t}`}>
        <line
          x1={PAD.l}
          x2={W - PAD.r}
          y1={f2(yOf(t))}
          y2={f2(yOf(t))}
          strokeWidth={1}
          className="stroke-line"
        />
        <text
          x={PAD.l - 8}
          y={f2(yOf(t))}
          dy="0.32em"
          textAnchor="end"
          className="fill-secondary text-caption"
        >
          {formatValue(t, locale, tickDigits)}
        </text>
      </g>
    ));

    const xLabels = spec.labels.map((label, i) =>
      i % every === 0 ? (
        <text
          key={`x-${i}`}
          x={f2(cx(i))}
          y={H - PAD.b + 22}
          textAnchor="middle"
          className="fill-secondary text-caption"
        >
          {clip(label, 8)}
        </text>
      ) : null,
    );

    const highlight =
      active !== null ? (
        <rect
          x={f2(PAD.l + active * band)}
          y={PAD.t}
          width={f2(band)}
          height={plotH}
          className="fill-subtle"
        />
      ) : null;

    const body =
      spec.type === "bar"
        ? spec.series.map((s, si) => {
            const groupW = band * 0.72;
            const barW = groupW / S;
            const dashed = isRepeat(si);
            return (
              <g key={`s-${si}`} className={toneOf(si)}>
                {s.values.map((v, i) => {
                  if (v === null || !Number.isFinite(v)) return null;
                  const top = yOf(v);
                  const h = Math.abs(top - baseY);
                  if (h <= 0) return null;
                  const x = cx(i) - groupW / 2 + si * barW + barW * 0.1;
                  const w = barW * 0.8;
                  const y = Math.min(top, baseY);
                  return dashed ? (
                    <rect
                      key={i}
                      x={f2(x)}
                      y={f2(y)}
                      width={f2(w)}
                      height={f2(h)}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                      strokeDasharray="3 2"
                    />
                  ) : (
                    <rect
                      key={i}
                      x={f2(x)}
                      y={f2(y)}
                      width={f2(w)}
                      height={f2(h)}
                      fill="currentColor"
                    />
                  );
                })}
              </g>
            );
          })
        : spec.series.map((s, si) => {
            const dashed = isRepeat(si);
            const pts = s.values.map((v, i) =>
              v === null || !Number.isFinite(v) ? null : { x: cx(i), y: yOf(v), i },
            );
            // 연속된 값끼리만 잇는다. 빈 값은 선을 끊는다.
            const segments: { x: number; y: number; i: number }[][] = [];
            let cur: { x: number; y: number; i: number }[] = [];
            for (const p of pts) {
              if (p) cur.push(p);
              else if (cur.length) {
                segments.push(cur);
                cur = [];
              }
            }
            if (cur.length) segments.push(cur);
            const line = segments
              .map((seg) =>
                seg.map((p, k) => `${k === 0 ? "M" : "L"}${f2(p.x)} ${f2(p.y)}`).join(""),
              )
              .join("");
            const area =
              spec.type === "area"
                ? segments
                    .map((seg) => {
                      const first = seg[0];
                      const last = seg[seg.length - 1];
                      if (!first || !last) return "";
                      return (
                        seg.map((p, k) => `${k === 0 ? "M" : "L"}${f2(p.x)} ${f2(p.y)}`).join("") +
                        `L${f2(last.x)} ${f2(baseY)}L${f2(first.x)} ${f2(baseY)}Z`
                      );
                    })
                    .join("")
                : "";
            return (
              <g key={`s-${si}`} className={toneOf(si)}>
                {area && <path d={area} fill="currentColor" fillOpacity={0.16} />}
                {line && (
                  <path
                    d={line}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeDasharray={dashed ? "6 4" : undefined}
                  />
                )}
                {pts.map((p) =>
                  p ? (
                    <path
                      key={p.i}
                      d={markerPath(si, p.x, p.y, 3.5)}
                      fill={dashed ? "none" : "currentColor"}
                      stroke="currentColor"
                      strokeWidth={dashed ? 1.5 : 0}
                    />
                  ) : null,
                )}
              </g>
            );
          });

    const hits = spec.labels.map((_, i) => (
      <rect
        key={`hit-${i}`}
        x={f2(PAD.l + i * band)}
        y={PAD.t}
        width={f2(band)}
        height={plotH}
        fill="transparent"
        onPointerEnter={() => setActive(i)}
      />
    ));

    return (
      <>
        {grid}
        <line
          x1={PAD.l}
          x2={W - PAD.r}
          y1={f2(baseY)}
          y2={f2(baseY)}
          strokeWidth={1}
          className="stroke-line"
        />
        {highlight}
        {body}
        {xLabels}
        {hits}
      </>
    );
  }

  const showLegend = isPie || spec.series.length > 1;

  return (
    <figure className={cn("m-0 w-full", className)}>
      {header}
      <div ref={boxRef} className="w-full">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={summary}
          aria-describedby={hintId}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onFocus={() => setActive((a) => a ?? 0)}
          onBlur={() => setActive(null)}
          onPointerLeave={() => setActive(null)}
          className={cn("block h-auto w-full max-w-full rounded-md", focusRing)}
        >
          {plot}
        </svg>
      </div>
      <span id={hintId} className="sr-only">
        {m.keyHint}
      </span>
      {showLegend && (
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-caption text-secondary">
          {isPie
            ? slices.map((sl, k) => (
                <li key={sl.index} className="flex items-center gap-1.5">
                  <Swatch index={k} className={toneOf(k)} />
                  <span>{spec.labels[sl.index] ?? ""}</span>
                  <span className="tabular-nums">
                    {m.pieValue(formatValue(sl.value, locale), sl.percent)}
                  </span>
                </li>
              ))
            : spec.series.map((s, si) => (
                <li key={si} className="flex items-center gap-1.5">
                  <Swatch index={si} className={toneOf(si)} />
                  <span>{s.name}</span>
                </li>
              ))}
        </ul>
      )}
      {/* 읽기 줄은 범례 아래에 둔다. 그림 바로 아래에 두면 범례가 그림에서 멀어진다 */}
      <p aria-live="polite" className="mt-1 min-h-5 text-caption text-secondary tabular-nums">
        {readout}
      </p>
      {notes.length > 0 && <p className="mt-2 text-caption text-tertiary">{notes.join(" ")}</p>}
      {table}
    </figure>
  );
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function Swatch({ index, className }: { index: number; className: string }) {
  const repeat = isRepeat(index);
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className={cn("size-3 shrink-0", className)}>
      <path
        d={markerPath(index, 6, 6, 4)}
        fill={repeat ? "none" : "currentColor"}
        stroke="currentColor"
        strokeWidth={repeat ? 1.5 : 0}
      />
    </svg>
  );
}
