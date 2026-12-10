// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConfirmTimer } from "./confirm-timer";

describe("저장 확인 숨김 예약 (createConfirmTimer)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("예약 시간이 지나면 한 번 숨긴다", () => {
    const onDone = vi.fn();
    createConfirmTimer(onDone, 1400).start();
    vi.advanceTimersByTime(1399);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("다시 보이기(cancel)로 예약을 취소하면 창을 숨기지 않는다", () => {
    const onDone = vi.fn();
    const timer = createConfirmTimer(onDone, 1400);
    timer.start();
    vi.advanceTimersByTime(500);
    timer.cancel();
    vi.advanceTimersByTime(5000);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("다시 저장하면 이전 예약을 대신해 새 시간부터 센다", () => {
    const onDone = vi.fn();
    const timer = createConfirmTimer(onDone, 1400);
    timer.start();
    vi.advanceTimersByTime(1000);
    timer.start();
    vi.advanceTimersByTime(1000);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
