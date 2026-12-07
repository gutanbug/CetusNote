import { describe, expect, it } from "vitest";
import { digitsForStep, formatValue, niceAxis, pieSlices } from "./scale";

describe("niceAxis — zero based (bar, area)", () => {
  it("starts at zero and rounds to a nice step", () => {
    const axis = niceAxis([120, 150, 80], "zero");
    expect(axis.min).toBe(0);
    expect(axis.step).toBe(50);
    expect(axis.max).toBe(150);
    expect(axis.ticks).toEqual([0, 50, 100, 150]);
  });

  it("includes zero when all values are large", () => {
    const axis = niceAxis([1000, 1200], "zero");
    expect(axis.ticks[0]).toBe(0);
    expect(axis.ticks[axis.ticks.length - 1]).toBeGreaterThanOrEqual(1200);
  });

  it("extends below zero for negative values", () => {
    const axis = niceAxis([-30, 20], "zero");
    expect(axis.min).toBeLessThanOrEqual(-30);
    expect(axis.max).toBeGreaterThanOrEqual(20);
    expect(axis.ticks).toContain(0);
  });

  it("gives a non-empty domain when all values are zero", () => {
    const axis = niceAxis([0, 0], "zero");
    expect(axis.ticks.length).toBeGreaterThanOrEqual(2);
    expect(axis.max).toBeGreaterThan(axis.min);
  });
});

describe("niceAxis — padded (line)", () => {
  it("does not force zero into the range", () => {
    const axis = niceAxis([9500, 9800, 9700], "padded");
    expect(axis.min).toBeGreaterThan(0);
    expect(axis.min).toBeLessThanOrEqual(9500);
    expect(axis.max).toBeGreaterThanOrEqual(9800);
  });

  it("handles all-equal positive values", () => {
    const axis = niceAxis([42, 42], "padded");
    expect(axis.min).toBeLessThan(42);
    expect(axis.max).toBeGreaterThan(42);
    expect(axis.ticks.length).toBeGreaterThanOrEqual(2);
  });

  it("handles all-equal negative values", () => {
    const axis = niceAxis([-5, -5], "padded");
    expect(axis.min).toBeLessThan(-5);
    expect(axis.max).toBeGreaterThan(-5);
  });

  it("handles all-equal zero values", () => {
    const axis = niceAxis([0, 0, 0], "padded");
    expect(axis.max).toBeGreaterThan(axis.min);
  });

  it("covers negative ranges", () => {
    const axis = niceAxis([-120, 40], "padded");
    expect(axis.min).toBeLessThanOrEqual(-120);
    expect(axis.max).toBeGreaterThanOrEqual(40);
  });
});

describe("niceAxis — edge cases", () => {
  it("returns a 0..1 axis for no values", () => {
    expect(niceAxis([], "zero")).toMatchObject({ min: 0, max: 1 });
  });

  it("ignores non-finite values", () => {
    const axis = niceAxis([10, Number.NaN, Number.POSITIVE_INFINITY, 20], "zero");
    expect(axis.max).toBeGreaterThanOrEqual(20);
    expect(axis.ticks.every((t) => Number.isFinite(t))).toBe(true);
  });

  it("produces ticks without floating-point drift", () => {
    const axis = niceAxis([0.1, 0.3], "zero");
    expect(axis.ticks).toContain(0.1);
    expect(axis.ticks.every((t) => t.toString().length < 12)).toBe(true);
  });

  it("keeps ticks evenly spaced by the step", () => {
    const axis = niceAxis([3, 977, 412], "zero", 6);
    for (let i = 1; i < axis.ticks.length; i++) {
      expect((axis.ticks[i] ?? 0) - (axis.ticks[i - 1] ?? 0)).toBeCloseTo(axis.step, 9);
    }
  });
});

describe("formatValue", () => {
  it("uses grouping in the given locale", () => {
    expect(formatValue(1234, "en-US")).toBe("1,234");
    expect(formatValue(1234, "ko-KR")).toBe("1,234");
  });

  it("compacts large numbers in Korean", () => {
    expect(formatValue(12000, "ko-KR")).toBe("1.2만");
  });

  it("compacts large numbers in English", () => {
    expect(formatValue(12000, "en-US")).toBe("12K");
  });

  it("keeps negative sign and decimals within the digit limit", () => {
    expect(formatValue(-2.5, "en-US", 2)).toBe("-2.5");
    expect(formatValue(1.23456, "en-US", 2)).toBe("1.23");
  });

  it("returns an empty string for non-finite input", () => {
    expect(formatValue(Number.NaN, "en-US")).toBe("");
  });
});

