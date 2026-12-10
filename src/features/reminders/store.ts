import { ulid, type Storage } from "@/lib/storage";
import { createStore } from "zustand/vanilla";
import {
  complete as completeReminder,
  createReminder,
  dueAt,
  parseRemindersFile,
  snooze as snoozeReminder,
  toRemindersFile,
  updateReminder,
  type Reminder,
  type ReminderKind,
  type ReminderTarget,
  type RepeatRule,
  type SnoozeSpec,
} from "./model";

/**
 * 알림 목록 스토어 (SYS-16). 워크스페이스마다 하나를 만들고(`createRemindersStore`), 열 때 `load`를 부른다.
 * 바뀌면 잠깐 모았다가 `reminders.json`에 쓴다. 읽기에 실패한 파일은 덮어쓰지 않는다(`readError`).
 * 페이지·빠른 메모 대상의 알림은 `remindersFor`로 고른다.
 */

export type NewReminder = {
  kind: ReminderKind;
  target: ReminderTarget;
  label: string;
  /** 알람: 지역 「YYYY-MM-DDTHH:mm」 */
  at?: string;
  /** 타이머 길이(초) */
  durationSec?: number;
  repeat?: RepeatRule;
};

export type RemindersState = {
  list: Reminder[];
  loaded: boolean;
  /** 파일을 읽지 못했다(깨짐·모양 다름). 이때는 쓰지 않는다 */
  readError: boolean;
  /** 마지막 쓰기가 실패했다(SH-SaveStatus에 표시) */
  saveError: boolean;
  load(): Promise<void>;
  /** 새 알림을 더한다. 입력이 틀리면 null */
  add(input: NewReminder, now?: Date): Reminder | null;
  update(id: string, patch: { label?: string; at?: string; repeat?: RepeatRule | null }): void;
  remove(id: string): void;
  snooze(id: string, by: SnoozeSpec, now?: Date): void;
  /** 완료(반복 알람은 다음 울림으로 넘긴다) */
  complete(id: string, now?: Date): void;
  /** 대기 중인 쓰기를 바로 쓴다 */
  flush(): Promise<void>;
  /**
   * 워크스페이스를 바꾸기 직전에 부른다: 대기 중인 쓰기를 이전 워크스페이스에 쓰고,
   * 그 뒤의 저장·읽기 결과는 버린다(세대 번호로 구분). 목록은 비운다.
   */
  reset(): Promise<void>;
};

export type RemindersStoreOptions = {
  /** 저장을 모으는 시간(ms). 기본 400 */
  debounceMs?: number;
  /** 항목 id 만들기 (테스트에서 바꾼다) */
  newId?: () => string;
};

/** 대상(페이지·빠른 메모)에 붙은 알림 — 끝나지 않은 것, 울릴 시각 순서 */
export function remindersFor(list: readonly Reminder[], target: ReminderTarget): Reminder[] {
  const same = (t: ReminderTarget) =>
    t.type === target.type && (t.type === "none" || t.id === (target as { id: string }).id);
  return list
    .filter((r) => !r.done && same(r.target))
    .sort((a, b) => (dueAt(a)?.getTime() ?? 0) - (dueAt(b)?.getTime() ?? 0));
}

/**
 * 디스크에서 다시 읽은 목록 위에 아직 쓰지 않은 이 창의 변경을 얹는다.
 * 바뀐 항목은 이 창의 것으로, 지운 항목(null)은 빼고, 디스크에 없는 새 항목은 뒤에 붙인다.
 * 다른 창(빠른 입력)이 쓴 항목은 그대로 남는다
 */
export function mergeLocalChanges(
  disk: readonly Reminder[],
  local: ReadonlyMap<string, Reminder | null>,
): Reminder[] {
  const seen = new Set<string>();
  const out: Reminder[] = [];
  for (const r of disk) {
    seen.add(r.id);
    if (!local.has(r.id)) out.push(r);
    else {
      const mine = local.get(r.id);
      if (mine) out.push(mine);
    }
  }
  for (const [id, mine] of local) if (mine && !seen.has(id)) out.push(mine);
  return out;
}

