import { describe, expect, it } from "vitest";
import { EDIT_HINT_IDLE_MS, EDIT_HINT_REFRESH_MS, createEditingHint } from "./editing-hint";

/** 가짜 시계·타이머. advance로 시간을 흘리면 기한이 된 타이머를 부른다 */
function harness() {
  const sent: Array<string | null> = [];
  let now = 0;
  let timer: { fn: () => void; due: number } | null = null;
  const hint = createEditingHint({
    send: (id) => {
      sent.push(id);
      return Promise.resolve();
    },
    now: () => now,
    setTimer: (fn, ms) => {
      timer = { fn, due: now + ms };
      return timer;
    },
    clearTimer: (h) => {
      if (timer === h) timer = null;
    },
  });
  const advance = (ms: number) => {
    const end = now + ms;
    while (timer && timer.due <= end) {
      now = timer.due;
      const fire = timer.fn;
      timer = null;
      fire();
    }
    now = end;
  };
  return { hint, sent, advance, hasTimer: () => timer !== null };
}

/** 보낸 값을 순서대로 기다린 뒤 확인하도록 마이크로태스크를 비운다 */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("createEditingHint (SYNC-05 §6.3)", () => {
  it("첫 편집에 바로 페이지 id를 적는다", async () => {
    const h = harness();
    h.hint.noteEdit("P1");
    await flush();
    expect(h.sent).toEqual(["P1"]);
  });

  it("60초 안의 편집은 다시 적지 않고, 60초가 지난 편집에서 다시 적는다", async () => {
    const h = harness();
    h.hint.noteEdit("P1");
    h.advance(1_000);
    h.hint.noteEdit("P1");
    h.advance(EDIT_HINT_REFRESH_MS - 2_000);
    h.hint.noteEdit("P1");
    await flush();
    expect(h.sent).toEqual(["P1"]);
    h.advance(2_000);
    h.hint.noteEdit("P1");
    await flush();
    expect(h.sent).toEqual(["P1", "P1"]);
  });

  it("2분 동안 입력이 없으면 지운다. 입력이 있으면 기한을 다시 센다", async () => {
    const h = harness();
    h.hint.noteEdit("P1");
    h.advance(EDIT_HINT_IDLE_MS - 1_000);
    // 60초가 지나 다시 적고, 기한(2분)도 이 입력부터 다시 센다
    h.hint.noteEdit("P1");
    h.advance(EDIT_HINT_IDLE_MS - 1_000);
    await flush();
    expect(h.sent).toEqual(["P1", "P1"]);
    h.advance(1_000);
    await flush();
    expect(h.sent).toEqual(["P1", "P1", null]);
    expect(h.hasTimer()).toBe(false);
  });

  it("다른 페이지를 편집하면 이전 페이지 힌트를 지우고 새 페이지를 적는다", async () => {
    const h = harness();
    h.hint.noteEdit("P1");
    h.advance(10_000);
    h.hint.noteEdit("P2");
    await flush();
    expect(h.sent).toEqual(["P1", null, "P2"]);
  });

  it("clear는 적어 둔 힌트가 있을 때만 한 번 지우고, 두 번째는 아무것도 보내지 않는다", async () => {
    const h = harness();
    await h.hint.clear();
    expect(h.sent).toEqual([]);
    h.hint.noteEdit("P1");
    await h.hint.clear();
    await h.hint.clear();
    expect(h.sent).toEqual(["P1", null]);
    expect(h.hasTimer()).toBe(false);
  });

  it("지운 뒤 같은 페이지를 편집하면 시간과 관계없이 바로 다시 적는다", async () => {
    const h = harness();
    h.hint.noteEdit("P1");
    await h.hint.clear();
    h.hint.noteEdit("P1");
    await flush();
    expect(h.sent).toEqual(["P1", null, "P1"]);
  });

  it("전송이 실패해도 던지지 않고 다음 전송을 막지 않는다", async () => {
    let calls = 0;
    const hint = createEditingHint({
      send: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error("unreachable")) : Promise.resolve();
      },
      now: () => 0,
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    hint.noteEdit("P1");
    await expect(hint.clear()).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });
});
