/** 기기 이름 검사 (SYNC-01): 비어 있지 않고, 60자 이하이며, 제어 문자가 없어야 한다. Rust의 검사와 같은 규칙 */
export function isValidDeviceName(name: string): boolean {
  if (name.trim().length === 0 || name.length > 60) return false;
  return ![...name].some((ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });
}
