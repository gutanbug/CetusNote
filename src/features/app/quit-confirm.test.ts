import { describe, expect, it, vi } from "vitest";
import { createQuitConfirm } from "./quit-confirm";

const make = (over: Partial<Parameters<typeof createQuitConfirm>[0]> = {}) => {
  const deps = {
    isWindowVisible: vi.fn(async () => true),
    showWindow: vi.fn(async () => {}),
    cancelQuit: vi.fn(async () => {}),
    run: vi.fn(async () => true),
    ...over,
  };
  return { deps, q: createQuitConfirm(deps) };
};

describe("종료 확인 (SYS-17)", () => {
  it("종료 요청은 바로 끝내지 않고 확인 창을 띄운다", async () => {
    const { deps, q } = make();
    await q.request();
    expect(q.store.getState().phase).toBe("asking");
    expect(deps.run).not.toHaveBeenCalled();
    // Rust의 저장 대기 표시를 지워 두 번째 요청이 강제 종료가 되지 않게 한다
    expect(deps.cancelQuit).toHaveBeenCalledTimes(1);
    expect(deps.showWindow).toHaveBeenCalled();
  });

  it("확인 창이 떠 있을 때 다시 온 요청은 끝내지 않는다", async () => {
    const { deps, q } = make();
    await q.request();
    await q.request();
    expect(q.store.getState().phase).toBe("asking");
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.cancelQuit).toHaveBeenCalledTimes(2);
  });

  it("「종료」를 누르면 저장하고 종료하고, 취소하면 그대로 남는다", async () => {
    const { deps, q } = make();
    await q.request();
    q.cancel();
    expect(q.store.getState().phase).toBe("idle");
    expect(deps.run).not.toHaveBeenCalled();
    await q.request();
    await q.confirm();
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it("저장하는 중에 온 요청은 건드리지 않는다(Rust가 강제 종료를 센다)", async () => {
    let done!: (v: boolean) => void;
    const { deps, q } = make({ run: vi.fn(() => new Promise<boolean>((r) => (done = r))) });
    await q.request();
    const quitting = q.confirm();
    expect(q.store.getState().phase).toBe("saving");
    await q.request();
    expect(deps.cancelQuit).toHaveBeenCalledTimes(1);
    done(false);
    await quitting;
    // 저장에 실패해 남았으면 다시 물을 수 있다
    expect(q.store.getState().phase).toBe("idle");
  });

  it("겹쳐 온 요청은 한 번만 처리한다", async () => {
    const { deps, q } = make({ isWindowVisible: vi.fn(async () => false) });
    await Promise.all([q.request(), q.request()]);
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it("창이 숨어 있으면 묻지 않고 저장한 뒤 종료한다", async () => {
    const { deps, q } = make({ isWindowVisible: vi.fn(async () => false) });
    await q.request();
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.cancelQuit).not.toHaveBeenCalled();
  });
});
