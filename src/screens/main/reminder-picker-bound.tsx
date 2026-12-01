import {
  ReminderPicker,
  type RepeatChoice,
  type ReminderPickerOption,
} from "@/components/page/reminder-picker";
import { formatReminderWhen, remindersStore, useReminders } from "@/features/reminders";
import { reminderPresets } from "@/features/reminders/presets";
import { remindersFor } from "@/features/reminders/store";
import type { Reminder, ReminderTarget } from "@/features/reminders/model";
import { parseReminderText } from "@/lib/reminder-parse";
import { useMessages } from "@/lib/i18n";

/**
 * 알림 고르기 패널을 저장 스토어에 묶은 것 (SYS-16). 페이지 상단 종 · 페이지 메뉴 「알림…」 ·
 * 빠른 메모 종이 같은 패널을 쓴다. 대상(`target`)에 걸린 알림만 보여 준다.
 * 내용 칸은 알림 이름이 되고, 시간 칸은 여기서 해석해 저장한다.
 */
export function BoundReminderPicker({
  target,
  title,
  className,
}: {
  target: ReminderTarget;
  /** 내용 칸의 기본값(페이지 제목·메모 첫 줄). 알림 이름으로 쓴다 */
  title?: string;
  className?: string;
}) {
  const m = useMessages();
  const copy = m.screens.reminders;
  const list = useReminders((s) => s.list);
  const active = remindersFor(list, target);
  const fallback = m.features.reminders.untitled;
  const nameOf = (content: string) => content.trim() || fallback;

  const presets: ReminderPickerOption[] = [];
  const now = new Date();
  for (const spec of reminderPresets(now)) {
    presets.push({
      id: spec.id,
      label: copy.presets[spec.id],
      when: formatReminderWhen(
        {
          id: spec.id,
          kind: "alarm",
          target,
          label: nameOf(title ?? ""),
          at: spec.at,
          createdAt: now.toISOString(),
        },
        now,
      ),
    });
  }

  /** 알림을 더한다. 시각을 읽을 수 없으면 아무것도 만들지 않고 false */
  const addAlarm = (at: string, label: string, repeat?: RepeatChoice): boolean =>
    remindersStore
      .getState()
      .add(
        { kind: "alarm", target, label, at, ...(repeat && repeat !== "none" ? { repeat } : {}) },
        new Date(),
      ) !== null;

  return (
    <ReminderPicker
      className={className}
      defaultContent={title?.trim() ?? ""}
      items={active.map((r: Reminder) => ({
        id: r.id,
        label: r.label || fallback,
        when: formatReminderWhen(r, new Date()),
      }))}
      presets={presets}
      parse={(text) => {
        const parsed = parseReminderText(text, new Date());
        if (!parsed.when) return null;
        const when =
          parsed.when.kind === "timer"
            ? m.features.reminders.remainingMinutes(Math.round(parsed.when.durationSec / 60))
            : formatReminderWhen(
                {
                  id: "preview",
                  kind: "alarm",
                  target,
                  label: "",
                  at: parsed.when.at,
                  repeat: parsed.when.repeat,
                  createdAt: new Date().toISOString(),
                },
                new Date(),
              );
        return { label: "", when };
      }}
      onSubmitTime={(time, content) => {
        // 시간 칸의 글자를 해석한다. 내용 칸은 알림 이름이 된다
        const when = parseReminderText(time, new Date()).when;
        if (!when) return false;
        const label = nameOf(content);
        // 만들어졌을 때만 시간 칸을 비운다
        if (when.kind === "timer")
          return (
            remindersStore.getState().add({
              kind: "timer",
              target,
              label,
              durationSec: when.durationSec,
            }) !== null
          );
        return addAlarm(when.at, label, when.repeat);
      }}
      onPreset={(id, content) => {
        const spec = reminderPresets(new Date()).find((p) => p.id === id);
        if (spec) addAlarm(spec.at, nameOf(content));
      }}
      onTimer={(minutes, content) =>
        remindersStore.getState().add({
          kind: "timer",
          target,
          label: nameOf(content),
          durationSec: minutes * 60,
        })
      }
      onManual={({ date, time, repeat, content }) => {
        if (time) addAlarm(`${date}T${time}`, nameOf(content), repeat);
      }}
      onRemove={(id) => remindersStore.getState().remove(id)}
    />
  );
}
