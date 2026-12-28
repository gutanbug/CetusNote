/** 새 버전 정보 (SYS-07). 릴리스 latest.json에서 온다 */
export type UpdateInfo = {
  version: string;
  notes: string | null;
  date: string | null;
};

/**
 * 앱 업데이트 경계. 화면·기능은 이 인터페이스만 쓴다(@tauri-apps/* 직접 import 금지).
 * Tauri 창에서는 tauri.ts, 브라우저 미리보기와 테스트에서는 fake.ts가 맡는다.
 */
export type Updater = {
  /** 설치된 앱 버전 */
  currentVersion(): Promise<string>;
  /** 새 버전이 있으면 정보를, 없으면 null. 내려받지는 않는다 */
  check(): Promise<UpdateInfo | null>;
  /**
   * 마지막 check()가 찾은 업데이트를 내려받아 설치한다. 진행률은 0–100, 모르면 null.
   * beforeInstall은 내려받기가 끝나고 설치하기 직전에 부른다 — Windows는 설치를 시작하면서 앱이 바로 끝나므로
   * 내려받는 동안 쓴 내용을 여기서 저장한다. 던지면 설치하지 않는다
   */
  downloadAndInstall(
    onProgress: (percent: number | null) => void,
    beforeInstall?: () => Promise<void>,
  ): Promise<void>;
  /** 설치가 끝난 뒤 앱을 다시 연다 */
  relaunch(): Promise<void>;
};
