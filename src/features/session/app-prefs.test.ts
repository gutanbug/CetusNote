import { beforeEach, describe, expect, it, vi } from "vitest";
import { msg } from "@/lib/i18n";
import { DEFAULT_APP_PREFS } from "./store";

const apply = vi.hoisted(() => vi.fn<(prefs: unknown) => Promise<void>>());
const toastError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/storage/window", () => ({ applyAppPrefs: apply }));
vi.mock("@/components/ui/toast", () => ({ toast: { error: toastError } }));
vi.mock("@/features/session", async () => {
  const { createSessionStore } = await import("./store");
  const { createMemoryStorage } = await import("@/lib/storage");
  return { sessionStore: createSessionStore(createMemoryStorage(), { delay: 10 }) };
});

const { changeAppPrefs, applyStoredAppPrefs } = await import("./app-prefs");
const { sessionStore } = await import("@/features/session");

beforeEach(() => {
  apply.mockReset();
  apply.mockResolvedValue(undefined);
  toastError.mockReset();
  sessionStore.getState().setAppPrefs({ ...DEFAULT_APP_PREFS });
});

describe("changeAppPrefs (SYS-15, QN-03)", () => {
  it("바꾼 값을 스토어에 넣고 전체 설정을 Rust에 넘긴다", async () => {
    const result = await changeAppPrefs({ doubleTap: "shift" });
    expect(result).toEqual({ ok: true });
    expect(sessionStore.getState().doubleTap).toBe("shift");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({
      menuBarResident: true,
      launchAtLogin: false,
      quickShortcut: "Alt+Shift+Space",
      doubleTap: "shift",
    });
  });

  it("단축키만 실패하면 이전 단축키로 되돌리고 나머지 변경은 유지한다 (Rust를 다시 부르지 않는다)", async () => {
    apply.mockRejectedValueOnce({
      code: "shortcut_unavailable",
      failures: ["shortcut_unavailable"],
      shortcutRegistered: true,
    });
    const result = await changeAppPrefs({ quickShortcut: "Control+Shift+K", doubleTap: "shift" });
    expect(result).toEqual({
      ok: false,
      code: "shortcut_unavailable",
      failures: ["shortcut_unavailable"],
      reverted: { quickShortcut: "Alt+Shift+Space" },
    });
    expect(sessionStore.getState()).toMatchObject({
      quickShortcut: "Alt+Shift+Space",
      doubleTap: "shift",
    });
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("단축키가 등록되지 않은 상태면 설정 값을 비워 실제 상태와 맞춘다", async () => {
    apply.mockRejectedValueOnce({
      code: "shortcut_unavailable",
      failures: ["shortcut_unavailable"],
      shortcutRegistered: false,
    });
    const result = await changeAppPrefs({ quickShortcut: "Control+Shift+K" });
    expect(result).toMatchObject({ ok: false, reverted: { quickShortcut: "" } });
    expect(sessionStore.getState().quickShortcut).toBe("");
  });

  it("여러 설정이 함께 실패하면 각각 되돌린다", async () => {
    apply.mockRejectedValueOnce({
      code: "shortcut_unavailable",
      failures: ["shortcut_unavailable", "accessibility_required"],
      shortcutRegistered: true,
    });
    const result = await changeAppPrefs({
      quickShortcut: "Control+Shift+K",
      doubleTap: "command",
      launchAtLogin: true,
    });
    expect(result).toEqual({
      ok: false,
      code: "shortcut_unavailable",
      failures: ["shortcut_unavailable", "accessibility_required"],
      reverted: { quickShortcut: "Alt+Shift+Space", doubleTap: "off" },
    });
    expect(sessionStore.getState()).toMatchObject({
      quickShortcut: "Alt+Shift+Space",
      doubleTap: "off",
      launchAtLogin: true,
    });
  });

  it("손쉬운 사용 권한이 없으면 두 번 누르기만 끄고 나머지 변경은 그대로 둔다", async () => {
    apply.mockRejectedValueOnce({ code: "accessibility_required" });
    const result = await changeAppPrefs({ doubleTap: "command", launchAtLogin: true });
    expect(result).toEqual({
      ok: false,
      code: "accessibility_required",
      failures: ["accessibility_required"],
      reverted: { doubleTap: "off" },
    });
    expect(sessionStore.getState()).toMatchObject({ doubleTap: "off", launchAtLogin: true });
  });

  it("로그인 시작이 실패하면 그 값만 이전 값으로 되돌린다", async () => {
    apply.mockRejectedValueOnce({
      code: "autostart_failed",
      failures: ["autostart_failed"],
      shortcutRegistered: true,
    });
    const result = await changeAppPrefs({ launchAtLogin: true, menuBarResident: false });
    expect(result).toEqual({
      ok: false,
      code: "autostart_failed",
      failures: ["autostart_failed"],
      reverted: { launchAtLogin: false },
    });
    expect(sessionStore.getState()).toMatchObject({ launchAtLogin: false, menuBarResident: false });
  });

  it("모르는 오류는 되돌리지 않고 unknown으로 알린다", async () => {
    apply.mockRejectedValueOnce(new Error("boom"));
    const result = await changeAppPrefs({ menuBarResident: false });
    expect(result).toEqual({ ok: false, code: "unknown", failures: ["unknown"], reverted: {} });
    expect(sessionStore.getState().menuBarResident).toBe(false);
  });
});

describe("applyStoredAppPrefs (시작 시 적용)", () => {
  it("성공하면 알리지 않는다", async () => {
    await applyStoredAppPrefs();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("시작 때 단축키가 실패하면 한 번 알리고, 고른 값은 지우지 않는다 (다음 실행에 다시 시도)", async () => {
    apply.mockRejectedValueOnce({
      code: "shortcut_unavailable",
      failures: ["shortcut_unavailable"],
      shortcutRegistered: false,
    });
    const before = sessionStore.getState().quickShortcut;
    const result = await applyStoredAppPrefs();
    expect(result).toMatchObject({ ok: false, code: "shortcut_unavailable" });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(msg().settings.general.prefShortcutUnavailable);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(sessionStore.getState().quickShortcut).toBe(before);
  });
});
