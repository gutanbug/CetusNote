/* i18n-ignore-file — 한국어 시간 표현 해석 */
/**
 * 한국어 알림 문장 규칙 (SYS-16, QN-03). `core.ts`의 공통 부품을 쓴다.
 *
 * 시각 규칙
 * - 「N분 뒤」「N시간 M분 후」「한 시간 뒤」「반 시간 뒤」는 지금부터 그만큼 뒤의 알람(시계 시각)이다.
 *   「타이머」가 붙거나 「N분」「N시간」「N초 뒤」처럼 길이만 있으면 타이머(길이 초)다.
 * - 날짜 말 없이 시각만 있으면 오늘 그 시각. 이미 지났으면 내일.
 * - 오전·오후가 없으면: 1~6시는 오후(13~18시)로 본다. 7~12시는 그대로(12시는 정오), 13시 이상은 그대로.
 *   「저녁·밤·오후」는 오후, 「아침·새벽·오전」은 오전으로 본다(「저녁 7시」=19시).
 * - 때때 표현: 「아침」9:00 · 「점심」12:00 · 「저녁」18:00 · 「밤」21:00. 「오늘 저녁」「내일 아침」처럼 날짜를 붙일 수 있다.
 *   날짜 없이 쓰면 오늘 그 시각(지났으면 내일). 「오늘」「내일」을 붙이면 지난 시각이어도 옮기지 않는다.
 * - 「오늘」「내일」「모레」「M월 D일」은 날짜를 그대로 쓴다(지난 시각이어도 옮기지 않는다).
 * - 요일만 적으면(「금요일 오후 2시」) 오늘 이후 가장 가까운 그 요일. 「다음 주 X요일」은 다음 주, 「이번 주 X요일」은 이번 주.
 * - 반복: 「매일」「평일」「매주 X요일」「매월 N일」.
 */
import {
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
  MINUTE_S,
  type Hit,
  type Hm,
  type ParsedWhen,
  type ReminderLanguage,
  type Rule,
} from "./core";
import { minuteAfter } from "@/lib/dates/local-date";

const KO_PREFIX = "(?:오전|오후|아침|새벽|저녁|밤)";
/** 한국어 시각 (오전·오후 접두, 「N시 M분」「N시 반」「HH:MM」). 캡처 그룹 하나 안에서 쓴다 */
const KO_T = `${KO_PREFIX}?\\s*\\d{1,2}\\s*시(?!간)(?:\\s*\\d{1,2}\\s*분|\\s*반)?|${KO_PREFIX}?\\s*\\d{1,2}:\\d{2}`;
const KO_REL_DAY = "(?:오늘|내일|모레)";
const KO_WEEKDAY = "(?:(?:다음|이번)\\s*주\\s*)?[월화수목금토일]요일";
const KO_MONTH_DAY = "\\d{1,2}월\\s*\\d{1,2}일";
/** 「1시간」「한 시간」「반 시간」. 앞에 숫자가 붙은 한글 글자 중간은 잡지 않는다 */
const KO_HOUR = "(?<![가-힣\\d])(\\d{1,2}|한|두|세|네|반)\\s*시간";
const KO_WD_INDEX: Record<string, number> = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
const KO_REL_OFFSET: Record<string, number> = { 오늘: 0, 내일: 1, 모레: 2 };
const KO_NUM: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4 };
/** 때때 표현의 시각 */
const KO_PART_HOUR: Record<string, number> = { 아침: 9, 점심: 12, 저녁: 18, 밤: 21 };

/** 「오후 3시 반」「14:00」「3시 30분」「저녁 7시」 → 시·분. 해석할 수 없으면 null */
function parseKoTime(text: string): Hm | null {
  const ap = /(오전|아침|새벽)/.test(text) ? "am" : /(오후|저녁|밤)/.test(text) ? "pm" : null;
  const colon = /(\d{1,2}):(\d{2})/.exec(text);
  if (colon) {
    const h = resolveHour(Number(colon[1]), ap);
    const minute = Number(colon[2]);
    return h === null || minute > 59 ? null : { h, m: minute };
  }
  const hm = /(\d{1,2})\s*시/.exec(text);
  if (!hm) return null;
  const minute = /\d{1,2}\s*분/.test(text)
    ? Number(/(\d{1,2})\s*분/.exec(text)![1])
    : /반/.test(text)
      ? 30
      : 0;
  const h = resolveHour(Number(hm[1]), ap);
  return h === null || minute > 59 ? null : { h, m: minute };
}

