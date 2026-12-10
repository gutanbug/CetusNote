import { toast } from "@/components/ui/toast";
import { msg } from "@/lib/i18n";
import { applyAppPrefs, type AppPrefsInput } from "@/lib/storage/window";
import { sessionStore } from "@/features/session";
import { DEFAULT_APP_PREFS, type AppPrefs } from "./store";

/** 설정 항목별 실패 분류. Rust 사유 코드를 이 셋 중 하나로 줄여 안내 문구와 되돌릴 값을 고른다 (SYS-15, QN-03) */
export type AppPrefsFailure =
  "shortcut_unavailable" | "accessibility_required" | "autostart_failed" | "unknown";

export type AppPrefsResult =
  | { ok: true }
  | { ok: false; code: AppPrefsFailure; failures: AppPrefsFailure[]; reverted: Partial<AppPrefs> };

/** 대표 코드를 고를 우선순위 (단축키 → 두 번 누르기 → 로그인 시작) */
const PRIORITY: AppPrefsFailure[] = [
  "shortcut_unavailable",
  "accessibility_required",
  "autostart_failed",
  "unknown",
];

function currentPrefs(): AppPrefs {
  const s = sessionStore.getState();
  return {
    menuBarResident: s.menuBarResident,
    launchAtLogin: s.launchAtLogin,
    quickShortcut: s.quickShortcut,
    doubleTap: s.doubleTap,
  };
}

function toInput(p: AppPrefs): AppPrefsInput {
  return {
    menuBarResident: p.menuBarResident,
    launchAtLogin: p.launchAtLogin,
    quickShortcut: p.quickShortcut,
    doubleTap: p.doubleTap,
  };
}

/** Rust 사유 코드 하나를 설정 항목 분류로 바꾼다 */
function categoryOf(code: unknown): AppPrefsFailure {
  if (
    code === "shortcut_unavailable" ||
    code === "shortcut_reserved" ||
    code === "invalid_shortcut"
  ) {
    return "shortcut_unavailable";
  }
  if (code === "accessibility_required" || code === "invalid_double_tap") {
    return "accessibility_required";
  }
  if (code === "autostart_failed") return "autostart_failed";
  return "unknown";
}

/** 실패한 설정 항목들(중복 없음, 우선순위 순). Rust가 `failures`를 주지 않으면 `code` 하나로 본다 */
function failuresOf(e: unknown): AppPrefsFailure[] {
  if (typeof e !== "object" || e === null) return ["unknown"];
  const raw = e as { code?: unknown; failures?: unknown };
  const codes = Array.isArray(raw.failures) ? raw.failures : [raw.code];
  const found = new Set(codes.map(categoryOf));
  return PRIORITY.filter((c) => found.has(c));
}

/** 적용 뒤 단축키가 실제로 등록돼 있는지. 알 수 없으면 등록된 것으로 본다 */
function shortcutRegistered(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return true;
  return (e as { shortcutRegistered?: unknown }).shortcutRegistered !== false;
}

/** 실패를 사용자에게 알린다. 설정 화면의 변경과 앱 시작 적용이 함께 쓴다 */
export function notifyAppPrefsFailure(result: AppPrefsResult): void {
  if (result.ok) return;
  const g = msg().settings.general;
  toast.error(
    result.code === "shortcut_unavailable"
      ? g.prefShortcutUnavailable
      : result.code === "accessibility_required"
        ? g.prefAccessibilityRequired
        : g.prefFailed,
  );
}

/** 앱을 열 때 저장된 설정을 Rust에 적용한다. 실패하면 한 번 알린다 (화면은 되돌린 값을 보여 준다) */
export async function applyStoredAppPrefs(): Promise<AppPrefsResult> {
  const result = await changeAppPrefs({});
  notifyAppPrefsFailure(result);
  return result;
}

/**
 * 설정 하나(또는 여럿)를 바꾸고 Rust에 적용한다.
 * Rust는 설정마다 따로 적용하므로, 실패한 항목만 되돌린다. 나머지 설정은 바꾼 값을 유지한다.
 * - 단축키: 바꾸다 실패하면 등록돼 있는 이전 값, 아무것도 등록 안 됐으면 비움(「없음」). 시작 때 다시 적용하다 실패하면 값은 그대로 둔다
 * - 두 번 누르기: 끔 (권한이 없거나 키를 읽지 못했을 때)
 * - 로그인 시작: 이전 값
 * 되돌릴 때 Rust를 다시 부르지 않는다. Rust는 실패한 항목을 이미 이전 상태로 두었다.
 */
export async function changeAppPrefs(patch: Partial<AppPrefs>): Promise<AppPrefsResult> {
  const prev = currentPrefs();
  const next: AppPrefs = { ...prev, ...patch };
  sessionStore.getState().setAppPrefs(next);
  try {
    await applyAppPrefs(toInput(next));
    return { ok: true };
  } catch (e) {
    const failures = failuresOf(e);
    const reverted: Partial<AppPrefs> = {};
    // 단축키를 직접 바꾼 경우에만 값을 실제 등록 상태로 맞춘다. 시작 때 다시 적용하다 실패하면
    // (다른 앱이 잠깐 잡고 있는 등) 사용자가 고른 값을 지우지 않고 남겨 다음 실행에 다시 시도한다
    if (failures.includes("shortcut_unavailable") && patch.quickShortcut !== undefined) {
      reverted.quickShortcut = shortcutRegistered(e) ? prev.quickShortcut : "";
    }
    if (failures.includes("accessibility_required")) {
      reverted.doubleTap = DEFAULT_APP_PREFS.doubleTap;
    }
    if (failures.includes("autostart_failed")) {
      reverted.launchAtLogin = prev.launchAtLogin;
    }
    sessionStore.getState().setAppPrefs({ ...next, ...reverted });
    const code = failures[0] ?? "unknown";
    return { ok: false, code, failures, reverted };
  }
}
