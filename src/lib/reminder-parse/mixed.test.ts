/* i18n-ignore-file — 한국어와 영어가 섞인 입력, 한국어 추가 표현 테스트 */
import { describe, expect, it } from "vitest";
import { parseReminderText } from "./index";

// 기준 시각: 2026-11-27(금) 10:00, 지역 시간
const NOW = new Date(2026, 10, 27, 10, 0, 0);

describe("mixed Korean and English input", () => {
  it.each([
    ["내일 9시 standup", { kind: "alarm", at: "2026-11-28T09:00" }, "standup"],
    ["tomorrow 9am 회의", { kind: "alarm", at: "2026-11-28T09:00" }, "회의"],
    ["오늘 저녁 meeting", { kind: "alarm", at: "2026-11-27T18:00" }, "meeting"],
    ["remind me to 물 마시기 in 5 min", { kind: "alarm", at: "2026-11-27T10:05" }, "물 마시기"],
    ["10분 뒤에 remind me to stretch", { kind: "alarm", at: "2026-11-27T10:10" }, "stretch"],
  ])("%s", (input, when, label) => {
    const r = parseReminderText(input, NOW);
    expect(r.when).toEqual(when);
    expect(r.label).toBe(label);
  });
});

describe("Korean time-of-day words and extra durations", () => {
  it.each([
    ["오늘 저녁 회의", "2026-11-27T18:00", "회의"],
    ["내일 아침 운동", "2026-11-28T09:00", "운동"],
    ["점심 약속", "2026-11-27T12:00", "약속"],
    ["밤 11시 취침", "2026-11-27T23:00", "취침"],
    ["저녁 7시 약속", "2026-11-27T19:00", "약속"],
    ["오늘 밤 보고서", "2026-11-27T21:00", "보고서"],
  ])("%s → %s, 이름 「%s」", (input, at, label) => {
    const r = parseReminderText(input, NOW);
    expect(r.when).toEqual({ kind: "alarm", at });
    expect(r.label).toBe(label);
  });

  it.each([
    ["한 시간 뒤 커피", { kind: "alarm", at: "2026-11-27T11:00" }, "커피"],
    ["반 시간 뒤 커피", { kind: "alarm", at: "2026-11-27T10:30" }, "커피"],
    ["30초 뒤 커피", { kind: "timer", durationSec: 30 }, "커피"],
    ["2시간 뒤에 타이머", { kind: "timer", durationSec: 7200 }, ""],
    ["30분 뒤에 타이머", { kind: "timer", durationSec: 1800 }, ""],
  ])("%s", (input, when, label) => {
    const r = parseReminderText(input, NOW);
    expect(r.when).toEqual(when);
    expect(r.label).toBe(label);
  });

  it("does not take a time-of-day word inside another word", () => {
    expect(parseReminderText("밤새 작업", NOW).when).toBeNull();
    expect(parseReminderText("점심시간 안내", NOW).when).toBeNull();
  });
});
