/**
 * 차트 글자 → ChartSpec (EDIT-45, embeds.md §2.5). 순수 함수: UI 문구를 갖지 않는다.
 *
 * 형식
 *   type: bar          ← 맨 위에서만. bar · line · area · pie (없으면 bar)
 *   title: 분기별 매출  ← 선택
 *   분기, 국내, 해외     ← 첫 줄 = 열 이름(첫 칸은 항목 열 이름)
 *   1분기, 120, 80
 *
 * 구분자는 쉼표(따옴표 CSV), 탭, 마크다운 표(`|`)를 줄마다 읽는다.
 */

export type ChartType = "bar" | "line" | "area" | "pie";
export type ChartNotice = "truncatedRows" | "truncatedSeries" | "noData";

export interface ChartSeries {
  name: string;
  values: (number | null)[];
}

export interface ChartSpec {
  type: ChartType;
  title?: string;
  labels: string[];
  series: ChartSeries[];
  notices: ChartNotice[];
}

export interface ParseChartOptions {
  /** 열 이름이 없는 계열의 이름. 1부터 시작하는 번호를 받는다. UI 문구는 호출하는 쪽이 정한다. */
  seriesLabel?: (index: number) => string;
}

export const MAX_CHART_ROWS = 200;
export const MAX_CHART_SERIES = 8;

const CHART_TYPES: readonly ChartType[] = ["bar", "line", "area", "pie"];

/** 숫자에서 떼는 기호. 단위는 떼기만 하고 배율로 바꾸지 않는다(만 · 억 등). */
const SYMBOLS = /[₩$€£¥%원]/g;
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const GROUPED_NUMBER = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;

/**
 * 셀 하나를 숫자로 읽는다. 읽지 못하면 null.
 * 천 단위 쉼표, `%`, 통화 기호, `원`, 음수(`-`, `−`, `(…)`)를 허용한다.
 */
export function parseNumber(raw: string): number | null {
  let s = raw.trim().replace(/−/g, "-").replace(SYMBOLS, "").replace(/\s+/g, "");
  if (s === "") return null;
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1] ?? "";
  }
  if (s.includes(",")) {
    if (!GROUPED_NUMBER.test(s)) return null;
    s = s.replace(/,/g, "");
  }
  if (!PLAIN_NUMBER.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** 빈 칸이거나 숫자로 읽히면 true. 열 이름 판정에 쓴다. */
function isNumericCell(cell: string): boolean {
  return cell === "" || parseNumber(cell) !== null;
}

/** 따옴표를 지키며 쉼표로 나눈다. `""`는 따옴표 한 개. */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      cells.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

const SEPARATOR_CELL = /^:?-+:?$/;

/** 한 줄을 칸으로 나눈다. 파이프 표 → 탭 → 쉼표 순으로 구분자를 고른다. */
function splitLine(line: string): string[] {
  if (line.includes("|")) {
    let body = line.trim();
    if (body.startsWith("|")) body = body.slice(1);
    if (body.endsWith("|")) body = body.slice(0, -1);
    return body.split("|").map((c) => c.trim());
  }
  if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
  return splitCsvLine(line).map((c) => c.trim());
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => SEPARATOR_CELL.test(c));
}

const DIRECTIVE = /^\s*(type|title)\s*:(.*)$/i;
/** 표 메뉴가 쓰는 지시문: 첫 행은 숫자처럼 보여도 항상 열 이름이다. 다른 header 줄은 일반 글자로 읽는다 */
const HEADER_DIRECTIVE = /^\s*header\s*:\s*first-row\s*$/i;

