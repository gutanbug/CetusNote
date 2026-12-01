/**
 * 영어 알림 문장 규칙 (SYS-16, QN-03). `core.ts`의 공통 부품을 쓴다.
 *
 * 시각 규칙 (기준: 기기 지역 시간)
 * - 「in N min(utes)」「in N hours」「in an hour」「in half an hour」 → 지금부터 그만큼 뒤의 알람(한국어 「N분 뒤」와 같다).
 * - 「for N minutes」「N min timer」「timer 10m」「in 30 seconds」 → 타이머(길이 초).
 *   상대 시각 알람은 초를 버리지 않고 다음 정각 분으로 올린다(일찍 울리지 않게).
 * - 날짜 없이 시각만 있으면 오늘 그 시각, 이미 지났으면 내일. 「at 9」「9am」「3:30pm」 모두 같다.
 * - 1~6시를 am·pm 없이 쓰면 오후로 본다(core `resolveHour`). 「at 9」는 9시, 「at 3」은 15시.
 * - 「morning」9:00 · 「noon」12:00 · 「afternoon」15:00 · 「evening」18:00 · 「tonight」20:00 · 「night」21:00 · 「midnight」00:00.
 *   「today/tomorrow」를 붙이면 그 날짜에 둔다(지난 시각이어도 옮기지 않는다). 「tonight」「this …」도 오늘 날짜는 옮기지 않는다.
 * - 「next week」는 다음 주 월요일(시각이 없으면 9:00). 「on friday at 2」는 오늘 이후 가장 가까운 금요일 14:00.
 * - 날짜는 「dec 3 at 14:00」「3 dec 14:00」처럼 시각과 함께 쓸 때만 잡는다. 「12/3」처럼 숫자만 있는 날짜는 나라마다 뜻이 달라 잡지 않는다.
 * - 반복: 「every day」「daily」「weekdays」「every monday」「weekly on monday」「every month on the 1st」.
 *   시각을 생략하면 9:00이다. 반환하는 `at`은 첫 울림이다.
 */
import {
  DAY_MS,
  alarm,
  dim,
  localAt,
  nextMonthDay,
  nextWeekday,
  nextWeekdayOrWeekend,
  resolveHour,
  runRules,
  todayOrTomorrow,
  weekOfDay,
  type Hit,
  type Hm,
  type ParsedWhen,
  type ReminderLanguage,
  type Rule,
} from "./core";
import { minuteAfter } from "@/lib/dates/local-date";

/** 영어 시각 본체 (am/pm 선택). 「at」은 바깥에서 붙인다 */
const TIME = "\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?(?!\\d)";
/** 「at」이 붙을 수도 있는 시각. 캡처 그룹 하나 */
const AT_TIME = `(?:at\\s+)?(${TIME})`;
/** 요일 이름 (캡처 그룹 하나) */
const WEEKDAY =
  "(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)\\b";
/** 달 이름 (캡처 그룹 하나) */
const MONTH =
  "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\b\\.?";
/** 길이 단위 (캡처 그룹 하나) */
const UNIT = "(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)";

const WD_INDEX: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tues: 2,
  tue: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thurs: 4,
  thur: 4,
  thu: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};
const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};
/** 때때 표현의 기본 시각 (시) */
const DAY_PART_HOUR: Record<string, number> = {
  morning: 9,
  noon: 12,
  afternoon: 15,
  evening: 18,
  tonight: 20,
  night: 21,
  midnight: 0,
};
const DEFAULT_REPEAT_HM: Hm = { h: 9, m: 0 };

