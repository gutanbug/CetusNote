import { describe, expect, it } from "vitest";
import { INACTIVE_DAYS, isInactive } from "./inactive";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-12-01T00:00:00.000Z");
const daysAgo = (n: number) => new Date(now - n * DAY).toISOString();

describe("isInactive", () => {
  it("기준은 180일이다", () => {
    expect(INACTIVE_DAYS).toBe(180);
  });

  it("한 번도 본 적 없으면 오래 쓰지 않은 것이 아니다", () => {
    expect(isInactive(null, now)).toBe(false);
  });

  it("179일 전에 봤으면 아직 아니다", () => {
    expect(isInactive(daysAgo(179), now)).toBe(false);
  });

  it("정확히 180일 전이면 오래 쓰지 않은 것이다", () => {
    expect(isInactive(daysAgo(180), now)).toBe(true);
  });

  it("181일 전이면 오래 쓰지 않은 것이다", () => {
    expect(isInactive(daysAgo(181), now)).toBe(true);
  });

  it("방금 봤으면 아니다", () => {
    expect(isInactive(daysAgo(0), now)).toBe(false);
  });

  it("읽을 수 없는 시각 문자열은 아니라고 본다", () => {
    expect(isInactive("not-a-date", now)).toBe(false);
  });
});
