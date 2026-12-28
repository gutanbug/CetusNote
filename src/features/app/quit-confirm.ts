import { createStore } from "zustand";

/**
 * 종료 확인 (SYS-17). 종료 요청(⌘Q · Ctrl+Q · Dock · 메뉴)이 오면 바로 끝내지 않고 확인 창을 띄운다.
 *
 * - idle: 요청이 오면 창이 보일 때 확인 창을 띄운다(asking). 창이 숨어 있으면(트레이에만 남은 상태) 물을 화면이 없으므로
 *   바로 저장하고 종료한다 — 트레이 메뉴의 「종료」는 이미 골라서 누른 동작이다.
 * - asking: 확인 창이 떠 있다. 다시 온 종료 요청은 무시한다(실수로 두 번 눌러도 끝나지 않는다).
 * - saving: 「종료」를 눌러 저장하는 중. 이때 다시 온 요청은 Rust가 센다 — 저장이 끝나지 않으면 5초 안의 두 번째 요청이 강제 종료한다(quit.rs).
 *
 * Rust는 첫 요청을 「저장 대기」로 적어 두므로, 확인 창을 띄울 때는 그 표시를 지운다(cancelQuit).
 */
export type QuitPhase = "idle" | "asking" | "saving";

export type QuitConfirmDeps = {
  /** 메인 창이 보이나. 알 수 없으면 true(묻는 쪽이 안전하다) */
  isWindowVisible: () => Promise<boolean>;
  /** 창을 앞으로 가져온다(최소화돼 있으면 확인 창이 보이지 않는다) */
  showWindow: () => Promise<void>;
  /** Rust의 「저장 대기」 표시를 지운다 */
  cancelQuit: () => Promise<void>;
  /** 저장하고 종료한다(runQuitFlow). 종료를 확인했으면 true */
  run: () => Promise<boolean>;
};

export function createQuitConfirm(deps: QuitConfirmDeps) {
  const store = createStore<{ phase: QuitPhase }>(() => ({ phase: "idle" }));
  const set = (phase: QuitPhase) => store.setState({ phase });
  let checking = false;
  const quit = async () => {
    set("saving");
    // 종료되면 이 줄 뒤는 실행되지 않는다. 저장에 실패해 남았으면 다시 물을 수 있게 되돌린다
    await deps.run().catch(() => false);
    set("idle");
  };
  return {
    store,
    /** 종료 요청이 왔다 */
    async request() {
      const { phase } = store.getState();
      // 창이 보이는지 묻는 사이 겹쳐 온 요청은 버린다(저장 · 종료가 두 번 돌지 않게)
      if (phase === "saving" || checking) return;
      if (phase === "asking") {
        await deps.cancelQuit().catch(() => {});
        return;
      }
      checking = true;
      const visible = await deps.isWindowVisible().catch(() => true);
      checking = false;
      if (!visible) {
        await quit();
        return;
      }
      set("asking");
      await deps.cancelQuit().catch(() => {});
      await deps.showWindow().catch(() => {});
    },
    /** 확인 창에서 「종료」 */
    confirm: quit,
    /** 확인 창에서 「취소」 · Esc */
    cancel() {
      if (store.getState().phase === "asking") set("idle");
    },
  };
}

export type QuitConfirm = ReturnType<typeof createQuitConfirm>;
