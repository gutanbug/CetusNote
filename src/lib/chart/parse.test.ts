import { describe, expect, it } from "vitest";
import {
  MAX_CHART_ROWS,
  MAX_CHART_SERIES,
  parseChart,
  parseNumber,
  tableToChartText,
} from "./parse";

const label = (n: number) => `계열 ${n}`;

describe("parseNumber", () => {
  it.each([
    ["120", 120],
    ["-3.5", -3.5],
    ["−7", -7],
    ["1,234,567", 1234567],
    ["1,234.5", 1234.5],
    ["50%", 50],
    ["₩1,000", 1000],
    ["$ 12.5", 12.5],
    ["€3", 3],
    ["120원", 120],
    ["(40)", -40],
    ["+8", 8],
    [".5", 0.5],
  ])("reads %s as %s", (raw, expected) => {
    expect(parseNumber(raw)).toBe(expected);
  });

  it.each(["", "abc", "1,23", "12a", "1.2.3", "--4", "NaN"])("returns null for %j", (raw) => {
    expect(parseNumber(raw)).toBeNull();
  });
});

describe("parseChart — directives", () => {
  it("defaults to bar with no title", () => {
    const spec = parseChart("a, 1", { seriesLabel: label });
    expect(spec.type).toBe("bar");
    expect(spec.title).toBeUndefined();
  });

  it("reads type and title case-insensitively in any order", () => {
    const spec = parseChart("TITLE: 분기 매출\nType: Line\n분기, 국내\n1분기, 120", {
      seriesLabel: label,
    });
    expect(spec.type).toBe("line");
    expect(spec.title).toBe("분기 매출");
  });

  it("ignores an unknown type value", () => {
    expect(parseChart("type: donut\nx, 1", { seriesLabel: label }).type).toBe("bar");
  });

  it("stops reading directives at the first data line", () => {
    const spec = parseChart("a, 1\ntype: pie", { seriesLabel: label });
    expect(spec.type).toBe("bar");
    expect(spec.labels).toEqual(["a", "type: pie"]);
  });

  it("allows blank lines between directives", () => {
    const spec = parseChart("\ntype: area\n\ntitle: 추이\n\n분기, 값\n1분기, 3", {
      seriesLabel: label,
    });
    expect(spec.type).toBe("area");
    expect(spec.title).toBe("추이");
  });
});

describe("parseChart — separators and header", () => {
  it("reads comma-separated rows with a header", () => {
    const spec = parseChart("분기, 국내, 해외\n1분기, 120, 80\n2분기, 150, 95", {
      seriesLabel: label,
    });
    expect(spec.labels).toEqual(["1분기", "2분기"]);
    expect(spec.series).toEqual([
      { name: "국내", values: [120, 150] },
      { name: "해외", values: [80, 95] },
    ]);
    expect(spec.notices).toEqual([]);
  });

  it("reads tab-separated rows", () => {
    const spec = parseChart("월\t지출\n1월\t12000\n2월\t9500", { seriesLabel: label });
    expect(spec.series[0]).toEqual({ name: "지출", values: [12000, 9500] });
  });

  it("reads markdown pipe tables and skips the separator row", () => {
    const spec = parseChart("| 스프린트 | 속도 |\n|---|---:|\n| S1 | 21 |\n| S2 | 24 |", {
      seriesLabel: label,
    });
    expect(spec.labels).toEqual(["S1", "S2"]);
    expect(spec.series).toEqual([{ name: "속도", values: [21, 24] }]);
  });

  it("handles pipe tables with no outer pipes and alignment colons", () => {
    const spec = parseChart("항목 | 값\n:--- | ---:\nA | 1\nB | 2", { seriesLabel: label });
    expect(spec.labels).toEqual(["A", "B"]);
    expect(spec.series[0]?.values).toEqual([1, 2]);
  });

  it("keeps quoted CSV cells that contain commas", () => {
    const spec = parseChart('항목, "서울, 경기", 부산\n"강남, 역삼", 10, 5', {
      seriesLabel: label,
    });
    expect(spec.labels).toEqual(["강남, 역삼"]);
    expect(spec.series.map((s) => s.name)).toEqual(["서울, 경기", "부산"]);
    expect(spec.series[0]?.values).toEqual([10]);
  });

  it("unescapes doubled quotes inside quoted cells", () => {
    const spec = parseChart('"say ""hi""", 1\n"x", 2', { seriesLabel: label });
    expect(spec.labels[0]).toBe('say "hi"');
  });

  it("trims cells and skips blank lines", () => {
    const spec = parseChart("  분기 ,  국내  \n\n  1분기 ,  10 \n   \n2분기,20", {
      seriesLabel: label,
    });
    expect(spec.series[0]).toEqual({ name: "국내", values: [10, 20] });
    expect(spec.labels).toEqual(["1분기", "2분기"]);
  });

  it("accepts CRLF line endings", () => {
    const spec = parseChart("분기, 값\r\n1분기, 5\r\n2분기, 7\r\n", { seriesLabel: label });
    expect(spec.series[0]?.values).toEqual([5, 7]);
  });
});