/** 「1시간」「한 시간」「반 시간」 → 분 */
function koHourMinutes(tok: string): number {
  if (tok === "반") return 30;
  return (KO_NUM[tok] ?? Number(tok)) * 60;
}

const timer = (sec: number): ParsedWhen | null =>
  sec > 0 ? { kind: "timer", durationSec: sec } : null;

const RULES: Rule[] = [
  // ── 반복
  {
    re: new RegExp(`매일\\s*(${KO_T})`),
    make: (m, now) => {
      const t = parseKoTime(m[1]);
      return t ? alarm(todayOrTomorrow(now, t), "day") : null;
    },
  },
  {
    re: new RegExp(`평일\\s*(${KO_T})`),
    make: (m, now) => {
      const t = parseKoTime(m[1]);
      return t ? alarm(nextWeekdayOrWeekend(now, t), "weekday") : null;
    },
  },
  {
    re: new RegExp(`매주\\s*([월화수목금토일])요일\\s*(${KO_T})`),
    make: (m, now) => {
      const t = parseKoTime(m[2]);
      return t ? alarm(nextWeekday(now, KO_WD_INDEX[m[1]], t), "week") : null;
    },
  },
  {
    re: new RegExp(`매월\\s*(\\d{1,2})일\\s*(${KO_T})`),
    make: (m, now) => {
      const t = parseKoTime(m[2]);
      const d = t ? nextMonthDay(now, Number(m[1]), t) : null;
      return d ? alarm(d, "month") : null;
    },
  },
  // ── 날짜·시각
  {
    re: new RegExp(`(?:(${KO_REL_DAY}|${KO_WEEKDAY}|${KO_MONTH_DAY})\\s*)?(${KO_T})`),
    make: (m, now) => {
      const t = parseKoTime(m[2]);
      if (!t) return null;
      const date = m[1];
      if (!date) return alarm(todayOrTomorrow(now, t));
      if (date in KO_REL_OFFSET) {
        const off = KO_REL_OFFSET[date];
        return alarm(localAt(now.getFullYear(), now.getMonth(), now.getDate() + off, t));
      }
      if (date.includes("요일")) {
        const wd = KO_WD_INDEX[date.replace(/^(다음|이번)\s*주\s*/, "").charAt(0)];
        if (date.startsWith("다음")) return alarm(weekOfDay(now, wd, t, true));
        if (date.startsWith("이번")) return alarm(weekOfDay(now, wd, t, false));
        return alarm(nextWeekday(now, wd, t));
      }
      const md = /(\d{1,2})월\s*(\d{1,2})일/.exec(date)!;
      const mo = Number(md[1]) - 1;
      const day = Number(md[2]);
      if (mo < 0 || mo > 11 || day < 1 || day > dim(now.getFullYear(), mo)) return null;
      let d = localAt(now.getFullYear(), mo, day, t);
      if (d.getTime() < now.getTime() - 24 * 60 * 60 * 1000) {
        d = localAt(now.getFullYear() + 1, mo, day, t);
      }
      return alarm(d);
    },
  },
  {
    re: /(?:(오늘|내일|모레)\s*)?(아침|점심|저녁|밤)(?:에)?(?![가-힣])/,
    make: (m, now) => {
      const h = KO_PART_HOUR[m[2]];
      if (!m[1]) return alarm(todayOrTomorrow(now, { h, m: 0 }));
      const off = KO_REL_OFFSET[m[1]];
      return alarm(localAt(now.getFullYear(), now.getMonth(), now.getDate() + off, { h, m: 0 }));
    },
  },
  // ── 상대 시각 「N분 뒤에」「N시간 M분 후」: 지금부터 그만큼 뒤의 알람(시계 시각으로 보인다).
  // 「타이머」가 붙으면 아래 타이머 규칙으로 넘긴다. 「뒤에」의 「에」는 lookahead 앞에서 본다.
  {
    re: new RegExp(`${KO_HOUR}(?:\\s*(\\d{1,2})\\s*분)?\\s*(?:뒤|후)(?!에?\\s*타이머)(?:에)?`),
    make: (m, now) => {
      const total = koHourMinutes(m[1]) + (m[2] ? Number(m[2]) : 0);
      return total > 0 ? alarm(minuteAfter(now, total * MINUTE_S * 1000)) : null;
    },
  },
  {
    re: /(\d{1,3})\s*분\s*(?:뒤|후)(?!에?\s*타이머)(?:에)?/,
    make: (m, now) => {
      const min = Number(m[1]);
      return min > 0 ? alarm(minuteAfter(now, min * MINUTE_S * 1000)) : null;
    },
  },
  // ── 타이머 (길이)
  {
    re: new RegExp(`${KO_HOUR}(?:\\s*(\\d{1,2})\\s*분)?\\s*(?:뒤|후|타이머)?`),
    make: (m) => timer(koHourMinutes(m[1]) * MINUTE_S + (m[2] ? Number(m[2]) * MINUTE_S : 0)),
  },
  {
    re: /(\d{1,3})\s*분\s*(?:뒤|후|타이머|동안)?/,
    make: (m) => timer(Number(m[1]) * MINUTE_S),
  },
  {
    re: /(\d{1,3})\s*초\s*(?:뒤|후|타이머|동안)(?:에)?/,
    make: (m) => timer(Number(m[1])),
  },
];

