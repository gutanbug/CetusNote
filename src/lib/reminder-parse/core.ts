import type { Locale } from "@/lib/i18n";

/**
 * 알림 문장 해석의 공통 부품 (SYS-16, QN-03). 언어와 무관하다.
 *
 * - 시각 계산(지역 시간, 월요일 시작 요일, 다음 발생 시각)
 * - 규칙 실행: 언어별 규칙 표를 순서대로 맞춰 보고 처음 맞는 것을 쓴다
 * - 여러 언어 결과 고르기: 입력에서 더 앞에 나온 표현을 쓴다(같은 위치면 더 긴 것)
 * - 이름 정리: 각 언어의 군말·인용 규칙을 번갈아 적용해 더 안 줄 때까지 반복한다
 *
 * 이 폴더는 `lib`이라 features를 import하지 않는다.
 */

export type ParsedWhen =
  | { kind: "alarm"; at: string; repeat?: "day" | "weekday" | "week" | "month" }
  | { kind: "timer"; durationSec: number };

export type ReminderParse = {
  label: string;
  when: ParsedWhen | null;
  /** 알아들은 표현의 위치 [시작, 끝) — 입력 문자열 기준 */
  span: [number, number] | null;
};

/** 시·분 (24시간) */
export type Hm = { h: number; m: number };

/** 규칙 하나가 찾은 시각 표현 */
export type Hit = { when: ParsedWhen; start: number; end: number };

/** 정규식이 맞으면 `make`로 시각을 만든다. null이면 다음 규칙으로 넘어간다 */
export type Rule = {
  re: RegExp;
  make: (m: RegExpExecArray, now: Date) => ParsedWhen | null;
};

/**
 * 언어 하나의 규칙 묶음. 새 언어는 이 모양의 파일 하나를 만들고 `index.ts`의 `LANGUAGES`에 넣는다.
 * - `findWhen`: 시각 표현 하나를 찾는다(이 언어 안에서는 규칙 순서가 우선순위다)
 * - `stripFiller`: 요청 군말을 뗀다(「알림 줘」「remind me to」「please」, 시각 뒤 조사)
 * - `quotative`: 인용·시킴 표현을 내용으로 바꾼다(「안녕이라고」「say hi」)
 */
export type ReminderLanguage = {
  id: Locale;
  findWhen: (input: string, now: Date) => Hit | null;
  stripFiller: (text: string) => string;
  quotative: (text: string) => string;
};

// ── 날짜 계산 (지역 시간) ─────────────────────────────────────

export const MINUTE_S = 60;
export const DAY_MS = 24 * 60 * 60 * 1000;

export function localAt(y: number, mo: number, d: number, t: Hm): Date {
  return new Date(y, mo, d, t.h, t.m);
}

export function fmtLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function alarm(d: Date, repeat?: "day" | "weekday" | "week" | "month"): ParsedWhen {
  return repeat ? { kind: "alarm", at: fmtLocal(d), repeat } : { kind: "alarm", at: fmtLocal(d) };
}

/** 이번 주 월요일 00:00 */
export function thisMonday(now: Date): Date {
  const offset = (now.getDay() + 6) % 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
}

/** 오늘 이후 가장 가까운 그 요일의 `t` 시각. 이미 지났으면 다음 주 */
export function nextWeekday(now: Date, wd: number, t: Hm): Date {
  for (let i = 0; i <= 7; i++) {
    const c = localAt(now.getFullYear(), now.getMonth(), now.getDate() + i, t);
    if (c.getDay() === wd && c.getTime() > now.getTime()) return c;
  }
  return localAt(now.getFullYear(), now.getMonth(), now.getDate() + 7, t);
}

/** 「다음 주」「이번 주」의 그 요일 (월요일 시작) */
export function weekOfDay(now: Date, wd: number, t: Hm, nextWeek: boolean): Date {
  const mon = thisMonday(now);
  const off = (wd + 6) % 7;
  return localAt(mon.getFullYear(), mon.getMonth(), mon.getDate() + off + (nextWeek ? 7 : 0), t);
}

export function dim(y: number, mo: number): number {
  return new Date(y, mo + 1, 0).getDate();
}

