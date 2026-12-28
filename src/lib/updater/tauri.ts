import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { msg } from "@/lib/i18n";
import type { UpdateInfo, Updater } from "./types";

/** check()가 찾은 업데이트. 내려받기는 이 핸들로 한다(Rust 쪽 리소스라 닫아야 한다) */
let pending: Update | null = null;

function toInfo(update: Update): UpdateInfo {
  return { version: update.version, notes: update.body ?? null, date: update.date ?? null };
}

/** Tauri 창용 구현 — tauri-plugin-updater · tauri-plugin-process */
export function createTauriUpdater(): Updater {
  return {
    currentVersion: () => getVersion(),
    async check() {
      const next = await check();
      const prev = pending;
      pending = next;
      if (prev) await prev.close().catch(() => undefined);
      return next ? toInfo(next) : null;
    },
    async downloadAndInstall(onProgress, beforeInstall) {
      const update = pending;
      if (!update) throw new Error(msg().features.updater.noUpdate);
      let total: number | null = null;
      let received = 0;
      await update.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          onProgress(total === null ? null : 0);
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          onProgress(total === null ? null : Math.min(100, Math.round((received / total) * 100)));
        } else {
          onProgress(100);
        }
      });
      await beforeInstall?.();
      await update.install();
    },
    // macOS: 옛 프로세스가 끝난 뒤에 번들을 다시 연다(Dock 아이콘이 하나 더 생기지 않게). relaunch.rs
    relaunch: () => invoke<void>("relaunch_after_update"),
  };
}
