/**
 * 단축키의 글자 키 비교. 보통은 입력된 글자(e.key)로 본다 — 드보락 같은 배열에서도 적힌 글자를 따른다.
 * 한글 입력기처럼 e.key가 라틴 글자가 아닐 때만(예: "ㅅ") 자판 자리(e.code)로 본다.
 */
export function isLetterKey(e: { key: string; code: string }, letter: string): boolean {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase() === letter;
  return e.code === `Key${letter.toUpperCase()}`;
}
