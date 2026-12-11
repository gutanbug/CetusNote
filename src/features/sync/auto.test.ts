import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_IDLE_MS,
  AUTO_MAX_WAIT_MS,
  AUTO_RECENT_MS,
  createAutoSync,
  type AutoReason,
} from "./auto";

describe("createAutoSync (SYNC-04)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (opts: { canSync?: () => boolean; slow?: boolean } = {}) => {
    const reasons: AutoReason[] = [];
    let release: (() => void) | null = null;
    const auto = createAutoSync({
      canSync: opts.canSync ?? (() => true),
      run: async (reason) => {
        reasons.push(reason);
        if (opts.slow) await new Promise<void>((r) => (release = r));
      },
      now: () => Date.now(),
    });
    return { auto, reasons, finish: () => release?.() };
  };

  it("uploads once editing stops for 10 seconds", async () => {
    const { auto, reasons } = setup();
    auto.noteEdit();
    await vi.advanceTimersByTimeAsync(AUTO_IDLE_MS - 1);
    auto.noteEdit();
    await vi.advanceTimersByTimeAsync(AUTO_IDLE_MS - 1);
    expect(reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reasons).toEqual(["idle"]);
    expect(auto.isDirty()).toBe(false);
  });

  it("uploads at most every 60 seconds while editing continues", async () => {
    const { auto, reasons } = setup();
    for (let t = 0; t < AUTO_MAX_WAIT_MS + 5_000; t += 2_000) {
      auto.noteEdit();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(reasons).toEqual(["idle"]);
    expect(reasons.length).toBe(1);
  });

  it("uploads right away when leaving a page with pending edits", async () => {
    const { auto, reasons } = setup();
    await auto.noteLeave();
    expect(reasons).toEqual([]);
    auto.noteEdit();
    await auto.noteLeave();
    expect(reasons).toEqual(["leave"]);
    // 올렸으니 10초 타이머는 다시 돌지 않는다
    await vi.advanceTimersByTimeAsync(AUTO_IDLE_MS);
    expect(reasons).toEqual(["leave"]);
  });

  it("receives on focus and poll, but not right after another run", async () => {
    const { auto, reasons } = setup();
    await auto.start();
    await auto.noteFocus();
    await auto.noteOpen();
    expect(reasons).toEqual(["start"]);
    await vi.advanceTimersByTimeAsync(AUTO_RECENT_MS);
    await auto.notePoll();
    await auto.noteOpen();
    expect(reasons).toEqual(["start", "poll"]);
  });

  it("does nothing while sync is not ready", async () => {
    let ready = false;
    const { auto, reasons } = setup({ canSync: () => ready });
    await auto.start();
    auto.noteEdit();
    await vi.advanceTimersByTimeAsync(AUTO_IDLE_MS);
    expect(reasons).toEqual([]);
    ready = true;
    await auto.noteFocus();
    expect(reasons).toEqual(["focus"]);
  });

  it("runs one at a time and once more for requests made meanwhile", async () => {
    const { auto, reasons, finish } = setup({ slow: true });
    const first = auto.start();
    auto.noteEdit();
    const leave = auto.noteLeave();
    void auto.noteFocus();
    expect(reasons).toEqual(["start"]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(reasons).toEqual(["start", "focus"]);
    finish();
    await Promise.all([first, leave]);
    expect(reasons.length).toBe(2);
  });

  it("flushes pending edits before quitting", async () => {
    const { auto, reasons } = setup();
    await auto.flushForQuit();
    expect(reasons).toEqual([]);
    auto.noteEdit();
    await auto.flushForQuit();
    expect(reasons).toEqual(["leave"]);
  });

  it("keeps scheduling after a failed run", async () => {
    let fail = true;
    const reasons: AutoReason[] = [];
    const auto = createAutoSync({
      canSync: () => true,
      run: async (r) => {
        reasons.push(r);
        if (fail) throw new Error("unreachable");
      },
    });
    auto.noteEdit();
    await vi.advanceTimersByTimeAsync(AUTO_IDLE_MS);
    fail = false;
    auto.noteEdit();
    await vi.advanceTimersByTimeAsync(AUTO_IDLE_MS);
    expect(reasons).toEqual(["idle", "idle"]);
  });
});
