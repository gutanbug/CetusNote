import { createMemoryStorage } from "@/lib/storage";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceStore } from "./store";

const A = { name: "A", path: "/memory/A" };
const B = { name: "B", path: "/memory/B" };

/** 저장이 되는지 바꿀 수 있는 워크스페이스 상태 (beforeChange 흉내) */
function setup() {
  const storage = createMemoryStorage({ info: A, pickResult: B });
  const flag = { ok: true, calls: 0 };
  const store = createWorkspaceStore(storage, {
    beforeChange: async () => {
      flag.calls++;
      return flag.ok;
    },
  });
  return { storage, store, flag };
}

describe("저장하지 못한 변경이 있을 때 워크스페이스 바꾸기 (DATA-03)", () => {
  it("저장하지 못하면 폴더를 바꾸지 않고 대화상자 선택지를 준다", async () => {
    const { storage, store, flag } = setup();
    await store.getState().init();
    await store.getState().pick(); // B로 옮겨 둔다
    flag.ok = false;
    const spy = vi.spyOn(storage, "switchWorkspace");
    await store.getState().switchTo(A.path);
    expect(spy).not.toHaveBeenCalled();
    expect(store.getState().workspace?.path).toBe(B.path);
    expect(store.getState().unsaved).not.toBeNull();
    expect(store.getState().busy).toBeNull();
  });

  it("다시 시도: 저장이 되면 바꾸고 대화상자를 닫는다", async () => {
    const { store, flag } = setup();
    await store.getState().init();
    await store.getState().pick();
    flag.ok = false;
    await store.getState().switchTo(A.path);
    flag.ok = true;
    await store.getState().unsaved?.retry();
    expect(store.getState().workspace?.path).toBe(A.path);
    expect(store.getState().unsaved).toBeNull();
  });

  it("다시 시도가 또 실패하면 폴더는 그대로이고 대화상자가 남는다", async () => {
    const { store, flag } = setup();
    await store.getState().init();
    await store.getState().pick();
    flag.ok = false;
    await store.getState().switchTo(A.path);
    const before = flag.calls;
    await store.getState().unsaved?.retry();
    expect(flag.calls).toBe(before + 1);
    expect(store.getState().workspace?.path).toBe(B.path);
    expect(store.getState().unsaved).not.toBeNull();
  });

  it("저장하지 않고 진행: 저장 검사 없이 바꾸고 대화상자를 닫는다", async () => {
    const { store, flag } = setup();
    await store.getState().init();
    await store.getState().pick();
    flag.ok = false;
    await store.getState().switchTo(A.path);
    const before = flag.calls;
    await store.getState().unsaved?.discard();
    expect(flag.calls).toBe(before); // 저장 검사를 다시 하지 않는다
    expect(store.getState().workspace?.path).toBe(A.path);
    expect(store.getState().unsaved).toBeNull();
  });

  it("취소: 폴더는 그대로 두고 대화상자만 닫는다", async () => {
    const { storage, store, flag } = setup();
    await store.getState().init();
    await store.getState().pick();
    flag.ok = false;
    const spy = vi.spyOn(storage, "switchWorkspace");
    await store.getState().switchTo(A.path);
    store.getState().unsaved?.cancel();
    expect(store.getState().unsaved).toBeNull();
    expect(store.getState().workspace?.path).toBe(B.path);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("전환 준비 중 생긴 변경 (DATA-03)", () => {
  it("전환 준비(beforeSwitch) 뒤에 한 번 더 저장을 확인하고, 못 쓰면 폴더를 바꾸지 않는다", async () => {
    const storage = createMemoryStorage({ info: A, pickResult: B });
    const order: string[] = [];
    const flag = { ok: true };
    let armed = false;
    const store = createWorkspaceStore(storage, {
      beforeChange: async () => {
        order.push("flush");
        return flag.ok;
      },
      beforeSwitch: async () => {
        order.push("prep");
        // 준비하는 사이 편집이 들어와 저장하지 못한 상태가 된다
        if (armed) flag.ok = false;
      },
    });
    await store.getState().init();
    await store.getState().pick();
    order.length = 0;
    armed = true;
    const spy = vi.spyOn(storage, "switchWorkspace");
    await store.getState().switchTo(A.path);
    expect(order).toEqual(["flush", "prep", "flush"]);
    expect(spy).not.toHaveBeenCalled();
    expect(store.getState().workspace?.path).toBe(B.path);
    expect(store.getState().unsaved).not.toBeNull();
  });

  it("준비 중 편집이 저장되면 전환을 끝까지 진행한다", async () => {
    const storage = createMemoryStorage({ info: A, pickResult: B });
    const store = createWorkspaceStore(storage, {
      beforeChange: async () => true,
      beforeSwitch: async () => {},
    });
    await store.getState().init();
    await store.getState().pick();
    await store.getState().switchTo(A.path);
    expect(store.getState().workspace?.path).toBe(A.path);
    expect(store.getState().unsaved).toBeNull();
  });
});
