/**
 * 빠른 입력 문장에서 알림 시각을 알아낸다 (SYS-16, QN-03). 순수 함수.
 *
 * 반환: 시각 표현을 뺀 나머지 글(`label`), 알아들은 시각(`when`), 그 표현의 위치(`span`, 칩 강조용).
 * 알아듣지 못하면 `when`과 `span`은 null이고 `label`은 입력 전체다.
 *
 * 언어: 화면 언어와 상관없이 `LANGUAGES`의 모든 언어 규칙을 쓴다(「내일 9시 standup」「tomorrow 9am 회의」 둘 다 된다).
 * 새 언어 추가: `<locale>.ts`에 `ReminderLanguage`를 만들고 아래 `LANGUAGES`에 넣는다. 규칙 설명은 docs/architecture.md.
 */
import {
  cleanLabelText,
  parseWithLanguages,
  unwrapQuotes,
  type ReminderLanguage,
  type ReminderParse,
} from "./core";
import { en } from "./en";
import { ko } from "./ko";

export type { ParsedWhen, ReminderLanguage, ReminderParse } from "./core";

/** 해석에 쓰는 언어 규칙. 같은 위치에서 겹치면 앞의 언어가 이긴다 */
export const LANGUAGES: readonly ReminderLanguage[] = [ko, en];

/**
 * 빠른 입력 문장을 해석한다.
 * @param input 사용자가 쓴 문장 (예: 「내일 9시 회의 준비」, 「remind me to call mom in 10 minutes」)
 * @param now 기준 시각 (테스트에서는 고정한다)
 */
export function parseReminderText(input: string, now: Date = new Date()): ReminderParse {
  return parseWithLanguages(input, now, LANGUAGES);
}

/** 요청 군말을 뗀다 (모든 언어): 「알림줘」「remind me to」「please」와 시각 뒤 조사. 다 떼면 빈 문자열이다 */
export function stripFiller(text: string): string {
  return cleanLabelText(text, LANGUAGES);
}

/** 인용 표현을 알림 내용으로 바꾼다 (모든 언어): 「안녕이라고」→「안녕」, 「물 마시라고」→「물 마시기」, 「say hi」→「hi」 */
export function unquote(text: string): string {
  return unwrapQuotes(LANGUAGES.reduce((acc, lang) => lang.quotative(acc), text.trim()));
}