describe("parseChart — values", () => {
  it("maps non-numeric cells to null", () => {
    const spec = parseChart("분기, 값\n1분기, 12\n2분기, n/a\n3분기, ", { seriesLabel: label });
    expect(spec.series[0]?.values).toEqual([12, null, null]);
  });

  it("strips thousands separators, percent and currency signs", () => {
    // 쉼표가 든 숫자는 따옴표 CSV, 탭, 파이프 표에서 읽는다(맨 CSV에서는 쉼표가 칸 구분이다)
    const spec = parseChart('항목, 지출, 비율\nA, "1,200원", 45%\nB, "$3,000", -2.5', {
      seriesLabel: label,
    });
    expect(spec.series[0]?.values).toEqual([1200, 3000]);
    expect(spec.series[1]?.values).toEqual([45, -2.5]);
  });

  it("keeps negative numbers", () => {
    const spec = parseChart("항목, 증감\n증가, 30\n감소, -20", { seriesLabel: label });
    expect(spec.series[0]?.values).toEqual([30, -20]);
  });

  it("does not scale unit words like 만", () => {
    const spec = parseChart("항목, 값\nA, 3만", { seriesLabel: label });
    expect(spec.series[0]?.values).toEqual([null]);
  });
});

describe("parseChart — data without header", () => {
  it("treats an all-numeric first row as data and names series with the label function", () => {
    const spec = parseChart("2024, 10, 20\n2025, 12, 25", { seriesLabel: label });
    expect(spec.labels).toEqual(["2024", "2025"]);
    expect(spec.series.map((s) => s.name)).toEqual(["계열 1", "계열 2"]);
    expect(spec.series[1]?.values).toEqual([20, 25]);
  });

  it("names an empty header cell with the label function", () => {
    const spec = parseChart("항목, , 해외\nA, 1, 2", { seriesLabel: label });
    expect(spec.series.map((s) => s.name)).toEqual(["계열 1", "해외"]);
  });

  it("uses the default label function when none is given", () => {
    const spec = parseChart("1, 2");
    expect(spec.series[0]?.name).toBe("Series 1");
  });
});

describe("parseChart — limits and notices", () => {
  it("keeps the first 200 rows and flags truncatedRows", () => {
    const rows = Array.from({ length: MAX_CHART_ROWS + 15 }, (_, i) => `r${i}, ${i}`);
    const spec = parseChart(`항목, 값\n${rows.join("\n")}`, { seriesLabel: label });
    expect(spec.labels).toHaveLength(MAX_CHART_ROWS);
    expect(spec.labels[MAX_CHART_ROWS - 1]).toBe(`r${MAX_CHART_ROWS - 1}`);
    expect(spec.notices).toContain("truncatedRows");
  });

  it("keeps the first 8 series and flags truncatedSeries", () => {
    const header = Array.from({ length: MAX_CHART_SERIES + 2 }, (_, i) => `s${i}`).join(", ");
    const data = Array.from({ length: MAX_CHART_SERIES + 2 }, (_, i) => String(i)).join(", ");
    const spec = parseChart(`항목, ${header}\nA, ${data}`, { seriesLabel: label });
    expect(spec.series).toHaveLength(MAX_CHART_SERIES);
    expect(spec.series[0]?.name).toBe("s0");
    expect(spec.notices).toContain("truncatedSeries");
  });

  it("does not flag truncation at exactly the limits", () => {
    const rows = Array.from({ length: MAX_CHART_ROWS }, (_, i) => `r${i}, 1`);
    const spec = parseChart(`항목, 값\n${rows.join("\n")}`, { seriesLabel: label });
    expect(spec.notices).not.toContain("truncatedRows");
  });
});