/** 「3pm」「9:00am」「14:00」「9」 → 시·분 */
function parseEnTime(text: string): Hm | null {
  const m = /(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?/i.exec(text.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const ap = m[3] ? (m[3].toLowerCase() === "a" ? "am" : "pm") : null;
  const h = resolveHour(hour, ap);
  return h === null || minute > 59 ? null : { h, m: minute };
}

/** 길이 단위 → 초 */
function unitSec(unit: string): number {
  if (/^h/i.test(unit)) return 3600;
  if (/^s/i.test(unit)) return 1;
  return 60;
}

/** 지금부터 sec초 뒤의 알람 (시계 시각으로 보인다) */
const after = (now: Date, sec: number): ParsedWhen | null =>
  sec > 0 ? alarm(minuteAfter(now, Math.round(sec) * 1000)) : null;

const timer = (sec: number): ParsedWhen | null =>
  sec > 0 ? { kind: "timer", durationSec: Math.round(sec) } : null;

/** 「at」 뒤 시각 또는 기본 시각 */
const timeOr = (raw: string | undefined, fallback: Hm | null): Hm | null =>
  raw ? parseEnTime(raw) : fallback;

/** 「today」「tomorrow」「this」 같은 날짜 말의 날짜 오프셋 */
const dayOffset = (word: string): number => (word.toLowerCase() === "tomorrow" ? 1 : 0);

const RULES: Rule[] = [
  // ── 반복
  {
    re: new RegExp(`\\b(?:every\\s+day|daily)(?:\\s+${AT_TIME})?`, "i"),
    make: (m, now) => {
      const t = timeOr(m[1], DEFAULT_REPEAT_HM);
      return t ? alarm(todayOrTomorrow(now, t), "day") : null;
    },
  },
  {
    re: new RegExp(`\\b(?:every\\s+weekday|weekdays)(?:\\s+${AT_TIME})?`, "i"),
    make: (m, now) => {
      const t = timeOr(m[1], DEFAULT_REPEAT_HM);
      return t ? alarm(nextWeekdayOrWeekend(now, t), "weekday") : null;
    },
  },
  {
    re: new RegExp(`\\b(?:every\\s+|weekly\\s+on\\s+)${WEEKDAY}(?:\\s+${AT_TIME})?`, "i"),
    make: (m, now) => {
      const wd = WD_INDEX[m[1].toLowerCase()];
      const t = timeOr(m[2], DEFAULT_REPEAT_HM);
      return t && wd !== undefined ? alarm(nextWeekday(now, wd, t), "week") : null;
    },
  },
  {
    re: new RegExp(
      `\\b(?:every\\s+month|monthly)\\s+on\\s+the\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+${AT_TIME})?`,
      "i",
    ),
    make: (m, now) => {
      const t = timeOr(m[2], DEFAULT_REPEAT_HM);
      const d = t ? nextMonthDay(now, Number(m[1]), t) : null;
      return d ? alarm(d, "month") : null;
    },
  },
  // ── 날짜·시각
  {
    re: new RegExp(`\\b(today|tomorrow)\\s+${AT_TIME}`, "i"),
    make: (m, now) => {
      const t = parseEnTime(m[2]);
      if (!t) return null;
      return alarm(localAt(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset(m[1]), t));
    },
  },
  {
    re: /\b(today|tomorrow|this)\s+(morning|afternoon|evening|night)\b/i,
    make: (m, now) => {
      const off = m[1].toLowerCase() === "tomorrow" ? 1 : 0;
      const h = DAY_PART_HOUR[m[2].toLowerCase()];
      return alarm(localAt(now.getFullYear(), now.getMonth(), now.getDate() + off, { h, m: 0 }));
    },
  },
  {
    re: new RegExp(`\\btonight\\b(?:\\s+${AT_TIME})?`, "i"),
    make: (m, now) => {
      const t = timeOr(m[1], { h: DAY_PART_HOUR.tonight, m: 0 });
      return t ? alarm(localAt(now.getFullYear(), now.getMonth(), now.getDate(), t)) : null;
    },
  },
  {
    re: new RegExp(`\\bnext\\s+week\\b(?:\\s+${AT_TIME})?`, "i"),
    make: (m, now) => {
      const t = timeOr(m[1], DEFAULT_REPEAT_HM);
      return t ? alarm(weekOfDay(now, 1, t, true)) : null;
    },
  },
  {
    re: new RegExp(`\\b(next|this)\\s+${WEEKDAY}\\s+${AT_TIME}`, "i"),
    make: (m, now) => {
      const t = parseEnTime(m[3]);
      const wd = WD_INDEX[m[2].toLowerCase()];
      if (!t || wd === undefined) return null;
      return alarm(weekOfDay(now, wd, t, m[1].toLowerCase() === "next"));
    },
  },
  {
    re: new RegExp(`\\b(?:on\\s+)?${WEEKDAY}\\s+${AT_TIME}`, "i"),
    make: (m, now) => {
      const t = parseEnTime(m[2]);
      const wd = WD_INDEX[m[1].toLowerCase()];
      return t && wd !== undefined ? alarm(nextWeekday(now, wd, t)) : null;
    },
  },
  {
    re: new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+${AT_TIME}`, "i"),
    make: (m, now) => monthDay(now, m[1], m[2], m[3]),
  },
  {
    re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\s+${AT_TIME}`, "i"),
    make: (m, now) => monthDay(now, m[2], m[1], m[3]),
  },
  {
    re: /(?:\bat\s+)?\b(noon|midnight)\b/i,
    make: (m, now) => {
      const h = DAY_PART_HOUR[m[1].toLowerCase()];
      return alarm(todayOrTomorrow(now, { h, m: 0 }));
    },
  },
  {
    re: /\bat\s+(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)(?!\d)(?!\s*(?:min|mins|minutes?|hours?|hrs?|h|seconds?|secs?|s)\b)/i,
    make: (m, now) => {
      const t = parseEnTime(m[1]);
      return t ? alarm(todayOrTomorrow(now, t)) : null;
    },
  },
  {
    re: /\b(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)(?!\w)/i,
    make: (m, now) => {
      const t = parseEnTime(m[1]);
      return t ? alarm(todayOrTomorrow(now, t)) : null;
    },
  },
  // ── 타이머·상대 시각 (길이)
  {
    re: /\bin\s+(?:an|one)\s+hour\b/i,
    make: (_m, now) => after(now, 3600),
  },
  {
    re: /\bin\s+half\s+an?\s+hour\b/i,
    make: (_m, now) => after(now, 1800),
  },
  {
    re: new RegExp(
      `\\bin\\s+(\\d+(?:\\.\\d+)?)\\s*${UNIT}\\b(?:\\s*(?:and\\s+)?(\\d{1,3})\\s*(minutes?|mins?|m)\\b)?`,
      "i",
    ),
    make: (m, now) => {
      const extra = m[3] ? Number(m[3]) * 60 : 0;
      const sec = Number(m[1]) * unitSec(m[2]) + extra;
      // 초 단위는 짧은 카운트다운(타이머), 분·시간은 한국어 「N분 뒤」와 같이 그 시각의 알람
      return unitSec(m[2]) < 60 ? timer(sec) : after(now, sec);
    },
  },
  {
    re: new RegExp(`\\bfor\\s+(\\d+(?:\\.\\d+)?)\\s*${UNIT}\\b`, "i"),
    make: (m) => timer(Number(m[1]) * unitSec(m[2])),
  },
  {
    re: new RegExp(`\\b(\\d{1,3})\\s*${UNIT}\\s+timer\\b`, "i"),
    make: (m) => timer(Number(m[1]) * unitSec(m[2])),
  },
  {
    re: new RegExp(`\\btimer\\s+(\\d{1,3})\\s*${UNIT}\\b`, "i"),
    make: (m) => timer(Number(m[1]) * unitSec(m[2])),
  },
];

/** 「25 March 14:00」「march 25 at 2pm」 같은 날짜와 시각. 지난 날짜는 다음 해로 넘긴다 */
function monthDay(
  now: Date,
  monthWord: string,
  dayText: string,
  timeText: string,
): ParsedWhen | null {
  const t = parseEnTime(timeText);
  const mo = MONTH_INDEX[monthWord.slice(0, 3).toLowerCase()];
  const day = Number(dayText);
  if (!t || mo === undefined || day < 1 || day > dim(now.getFullYear(), mo)) return null;
  let d = localAt(now.getFullYear(), mo, day, t);
  if (d.getTime() < now.getTime() - DAY_MS) d = localAt(now.getFullYear() + 1, mo, day, t);
  return alarm(d);
}

/** 영어 군말: 「remind me (to)」「please」「tell me to」「ping me about」 등을 떼고, 시각 뒤에 남은 전치사를 뗀다 */
function stripFiller(text: string): string {
  let t = text.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const next = t
      .replace(/^(?:please|pls|plz)\s+/i, "")
      .replace(/^(?:can|could|would) you\s+/i, "")
      .replace(
        /^(?:remind me|reminder|ping me|notify me|tell me|alert me|set (?:a |an )?(?:reminder|alarm))(?:\s+(?:to|about|for|that))?(?:\s+|$)/i,
        "",
      )
      .replace(/^(?:to|about)\s+/i, "")
      .replace(/\s+remind me$/i, "")
      .replace(/\s+(?:please|pls|plz)$/i, "")
      .replace(/\s+(?:at|on|by|around)$/i, "")
      .trim();
    if (next === t) break;
    t = next;
  }
  return t;
}

/** 영어 인용: 「say hi」「say "hi"」 → 말한 내용 */
function quotative(text: string): string {
  return text.replace(/^say\s+/i, "").trim();
}

export const en: ReminderLanguage = {
  id: "en",
  findWhen: (input, now): Hit | null => runRules(RULES, input, now),
  stripFiller,
  quotative,
};
