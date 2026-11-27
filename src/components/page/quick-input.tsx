import { Bell, Check, Clock, Repeat, Timer, X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Kbd } from "@/components/ui/kbd";
import { IconButton } from "@/components/ui/icon-button";
import { toIsoDate } from "@/lib/dates/local-date";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * 빠른 입력 창(QN-03 · SYS-16)의 입력 카드. 순수 UI — 시간 해석·저장·알림·검색은 화면(screens/quick)이 props로 넘긴다.
 * 내용 줄과 시간 줄은 따로 있다. 내용은 그대로 저장되고, 시간 줄에서만 시각을 해석한다.
 */

/** 시간 줄에서 알아들은 시각. 「오후 3:01 · 1분 뒤」 「25분 타이머」 「매일 오전 9:00」 */
export type QuickTimeResolved = { kind: "alarm" | "timer" | "repeat"; text: string };
export type QuickSuccess = { title: string; detail: string };
export type QuickPreset = { id: string; label: string };
export type QuickResult = {
  id: string;
  title: string;
  path: string;
  /** 제목에서 검색어가 맞은 범위 [시작, 끝) */
  highlight: [number, number][];
};
export type QuickTimer = { id: string; label: string; left: string };
export type QuickUpcoming = { id: string; label: string; when: string; relative: string };
export type QuickAlertItem = { id: string; label: string; when: string; canOpen: boolean };
export type QuickAlertAction = "snooze10" | "snooze60" | "done" | "open";

export type QuickInputProps = {
  content: string;
  onContentChange: (value: string) => void;
  /** 시간 줄의 글자. 고른 칩이 있으면 그 이름이 들어 있다 */
  timeText: string;
  onTimeTextChange: (value: string) => void;
  /** 알아들은 시각. 없으면 null */
  timeResolved: QuickTimeResolved | null;
  /** 글자는 있는데 시각을 못 찾았다 */
  timeInvalid: boolean;
  onClearTime: () => void;
  presets: QuickPreset[];
  onPreset: (id: string) => void;
  /** 「날짜·시각…」에서 고른 날짜(YYYY-MM-DD)와 시각(HH:mm) */
  onPickDateTime: (date: string, time: string) => void;
  /** Enter: 시각이 있으면 알림, 없으면 메모(note). ⌘Enter: 새 페이지(page) */
  onSubmit: (mode: "note" | "page") => void;
  onEscape: () => void;
  results: QuickResult[];
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onOpenResult: (id: string) => void;
  onAttachResult: (id: string) => void;
  timers: QuickTimer[];
  onStopTimer: (id: string) => void;
  upcoming: QuickUpcoming[];
  /** 저장 성공: 카드 내용을 이 행으로 바꾼다 (잠시 뒤 창이 숨는다) */
  success: QuickSuccess | null;
  /** 저장 실패: 입력은 그대로 두고 위험 색 문구를 보인다. 글을 고치면 사라진다 */
  error: string | null;
  /** 안내 문구(「시간을 알아듣지 못했어요」 등). 바닥 줄에 보인다 */
  notice: string | null;
  /** 울린 알림 대응 상태. 있으면 입력 대신 이 목록을 보인다 */
  alert: QuickAlertItem[] | null;
  onAlertAction: (id: string, action: QuickAlertAction) => void;
  onAlertDismiss: () => void;
};

const chipClass =
  "flex h-8 items-center rounded-pill border border-subtle px-3 text-sm text-primary hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none force-hover:bg-hover";
const fieldClass =
  "rounded-md border border-line-strong bg-elevated px-2 py-1 text-sm text-primary focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none";