describe("parseChart — no data", () => {
  it("returns noData for empty text", () => {
    const spec = parseChart("", { seriesLabel: label });
    expect(spec.notices).toEqual(["noData"]);
    expect(spec.labels).toEqual([]);
    expect(spec.series).toEqual([]);
  });

  it("returns noData when only directives are present", () => {
    expect(parseChart("type: pie\ntitle: 비어 있음", { seriesLabel: label }).notices).toEqual([
      "noData",
    ]);
  });

  it("returns noData when every value cell is non-numeric", () => {
    const spec = parseChart("항목, 값\nA, x\nB, y", { seriesLabel: label });
    expect(spec.notices).toEqual(["noData"]);
    expect(spec.series[0]?.values).toEqual([null, null]);
  });

  it("returns noData for a single-column table", () => {
    expect(parseChart("항목\nA\nB", { seriesLabel: label }).notices).toEqual(["noData"]);
  });
});

describe("tableToChartText", () => {
  it("writes the header and rows as comma-separated lines", () => {
    const text = tableToChartText([
      ["분기", "국내", "해외"],
      ["1분기", "120", "80"],
    ]);
    expect(text).toBe("header: first-row\n분기, 국내, 해외\n1분기, 120, 80");
  });

  it("prepends a type directive when given", () => {
    expect(tableToChartText([["a", "b"]], "pie").split("\n")[0]).toBe("type: pie");
  });

  it("quotes cells that contain commas or quotes", () => {
    const text = tableToChartText([
      ["항목", "값"],
      ["서울, 강남", 'say "hi"'],
    ]);
    expect(text.split("\n")[2]).toBe('"서울, 강남", "say ""hi"""');
  });

  it("skips empty rows and flattens newlines", () => {
    const text = tableToChartText([
      ["a", "b"],
      ["", " "],
      ["x\ny", "1"],
    ]);
    expect(text).toBe("header: first-row\na, b\nx y, 1");
  });

  it("round-trips through parseChart", () => {
    const text = tableToChartText(
      [
        ["분기", "국내"],
        ["1분기", "1,200"],
        ["2분기", "900"],
      ],
      "line",
    );
    const spec = parseChart(text, { seriesLabel: label });
    expect(spec.type).toBe("line");
    expect(spec.labels).toEqual(["1분기", "2분기"]);
    expect(spec.series[0]).toEqual({ name: "국내", values: [1200, 900] });
  });
});

describe("tableToChartText — 표 → 차트 왕복 (EDIT-44)", () => {
  it("머리글 행과 천 단위 쉼표가 있는 숫자를 parseChart가 같은 값으로 읽는다", () => {
    const text = tableToChartText(
      [
        ["월", "매출", "방문"],
        ["1월", "1,200", "3,400"],
        ["2월", "12,500", "1,000,000"],
        ["3월", "7", "0"],
      ],
      "bar",
    );
    const spec = parseChart(text);
    expect(spec.type).toBe("bar");
    expect(spec.labels).toEqual(["1월", "2월", "3월"]);
    expect(spec.series.map((s) => s.name)).toEqual(["매출", "방문"]);
    expect(spec.series[0].values).toEqual([1200, 12500, 7]);
    expect(spec.series[1].values).toEqual([3400, 1000000, 0]);
  });
});

describe("표 → 차트 round trip: 숫자 열 이름", () => {
  it("숫자처럼 보이는 첫 행(2023, 2024)도 열 이름으로 읽는다", () => {
    const rows = [
      ["", "2023", "2024"],
      ["매출", "1", "2"],
    ];
    const spec = parseChart(tableToChartText(rows), { seriesLabel: (n) => `계열 ${n}` });
    expect(spec.series.map((sr) => sr.name)).toEqual(["2023", "2024"]);
    expect(spec.labels).toEqual(["매출"]);
    expect(spec.series.map((sr) => sr.values)).toEqual([[1], [2]]);
  });

  it("손으로 쓴 차트 글자는 그대로 읽는다 (숫자 첫 행은 데이터)", () => {
    const spec = parseChart("1, 2, 3\n4, 5, 6", { seriesLabel: (n) => `계열 ${n}` });
    expect(spec.series.map((sr) => sr.name)).toEqual(["계열 1", "계열 2"]);
    expect(spec.labels).toEqual(["1", "4"]);
  });

  it("header 지시문이 아닌 header 줄은 손글 차트에서 데이터 행으로 남는다", () => {
    const spec = parseChart("header: 메모\n분기, 값\n1분기, 3", {
      seriesLabel: (n) => `계열 ${n}`,
    });
    expect(spec.labels).toEqual(["header: 메모", "분기", "1분기"]);
  });
});
