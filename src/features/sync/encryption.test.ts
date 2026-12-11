import { describe, expect, it } from "vitest";
import { MIN_PASSPHRASE_LENGTH, validatePassphrase } from "./encryption";

describe("validatePassphrase", () => {
  const ok = "correct horse";

  it("최소 길이는 10자", () => {
    expect(MIN_PASSPHRASE_LENGTH).toBe(10);
  });

  it("10자 이상이고 두 번 같으면 통과", () => {
    expect(validatePassphrase("abcdefghij", "abcdefghij")).toBeNull();
    expect(validatePassphrase(ok, ok)).toBeNull();
  });

  it("9자 이하이면 short (두 입력이 같아도)", () => {
    expect(validatePassphrase("abcdefghi", "abcdefghi")).toBe("short");
    expect(validatePassphrase("", "")).toBe("short");
  });

  it("글자 수는 코드 포인트로 센다 (한글·이모지)", () => {
    expect(validatePassphrase("가나다라마바사아자", "가나다라마바사아자")).toBe("short");
    expect(validatePassphrase("가나다라마바사아자차", "가나다라마바사아자차")).toBeNull();
    expect(validatePassphrase("🙂".repeat(9), "🙂".repeat(9))).toBe("short");
    expect(validatePassphrase("🙂".repeat(10), "🙂".repeat(10))).toBeNull();
  });

  it("길이가 충분해도 두 입력이 다르면 mismatch", () => {
    expect(validatePassphrase("abcdefghij", "abcdefghiJ")).toBe("mismatch");
    expect(validatePassphrase(ok, "")).toBe("mismatch");
  });

  it("길이 검사가 일치 검사보다 먼저", () => {
    expect(validatePassphrase("short", "other")).toBe("short");
  });
});
