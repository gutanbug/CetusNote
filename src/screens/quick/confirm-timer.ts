/**
 * 저장 확인 표시를 CONFIRM_MS 뒤에 숨기는 타이머. 창이 다시 보이거나 새 입력이 시작되면 cancel로 멈춰,
 * 이전 저장의 숨김 예약이 새로 연 창을 가리지 않게 한다
 */
export function createConfirmTimer(onDone: () => void, ms: number) {
  let id: number | null = null;
  return {
    start() {
      this.cancel();
      id = window.setTimeout(() => {
        id = null;
        onDone();
      }, ms);
    },
    cancel() {
      if (id !== null) window.clearTimeout(id);
      id = null;
    },
  };
}