/** 차트 글자를 ChartSpec으로 읽는다. 잘못된 칸은 null이 된다. 예외를 던지지 않는다. */
export function parseChart(text: string, options: ParseChartOptions = {}): ChartSpec {
  const seriesLabel = options.seriesLabel ?? ((n: number) => `Series ${n}`);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");

  let type: ChartType = "bar";
  let title: string | undefined;
  let i = 0;
  let forceHeader = false;
  // 지시문은 맨 위에서만 읽는다. 빈 줄은 건너뛴다.
  for (; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    if (HEADER_DIRECTIVE.test(line)) {
      forceHeader = true;
      continue;
    }
    const m = DIRECTIVE.exec(line);
    if (!m) break;
    const key = (m[1] ?? "").toLowerCase();
    const value = (m[2] ?? "").trim();
    if (key === "type") {
      const t = value.toLowerCase() as ChartType;
      if (CHART_TYPES.includes(t)) type = t;
    } else if (value !== "") {
      title = value;
    }
  }

  const rows: string[][] = [];
  for (; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    const cells = splitLine(line);
    if (isSeparatorRow(cells)) continue;
    if (cells.every((c) => c === "")) continue;
    rows.push(cells);
  }

  const notices: ChartNotice[] = [];
  const base = { type, title, labels: [] as string[], series: [] as ChartSeries[] };
  if (rows.length === 0) return finish(base, [...notices, "noData"]);

  const first = rows[0] ?? [];
  const hasHeader = forceHeader || first.slice(1).some((c) => !isNumericCell(c));
  const names = hasHeader ? first : [];
  const dataRows = hasHeader ? rows.slice(1) : rows;

  if (dataRows.length > MAX_CHART_ROWS) {
    notices.push("truncatedRows");
  }
  const body = dataRows.slice(0, MAX_CHART_ROWS);

  const width = Math.max(first.length, ...body.map((r) => r.length)) - 1;
  if (width > MAX_CHART_SERIES) notices.push("truncatedSeries");
  const seriesCount = Math.min(Math.max(width, 0), MAX_CHART_SERIES);

  const series: ChartSeries[] = [];
  for (let s = 0; s < seriesCount; s++) {
    const header = (names[s + 1] ?? "").trim();
    series.push({ name: header !== "" ? header : seriesLabel(s + 1), values: [] });
  }

  const labels: string[] = [];
  for (const row of body) {
    labels.push(row[0] ?? "");
    for (let s = 0; s < seriesCount; s++) {
      const cell = row[s + 1] ?? "";
      series[s]?.values.push(parseNumber(cell));
    }
  }

  const hasValue = series.some((sr) => sr.values.some((v) => v !== null));
  if (series.length === 0 || !hasValue) notices.push("noData");

  return finish({ type, title, labels, series }, notices);
}

function finish(
  base: { type: ChartType; title: string | undefined; labels: string[]; series: ChartSeries[] },
  notices: ChartNotice[],
): ChartSpec {
  const spec: ChartSpec = {
    type: base.type,
    labels: base.labels,
    series: base.series,
    notices: [...new Set(notices)],
  };
  if (base.title !== undefined) spec.title = base.title;
  return spec;
}

/** 쉼표가 들어갈 수 있는 칸을 따옴표로 감싼다. */
function csvCell(cell: string): string {
  const flat = cell.replace(/[\r\n]+/g, " ").trim();
  return /[",]/.test(flat) ? `"${flat.replace(/"/g, '""')}"` : flat;
}

/**
 * 표(행 배열, 첫 행 = 열 이름)를 차트 글자로 바꾼다. 표 메뉴 「차트로 만들기」에서 쓴다.
 * 빈 행은 버린다. 쉼표가 든 칸은 따옴표로 감싼다.
 * 첫 행은 `header: first-row` 지시문으로 열 이름임을 못 박는다(「2023」 같은 숫자 열 이름도 유지).
 */
export function tableToChartText(rows: string[][], type?: ChartType): string {
  const lines: string[] = [];
  for (const row of rows) {
    const cells = row.map((c) => c ?? "");
    if (cells.every((c) => c.trim() === "")) continue;
    lines.push(cells.map(csvCell).join(", "));
  }
  if (lines.length === 0) return type ? `type: ${type}` : "";
  const head = ["header: first-row", ...lines];
  return type ? [`type: ${type}`, ...head].join("\n") : head.join("\n");
}