/** 혼자 쓰이면 동사 줄기인 한 글자 (「병원 가라고」→「병원 가기」). 낱말 안의 같은 글자(「휴가」)는 명사로 본다 */
const VERB_STEMS = new Set([
  "가",
  "오",
  "보",
  "자",
  "사",
  "켜",
  "꺼",
  "끄",
  "쉬",
  "해",
  "와",
  "서",
  "타",
  "주",
  "줘",
  "두",
]);

/** 한국어 군말: 「알림줘」「알려 줘」「타이머」 등 요청 말과 시각 뒤 조사(에·에는·까지)를 뗀다 */
function stripFiller(text: string): string {
  let t = text.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const next = t
      .replace(/^(?:에는|에|까지)\s+/, "")
      .replace(
        /(?:^|\s+)(?:알림\s*설정해?\s*줘?|알림\s*줘|알려\s*주세요|알려\s*줘|말해\s*주세요|말해\s*줘|얘기해\s*줘|리마인드\s*해?\s*줘?|알림|알려|타이머)$/,
        "",
      )
      .replace(/\s+에$/, "")
      .trim();
    if (next === t) break;
    t = next;
  }
  return t;
}

/**
 * 한국어 인용: 「안녕이라고」「"안녕"이라고」「회의라고」 → 안녕·회의 (명사 + (이)라고)
 * 「물 마시라고」「약 먹으라고」「운동하라고」「병원 가라고」 → 물 마시기·약 먹기·운동하기·병원 가기 (시키는 말)
 * 「회의 있다고」 → 회의 있다 · 「라는/이라는」은 뗀다. 감싼 따옴표는 core가 뗀다.
 */
function quotative(text: string): string {
  let t = text.trim();
  const lastWord = (s: string) => {
    const w = s.split(" ");
    return w[w.length - 1] ?? "";
  };
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(.*\S)(?:이라는|라는)$/))) t = m[1];
  else if ((m = t.match(/^(.*\S)으라고$/))) t = `${m[1]}기`;
  else if ((m = t.match(/^(.*)하라고$/))) t = `${m[1]}하기`;
  else if ((m = t.match(/^(.*\S)다고$/))) t = `${m[1]}다`;
  else if ((m = t.match(/^(.*\S)이라고$/))) t = m[1];
  else if ((m = t.match(/^(.*\S)라고$/))) {
    const stem = m[1];
    const last = lastWord(stem);
    // 「마시라고」처럼 ~시 + 라고, 또는 혼자 쓰인 한 글자 동사 줄기는 시키는 말로 본다
    const verb = (last.length >= 2 && last.endsWith("시")) || VERB_STEMS.has(last);
    t = verb ? `${stem}기` : stem;
  }
  return t;
}

export const ko: ReminderLanguage = {
  id: "ko",
  findWhen: (input, now): Hit | null => runRules(RULES, input, now),
  stripFiller,
  quotative,
};