function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach(([s, e], i) => {
    if (s > cursor) parts.push(text.slice(cursor, s));
    parts.push(
      <mark key={i} className="bg-transparent font-medium text-accent">
        {text.slice(s, e)}
      </mark>,
    );
    cursor = e;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export function QuickInput(props: QuickInputProps) {
  const m = useMessages().screens.quickInput;
  const { results, activeIndex, success, error, notice, alert, timeResolved, timeInvalid } = props;
  const [chipsOpen, setChipsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickDate, setPickDate] = useState(() => toIsoDate(new Date()));
  const [pickTime, setPickTime] = useState("09:00");
  const contentRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const listId = `${uid}-results`;
  const showResults = results.length > 0;
  const activeId = showResults && activeIndex >= 0 ? `${uid}-r${activeIndex}` : undefined;
  const hasTime = timeResolved !== null;
  const idle = props.content.trim() === "" && props.timeText.trim() === "";
  const alerting = alert !== null && alert.length > 0;
  const alertKey = alerting ? alert.map((a) => a.id).join(",") : "";
  const TimeIcon =
    timeResolved?.kind === "timer" ? Timer : timeResolved?.kind === "repeat" ? Repeat : Clock;

  // 알림이 울리면 첫 행동 버튼에 포커스를 준다
  useEffect(() => {
    if (!alertKey) return;
    cardRef.current?.querySelector<HTMLButtonElement>("[data-alert-action]")?.focus();
  }, [alertKey]);

  const closeChips = () => {
    setChipsOpen(false);
    setPickerOpen(false);
  };

  // 칩 영역 밖으로 포커스가 나가면 칩을 닫는다
  const onRegionBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!regionRef.current?.contains(e.relatedTarget as Node | null)) closeChips();
  };

  const focusTime = () => {
    timeRef.current?.focus();
    closeChips();
  };

  const submitKey = (e: KeyboardEvent<HTMLElement>) =>
    props.onSubmit(e.metaKey || e.ctrlKey ? "page" : "note");

  const onContentKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      props.onEscape();
      return;
    }
    if (e.key === "ArrowDown" && showResults) {
      e.preventDefault();
      props.onActiveIndexChange(Math.min(activeIndex + 1, results.length - 1));
      return;
    }
    if (e.key === "ArrowUp" && showResults) {
      e.preventDefault();
      props.onActiveIndexChange(Math.max(activeIndex - 1, -1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const selected = showResults && activeIndex >= 0 ? results[activeIndex] : undefined;
      // ⌥Enter: 선택한 페이지에 시각을 붙인다 (시각 줄에 고른 시각이 있어야 한다)
      if (selected && e.altKey) props.onAttachResult(selected.id);
      else if (selected && !(e.metaKey || e.ctrlKey)) props.onOpenResult(selected.id);
      else submitKey(e);
    }
  };

  const onTimeKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      // 칩이 펼쳐져 있으면 칩만 접고, 아니면 창을 닫는다
      if (chipsOpen || pickerOpen) closeChips();
      else props.onEscape();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!chipsOpen) setChipsOpen(true);
      else regionRef.current?.querySelector<HTMLElement>("[data-chip]")?.focus();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      submitKey(e);
    }
  };

  // 칩 사이를 방향키로 옮긴다 (로빙 포커스). 날짜·시각 입력 칸에서는 방향키를 건드리지 않는다
  const onChipKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      focusTime();
      return;
    }
    const target = e.target as HTMLElement;
    if (!target.hasAttribute("data-chip")) return;
    const chips = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-chip]")];
    const i = chips.indexOf(target);
    const n = chips.length;
    const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
    const back = e.key === "ArrowLeft" || e.key === "ArrowUp";
    if (forward || back || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next =
        e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (forward ? 1 : -1) + n) % n;
      chips[next]?.focus();
    }
  };

  const onCardKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // 알림 상태에는 입력 칸이 없으니 Esc를 여기서 받는다
    if (alerting && e.key === "Escape") {
      e.preventDefault();
      props.onAlertDismiss();
    }
  };

  const pick = (id: string) => {
    props.onPreset(id);
    focusTime();
  };

  const applyPicker = () => {
    props.onPickDateTime(pickDate, pickTime);
    focusTime();
  };

  // 아래 줄: 상황에 맞는 단축키 안내 (UI-Kbd)
  const hints: { keys: string[]; label: string }[] = showResults
    ? [
        { keys: ["Enter"], label: m.keyOpen },
        { keys: ["⌥", "Enter"], label: m.keyAttach },
        { keys: ["Esc"], label: m.keyClose },
      ]
    : hasTime
      ? [
          { keys: ["Enter"], label: m.actionCreate },
          { keys: ["⌘", "Enter"], label: m.keyPage },
        ]
      : [
          { keys: ["Enter"], label: m.keySave },
          { keys: ["⌘", "Enter"], label: m.keyPage },
          { keys: ["Tab"], label: m.keyTime },
        ];

  return (
    <div
      ref={cardRef}
      onKeyDown={onCardKey}
      className="flex w-full flex-col overflow-hidden rounded-xl bg-elevated shadow-popover"
    >
      {alerting ? (
        <section aria-label={m.alertList} className="flex flex-col">
          <div className="flex h-12 items-center gap-2 px-4">
            <Bell aria-hidden className="size-4 text-secondary" strokeWidth={1.5} />
            <h2 className="text-sm font-medium text-primary">{m.alertLabel}</h2>
          </div>
          <ul className="flex flex-col border-t border-subtle p-1.5">
            {alert.map((a) => (
              <li
                key={a.id}
                className="flex min-h-11 flex-wrap items-center gap-2 rounded-md px-2.5 py-1.5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-primary">{a.label}</span>
                  <span className="block text-xs text-secondary">{a.when}</span>
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-alert-action
                    onClick={() => props.onAlertAction(a.id, "snooze10")}
                    className={chipClass}
                  >
                    {m.alertSnooze10}
                  </button>
                  <button
                    type="button"
                    data-alert-action
                    onClick={() => props.onAlertAction(a.id, "snooze60")}
                    className={chipClass}
                  >
                    {m.alertSnooze60}
                  </button>
                  <button
                    type="button"
                    data-alert-action
                    onClick={() => props.onAlertAction(a.id, "done")}
                    className={chipClass}
                  >
                    {m.alertDone}
                  </button>
                  {a.canOpen ? (
                    <button
                      type="button"
                      data-alert-action
                      onClick={() => props.onAlertAction(a.id, "open")}
                      className="flex h-8 items-center rounded-pill px-3 text-sm text-secondary hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none force-hover:bg-hover"
                    >
                      {m.alertOpen}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          <div className="border-t border-subtle px-4 py-2 text-xs text-tertiary">
            {m.alertHint}
          </div>
        </section>
      ) : (
        <>
          {/* 1행: 내용 — 그대로 저장된다 */}
          <div className="flex h-18 items-center gap-3 px-4 has-[input:focus-visible]:ring-1 has-[input:focus-visible]:ring-accent has-[input:focus-visible]:ring-inset">
            <span aria-hidden className="size-5 shrink-0 rounded-full bg-hover" />
            <input
              ref={contentRef}
              type="text"
              role="combobox"
              aria-label={m.contentLabel}
              aria-expanded={showResults}
              aria-controls={showResults ? listId : undefined}
              aria-activedescendant={activeId}
              aria-autocomplete="list"
              name="quick-input"
              autoComplete="off"
              placeholder={m.contentPlaceholder}
              value={props.content}
              onChange={(e) => props.onContentChange(e.target.value)}
              onKeyDown={onContentKey}
              className="min-w-0 flex-1 bg-transparent text-lg text-primary placeholder:text-tertiary focus-visible:outline-none"
            />
          </div>

          {showResults ? (
            // 알림 붙이기 버튼은 listbox 밖의 열로 둔다(listbox 자식은 option만 허용). 행 높이를 맞춘다
            <div className="flex border-t border-subtle p-1.5">
              <ul
                id={listId}
                role="listbox"
                aria-label={m.resultsLabel}
                className="flex min-w-0 flex-1 flex-col"
              >
                {results.map((r, i) => (
                  <li
                    key={r.id}
                    id={`${uid}-r${i}`}
                    role="option"
                    aria-selected={i === activeIndex}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => props.onOpenResult(r.id)}
                    onMouseEnter={() => props.onActiveIndexChange(i)}
                    className={cn(
                      "flex h-11 min-w-0 cursor-default items-center gap-2 rounded-md px-2.5",
                      i === activeIndex ? "bg-active" : "hover:bg-hover force-hover:bg-hover",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-sm text-primary">
                      <Highlighted text={r.title} ranges={r.highlight} />
                    </span>
                    <span className="max-w-2/5 min-w-0 truncate text-xs text-tertiary">
                      {r.path}
                    </span>
                  </li>
                ))}
              </ul>
              {hasTime ? (
                <div className="flex shrink-0 flex-col pl-1">
                  {results.map((r) => (
                    <IconButton
                      key={r.id}
                      label={m.attach}
                      tabIndex={-1}
                      onClick={() => props.onAttachResult(r.id)}
                      className="h-11 w-8 justify-center rounded-md text-secondary hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent force-hover:bg-hover"
                    >
                      <Bell className="size-3.5" strokeWidth={1.5} />
                    </IconButton>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 2행: 시간 — 따로 입력한다. 칩과 날짜·시각 선택은 이 줄 아래에 펼친다 */}
          <div
            ref={regionRef}
            onBlur={onRegionBlur}
            className="flex flex-col border-t border-subtle"
          >
            <div className="flex h-11 items-center gap-2 px-4 has-[input:focus-visible]:ring-1 has-[input:focus-visible]:ring-accent has-[input:focus-visible]:ring-inset">
              <Clock aria-hidden className="size-4 shrink-0 text-secondary" strokeWidth={1.5} />
              <input
                ref={timeRef}
                type="text"
                aria-label={m.timeLabel}
                aria-invalid={timeInvalid || undefined}
                name="quick-time"
                autoComplete="off"
                placeholder={m.timePlaceholder}
                value={props.timeText}
                onChange={(e) => props.onTimeTextChange(e.target.value)}
                onFocus={() => setChipsOpen(true)}
                onKeyDown={onTimeKey}
                className="min-w-0 flex-1 bg-transparent text-sm text-primary placeholder:text-tertiary focus-visible:outline-none"
              />
              {timeResolved ? (
                <span className="flex min-w-0 shrink-0 items-center gap-1.5 text-sm text-secondary">
                  <TimeIcon aria-hidden className="size-3.5" strokeWidth={1.5} />
                  <span className="truncate">{timeResolved.text}</span>
                </span>
              ) : timeInvalid ? (
                <span className="shrink-0 text-sm text-tertiary">{m.timeUnparsed}</span>
              ) : null}
              {props.timeText ? (
                <IconButton
                  label={m.clearTime}
                  onClick={() => {
                    props.onClearTime();
                    timeRef.current?.focus();
                  }}
                  className="size-6 shrink-0 rounded-pill text-tertiary hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent force-hover:bg-hover"
                >
                  <X className="size-3.5" strokeWidth={1.5} />
                </IconButton>
              ) : null}
            </div>

            {chipsOpen ? (
              <div
                role="group"
                aria-label={m.chipsLabel}
                onKeyDown={onChipKey}
                className="flex flex-col border-t border-subtle"
              >
                <div className="flex flex-wrap gap-1.5 px-4 py-3">
                  {props.presets.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      data-chip
                      onClick={() => pick(p.id)}
                      className={chipClass}
                    >
                      {p.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    data-chip
                    aria-expanded={pickerOpen}
                    onClick={() => setPickerOpen((v) => !v)}
                    className={chipClass}
                  >
                    {m.pickerToggle}
                  </button>
                </div>
                {pickerOpen ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-subtle px-4 py-3">
                    <label className="flex items-center gap-1.5 text-xs text-secondary">
                      {m.pickerDate}
                      <input
                        type="date"
                        value={pickDate}
                        onChange={(e) => setPickDate(e.target.value)}
                        className={fieldClass}
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-xs text-secondary">
                      {m.pickerTime}
                      <input
                        type="time"
                        value={pickTime}
                        onChange={(e) => setPickTime(e.target.value)}
                        className={fieldClass}
                      />
                    </label>
                    <button
                      type="button"
                      data-chip
                      onClick={applyPicker}
                      disabled={!pickDate}
                      className={cn(chipClass, "text-accent disabled:opacity-50")}
                    >
                      {m.pickerApply}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {success ? (
            <div
              role="status"
              className="flex h-11 items-center gap-2 border-t border-subtle px-4 text-sm"
            >
              <Check aria-hidden className="size-4 shrink-0 text-accent" strokeWidth={1.5} />
              <span className="text-primary">{success.title}</span>
              {success.detail ? <span className="text-secondary">{success.detail}</span> : null}
            </div>
          ) : null}

          {!success && idle ? (
            <div className="flex flex-col gap-3 border-t border-subtle p-3">
              {props.timers.length > 0 ? (
                <section aria-label={m.timersTitle} className="flex flex-col gap-0.5">
                  <h2 className="px-2 pb-1 text-xs text-tertiary">{m.timersTitle}</h2>
                  {props.timers.map((t) => (
                    <div key={t.id} className="flex h-9 items-center gap-2 rounded-md px-2 text-sm">
                      <Timer
                        aria-hidden
                        className="size-4 shrink-0 text-secondary"
                        strokeWidth={1.5}
                      />
                      <span className="min-w-0 flex-1 truncate text-primary">{t.label}</span>
                      <span className="font-mono text-secondary tabular-nums" aria-live="off">
                        {t.left}
                      </span>
                      <button
                        type="button"
                        onClick={() => props.onStopTimer(t.id)}
                        aria-label={`${m.stopTimer}: ${t.label}`}
                        className="rounded-md px-2 py-1 text-xs text-secondary hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none force-hover:bg-hover"
                      >
                        {m.stopTimer}
                      </button>
                    </div>
                  ))}
                </section>
              ) : null}
              <section aria-label={m.upcomingTitle} className="flex flex-col gap-0.5">
                <h2 className="px-2 pb-1 text-xs text-tertiary">{m.upcomingTitle}</h2>
                {props.upcoming.length === 0 ? (
                  <p className="h-9 px-2 text-sm leading-9 text-tertiary">{m.noUpcoming}</p>
                ) : (
                  props.upcoming.map((u) => (
                    <div key={u.id} className="flex h-9 items-center gap-2 rounded-md px-2 text-sm">
                      <Clock
                        aria-hidden
                        className="size-4 shrink-0 text-secondary"
                        strokeWidth={1.5}
                      />
                      <span className="min-w-0 flex-1 truncate text-primary">{u.label}</span>
                      <span className="shrink-0 text-secondary">{u.when}</span>
                      <span className="w-20 shrink-0 truncate text-right text-xs text-tertiary">
                        {u.relative}
                      </span>
                    </div>
                  ))
                )}
              </section>
            </div>
          ) : null}

          {!success && error ? (
            <div role="alert" className="border-t border-subtle px-4 py-2 text-xs text-danger">
              {error}
            </div>
          ) : !success && notice ? (
            <div className="border-t border-subtle px-4 py-2 text-xs text-tertiary">{notice}</div>
          ) : !success ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-subtle px-4 py-2 text-xs text-tertiary">
              {hints.map((h) => (
                <span key={h.label} className="flex items-center gap-1.5">
                  <Kbd keys={h.keys} />
                  <span>{h.label}</span>
                </span>
              ))}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