/** 시각만 있을 때: 오늘, 지났으면 내일 */
export function todayOrTomorrow(now: Date, t: Hm): Date {
  const c = localAt(now.getFullYear(), now.getMonth(), now.getDate(), t);
  return c.getTime() > now.getTime()
    ? c
    : localAt(now.getFullYear(), now.getMonth(), now.getDate() + 1, t);
}

/** 평일 반복의 첫 울림: 오늘(평일이면) 또는 다음 평일 */
export function nextWeekdayOrWeekend(now: Date, t: Hm): Date {
  for (let i = 0; i <= 7; i++) {
    const c = localAt(now.getFullYear(), now.getMonth(), now.getDate() + i, t);
    const wd = c.getDay();
    if (wd !== 0 && wd !== 6 && c.getTime() > now.getTime()) return c;
  }
  return localAt(now.getFullYear(), now.getMonth(), now.getDate() + 7, t);
}

/** 매월 N일의 첫 울림: 이번 달(지나지 않았으면) 또는 다음 달. 짧은 달은 그 달의 마지막 날 */
export function nextMonthDay(now: Date, day: number, t: Hm): Date | null {
  if (day < 1 || day > 31) return null;
  for (let k = 0; k <= 1; k++) {
    const y = now.getFullYear();
    const mo = now.getMonth() + k;
    const d = localAt(y, mo, Math.min(day, dim(y, ((mo % 12) + 12) % 12)), t);
    if (d.getTime() > now.getTime()) return d;
  }
  return null;
}

/** 오전·오후(am·pm)를 24시간 시각으로. 없으면 1~6시는 오후로 본다 */
export function resolveHour(hour: number, ap: "am" | "pm" | null): number | null {
  if (hour < 0 || hour > 23) return null;
  if (ap === "am") {
    if (hour === 0 || hour > 12) return null;
    return hour === 12 ? 0 : hour;
  }
  if (ap === "pm") {
    if (hour === 0 || hour > 12) return null;
    return hour === 12 ? 12 : hour + 12;
  }
  return hour >= 1 && hour <= 6 ? hour + 12 : hour;
}

// ── 규칙 실행 · 언어 고르기 ─────────────────────────────────

/** 규칙을 순서대로 맞춰 보고, 시각을 만들 수 있는 첫 규칙의 결과를 쓴다 */
export function runRules(rules: readonly Rule[], input: string, now: Date): Hit | null {
  for (const rule of rules) {
    const m = rule.re.exec(input);
    if (!m) continue;
    const when = rule.make(m, now);
    if (when) return { when, start: m.index, end: m.index + m[0].length };
  }
  return null;
}

/** 입력 문장을 모든 언어로 해석한다. 가장 앞에 나온 표현(같으면 더 긴 것)을 쓰고, 같으면 목록 앞 언어가 이긴다 */
export function parseWithLanguages(
  input: string,
  now: Date,
  languages: readonly ReminderLanguage[],
): ReminderParse {
  const text = input.replace(/\s+$/, "");
  let best: Hit | null = null;
  for (const lang of languages) {
    const hit = lang.findWhen(text, now);
    if (!hit) continue;
    if (!best || hit.start < best.start || (hit.start === best.start && hit.end > best.end)) {
      best = hit;
    }
  }
  if (!best) return { label: text.trim(), when: null, span: null };
  const rest = `${text.slice(0, best.start)} ${text.slice(best.end)}`;
  return {
    label: cleanLabelText(rest, languages),
    when: best.when,
    span: [best.start, best.end],
  };
}

// ── 이름 정리 ───────────────────────────────────────────────

/** 모든 언어의 군말·인용 규칙을 번갈아 적용해 더 안 줄 때까지 반복하고, 감싼 따옴표를 뗀다 */
export function cleanLabelText(text: string, languages: readonly ReminderLanguage[]): string {
  let t = text.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const next = languages
      .reduce((acc, lang) => lang.quotative(lang.stripFiller(acc)), t)
      .replace(/\s+/g, " ")
      .trim();
    if (next === t) break;
    t = next;
  }
  return unwrapQuotes(t);
}

/** 감싼 따옴표·낫표를 뗀다: 「"회의"」→「회의」 */
export function unwrapQuotes(text: string): string {
  return text.replace(/^["'“”‘’「『](.*)["'“”‘’」』]$/, "$1").trim();
}
