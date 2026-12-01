import { describe, expect, it } from "vitest";
import { parseReminderText, stripFiller, unquote } from "./index";

// 기준 시각: 2026-11-27(금) 10:00, 지역 시간
const NOW = new Date(2026, 10, 27, 10, 0, 0);

const alarm = (at: string, repeat?: "day" | "weekday" | "week" | "month") =>
  repeat ? { kind: "alarm", at, repeat } : { kind: "alarm", at };

/** 「in N min/hour」은 그만큼 뒤의 알람, 「for N」「timer」「seconds」는 타이머 */
const relative = (input: string, sec: number) => {
  if (!/\bin\b/i.test(input) || /second/i.test(input)) return { kind: "timer", durationSec: sec };
  const d = new Date(NOW.getTime() + sec * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const at = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  return { kind: "alarm", at };
};

describe("parseReminderText: English relative times (in N → alarm, for N → timer)", () => {
  it.each([
    ["remind me to call mom in 10 minutes", 600, "call mom"],
    ["remind me in 10 min to call mom", 600, "call mom"],
    ["in 5 minutes remind me to stretch", 300, "stretch"],
    ["call mom in 10 mins", 600, "call mom"],
    ['say "hi" in 1 min', 60, "hi"],
    ["say hi in 1 minute", 60, "hi"],
    ["tell me to drink water in 10 minutes", 600, "drink water"],
    ["in an hour", 3600, ""],
    ["in half an hour", 1800, ""],
    ["in 1.5 hours", 5400, ""],
    ["in 2 hours and 15 minutes stretch", 8100, "stretch"],
    ["for 25 minutes", 1500, ""],
    ["timer 10m", 600, ""],
    ["in 30 seconds", 30, ""],
    ["please remind me to water the plants in 2 hours", 7200, "water the plants"],
    ["ping me to check the oven in 20 mins", 1200, "check the oven"],
  ])("%s → %i sec, label %j", (input, sec, label) => {
    const r = parseReminderText(input, NOW);
    expect(r.when).toEqual(relative(input, sec));
    expect(r.label).toBe(label);
    expect(r.span).not.toBeNull();
  });
});

describe("parseReminderText: English one-time alarms", () => {
  it.each([
    ["remind me about the report tomorrow at 9", "2026-11-28T09:00", "the report"],
    ["at 3pm meeting", "2026-11-27T15:00", "meeting"],
    ["3:30pm standup", "2026-11-27T15:30", "standup"],
    ["meeting with Ann tomorrow at 3pm", "2026-11-28T15:00", "meeting with Ann"],
    ["remind me at 7am to take pills", "2026-11-28T07:00", "take pills"],
    ["ping me to check email at 4pm", "2026-11-27T16:00", "check email"],
    ["set a reminder to buy milk tomorrow 8am", "2026-11-28T08:00", "buy milk"],
    ["set a reminder for dentist at 5pm", "2026-11-27T17:00", "dentist"],
    ["on friday at 2", "2026-11-27T14:00", ""],
    ["remind me to pay rent on friday at 2pm", "2026-11-27T14:00", "pay rent"],
    ["3 dec 14:00 dentist", "2026-12-03T14:00", "dentist"],
    ["tomorrow morning take out trash", "2026-11-28T09:00", "take out trash"],
    ["tomorrow evening take out trash", "2026-11-28T18:00", "take out trash"],
    ["this afternoon", "2026-11-27T15:00", ""],
    ["tonight", "2026-11-27T20:00", ""],
    ["this morning call bob", "2026-11-27T09:00", "call bob"],
    ["noon", "2026-11-27T12:00", ""],
    ["midnight", "2026-11-28T00:00", ""],
    ["next week", "2026-11-30T09:00", ""],
    ["next week at 3pm review", "2026-11-30T15:00", "review"],
  ])("%s → %s, label %j", (input, at, label) => {
    const r = parseReminderText(input, NOW);
    expect(r.when).toEqual(alarm(at));
    expect(r.label).toBe(label);
  });
});

describe("parseReminderText: English repeats", () => {
  it.each([
    ["every weekday at 8:30", "2026-11-30T08:30", "weekday"],
    ["daily at 9", "2026-11-28T09:00", "day"],
    ["every day at 9am", "2026-11-28T09:00", "day"],
    ["weekly on monday", "2026-11-30T09:00", "week"],
    ["every month on the 1st", "2026-12-01T09:00", "month"],
    ["every monday at 9 standup", "2026-11-30T09:00", "week"],
  ])("%s → %s (%s)", (input, at, repeat) => {
    expect(parseReminderText(input, NOW).when).toEqual(alarm(at, repeat as "week"));
  });

  it("keeps the label for repeats", () => {
    expect(parseReminderText("every monday at 9 standup", NOW).label).toBe("standup");
    expect(parseReminderText("daily at 9 take vitamins", NOW).label).toBe("take vitamins");
  });
});

describe("parseReminderText: English does not invent times", () => {
  it.each(["tomorrow", "friday", "next monday", "at 3 minutes", "dec 3", "hello world"])(
    "%s → no alarm",
    (input) => {
      expect(parseReminderText(input, NOW).when).toBeNull();
    },
  );
});

describe("English label cleanup", () => {
  it.each([
    ["remind me to", ""],
    ["remind me about the report", "the report"],
    ["remind me that the gym closes", "the gym closes"],
    ["please buy eggs please", "buy eggs"],
    ["go to the bank", "go to the bank"],
    ["check in", "check in"],
    ["Remind me", ""],
    ["reminders for later", "reminders for later"],
  ])("stripFiller(%j) → %j", (input, out) => {
    expect(stripFiller(input)).toBe(out);
  });

  it("unquote handles say and quotes", () => {
    expect(unquote('say "hi"')).toBe("hi");
    expect(unquote("say hello to mom")).toBe("hello to mom");
  });
});

describe("span and label with English", () => {
  it("span covers only the time phrase", () => {
    const input = "remind me to call mom in 10 minutes";
    const r = parseReminderText(input, NOW);
    expect(input.slice(r.span![0], r.span![1])).toBe("in 10 minutes");
  });

  it("span includes the weekday and its 'on'", () => {
    const input = "remind me to pay rent on friday at 2pm";
    const r = parseReminderText(input, NOW);
    expect(input.slice(r.span![0], r.span![1])).toBe("on friday at 2pm");
  });
});

describe("relative alarms never fire early", () => {
  const MID = new Date(2026, 10, 27, 12, 0, 45);
  it("rounds seconds up to the next whole minute", () => {
    expect(parseReminderText("in 10 minutes", MID).when).toEqual(alarm("2026-11-27T12:11"));
    expect(parseReminderText("10분 뒤", MID).when).toEqual(alarm("2026-11-27T12:11"));
    expect(parseReminderText("1시간 뒤", MID).when).toEqual(alarm("2026-11-27T13:01"));
  });
  it("keeps an exact minute when there are no seconds", () => {
    expect(parseReminderText("in 10 minutes", NOW).when).toEqual(alarm("2026-11-27T10:10"));
  });
});
