import { createStore } from "zustand/vanilla";

/** 실행될 수 있는 첨부를 열기 전 확인 대화상자의 상태. `path`가 있으면 대화상자가 열려 있다 */
export type OpenConfirmState = {
  path: string | null;
  ask: (path: string) => void;
  close: () => void;
};

export const openConfirmStore = createStore<OpenConfirmState>()((set) => ({
  path: null,
  ask: (path) => set({ path }),
  close: () => set({ path: null }),
}));