describe("digitsForStep", () => {
  it.each([
    [50, 0],
    [1, 0],
    [0.5, 1],
    [0.02, 2],
  ])("step %s needs %s digits", (step, digits) => {
    expect(digitsForStep(step)).toBe(digits);
  });

  it("returns 0 for invalid steps", () => {
    expect(digitsForStep(0)).toBe(0);
    expect(digitsForStep(Number.NaN)).toBe(0);
  });
});

describe("pieSlices", () => {
  it("assigns angles clockwise from 12 o'clock and covers a full turn", () => {
    const slices = pieSlices([1, 1, 2]);
    expect(slices[0]?.startAngle).toBeCloseTo(-Math.PI / 2);
    expect(slices[slices.length - 1]?.endAngle).toBeCloseTo((3 * Math.PI) / 2);
    expect(slices[1]?.startAngle).toBeCloseTo(slices[0]?.endAngle ?? 0);
  });

  it("sums percentages to exactly 100 after rounding", () => {
    const slices = pieSlices([1, 1, 1]);
    expect(slices.reduce((s, x) => s + x.percent, 0)).toBe(100);
    expect(slices.map((s) => s.percent).sort()).toEqual([33, 33, 34]);
  });

  it("keeps the sum at 100 for awkward splits", () => {
    const slices = pieSlices([7, 13, 29, 51]);
    expect(slices.reduce((s, x) => s + x.percent, 0)).toBe(100);
  });

  it("ignores null, negative and zero values", () => {
    const slices = pieSlices([null, -4, 0, 10, 30]);
    expect(slices.map((s) => s.index)).toEqual([3, 4]);
    expect(slices.map((s) => s.percent)).toEqual([25, 75]);
  });

  it("returns nothing when there is no positive value", () => {
    expect(pieSlices([null, 0, -1])).toEqual([]);
    expect(pieSlices([])).toEqual([]);
  });

  it("gives a single slice the full turn", () => {
    const [only] = pieSlices([5]);
    expect(only?.percent).toBe(100);
    expect((only?.endAngle ?? 0) - (only?.startAngle ?? 0)).toBeCloseTo(Math.PI * 2);
  });
});

describe("pieSlices — angles", () => {
  it("slice angles sum to 360° (±0.5°) for mixed values", () => {
    const slices = pieSlices([3, 1, 7, 0.5, 12]);
    const degrees = slices.reduce(
      (acc, s) => acc + ((s.endAngle - s.startAngle) * 180) / Math.PI,
      0,
    );
    expect(Math.abs(degrees - 360)).toBeLessThanOrEqual(0.5);
  });

  it("slices are contiguous and start at 12 o'clock", () => {
    const slices = pieSlices([1, 2, 3]);
    expect(slices[0]?.startAngle).toBeCloseTo(-Math.PI / 2, 9);
    for (let i = 1; i < slices.length; i++) {
      expect(slices[i]?.startAngle).toBeCloseTo(slices[i - 1]?.endAngle ?? NaN, 9);
    }
  });

  it("a single slice is a full circle", () => {
    const [only] = pieSlices([42]);
    expect(((only?.endAngle ?? 0) - (only?.startAngle ?? 0)) * (180 / Math.PI)).toBeCloseTo(360, 6);
  });
});

describe("niceAxis — 범위가 무한대에 가까울 때", () => {
  it("[1e308, -1e308]에서도 눈금이 모두 유한하다 (NaN 금지)", () => {
    for (const mode of ["zero", "padded"] as const) {
      const axis = niceAxis([1e308, -1e308], mode);
      expect(Number.isFinite(axis.min)).toBe(true);
      expect(Number.isFinite(axis.max)).toBe(true);
      expect(Number.isFinite(axis.step)).toBe(true);
      expect(axis.ticks.every((t) => Number.isFinite(t))).toBe(true);
      expect(axis.min).toBeLessThan(axis.max);
    }
  });
});