export function createRemindersStore(
  storage: Pick<Storage, "readReminders" | "writeReminders">,
  options: RemindersStoreOptions = {},
) {
  const debounceMs = options.debounceMs ?? 400;
  const newId = options.newId ?? (() => ulid());
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  /** 아직 파일에 쓰지 않은 이 창의 변경 — 항목 id → 새 값(지웠으면 null). 다시 읽을 때 합친다 */
  const unsaved = new Map<string, Reminder | null>();
  /** 워크스페이스 세대. reset·load마다 올라간다. 세대가 다른 응답·저장 결과는 버린다 */
  let generation = 0;

  const store = createStore<RemindersState>()((set, get) => {
    /** 바뀐 목록을 쓴다. 읽기 오류가 있으면 쓰지 않는다 */
    const save = async (): Promise<void> => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!dirty || get().readError) return;
      dirty = false;
      const gen = generation;
      const sent = new Map(unsaved);
      try {
        await storage.writeReminders(toRemindersFile(get().list));
        // 쓰는 사이 다시 바뀐 항목은 남긴다
        for (const [id, v] of sent) if (unsaved.get(id) === v) unsaved.delete(id);
        if (gen === generation) set({ saveError: false });
      } catch {
        if (gen !== generation) return;
        dirty = true;
        set({ saveError: true });
      }
    };
    const touch = (list: Reminder[]) => {
      const before = new Map(get().list.map((r) => [r.id, r]));
      for (const r of list) {
        if (before.get(r.id) !== r) unsaved.set(r.id, r);
        before.delete(r.id);
      }
      for (const id of before.keys()) unsaved.set(id, null);
      dirty = true;
      set({ list });
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void save(), debounceMs);
    };

    return {
      list: [],
      loaded: false,
      readError: false,
      saveError: false,

      async load() {
        const gen = ++generation;
        try {
          const raw = await storage.readReminders();
          if (gen !== generation) return;
          const disk = parseRemindersFile(raw);
          // 다른 창이 써서 다시 읽는 경우: 아직 쓰지 않은(또는 쓰는 중인) 이 창의 변경을 버리지 않고 얹고,
          // 합친 목록을 다시 쓴다
          if (!unsaved.size) {
            set({ list: disk, loaded: true, readError: false });
            return;
          }
          set({ list: mergeLocalChanges(disk, unsaved), loaded: true, readError: false });
          dirty = true;
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(() => void save(), debounceMs);
        } catch {
          if (gen !== generation) return;
          set({ list: [], loaded: true, readError: true });
        }
      },

      async reset() {
        await save();
        generation++;
        dirty = false;
        unsaved.clear();
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        set({ list: [], loaded: false, readError: false, saveError: false });
      },

      add(input, now = new Date()) {
        const rem = createReminder({ ...input, id: newId() }, now);
        if (!rem) return null;
        touch([...get().list, rem]);
        return rem;
      },

      update(id, patch) {
        const list = get().list;
        const cur = list.find((r) => r.id === id);
        const next = cur && updateReminder(cur, patch);
        if (!cur || !next) return;
        touch(list.map((r) => (r.id === id ? next : r)));
      },

      remove(id) {
        touch(get().list.filter((r) => r.id !== id));
      },

      snooze(id, by, now = new Date()) {
        const list = get().list;
        if (!list.some((r) => r.id === id)) return;
        touch(list.map((r) => (r.id === id ? snoozeReminder(r, by, now) : r)));
      },

      complete(id, now = new Date()) {
        const list = get().list;
        if (!list.some((r) => r.id === id)) return;
        touch(list.map((r) => (r.id === id ? completeReminder(r, now) : r)));
      },

      flush: save,
    };
  });

  return store;
}

export type RemindersStore = ReturnType<typeof createRemindersStore>;
