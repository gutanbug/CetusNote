import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { useState } from "react";
import { QuickInput, type QuickInputProps } from "./quick-input";

const PRESETS = [
  { id: "min10", label: "10분 뒤" },
  { id: "min30", label: "30분 뒤" },
  { id: "hour1", label: "1시간 뒤" },
  { id: "tonight6", label: "오늘 저녁 6시" },
  { id: "tomorrow9", label: "내일 오전 9시" },
  { id: "timer25", label: "타이머 25분" },
  { id: "timer50", label: "타이머 50분" },
  { id: "repeatDay", label: "매일 오전 9시" },
  { id: "repeatWeekday", label: "평일 오전 9시" },
  { id: "repeatWeek", label: "매주 오전 9시" },
];

const RESULTS = [
  {
    id: "p1",
    title: "주간 회의 안건",
    path: "업무 / 회의",
    highlight: [[0, 2]] as [number, number][],
  },
  {
    id: "p2",
    title: "회의록 2026-11-20",
    path: "업무 / 회의",
    highlight: [[0, 2]] as [number, number][],
  },
  { id: "p3", title: "배포 체크리스트", path: "개발", highlight: [] },
];

/** 내용 줄과 시간 줄을 따로 쓰는 빠른 입력 카드(QN-03 · SYS-16). 순수 UI — 앱에서는 빠른 입력 창(screens/quick)이 상태와 저장을 맡는다 */
const meta = {
  title: "L5 페이지/PG-QuickInput",
  component: QuickInput,
  args: {
    content: "",
    onContentChange: fn(),
    timeText: "",
    onTimeTextChange: fn(),
    timeResolved: null,
    timeInvalid: false,
    onClearTime: fn(),
    presets: PRESETS,
    onPreset: fn(),
    onPickDateTime: fn(),
    onSubmit: fn(),
    onEscape: fn(),
    results: [],
    activeIndex: -1,
    onActiveIndexChange: fn(),
    onOpenResult: fn(),
    onAttachResult: fn(),
    timers: [],
    onStopTimer: fn(),
    upcoming: [],
    success: null,
    error: null,
    notice: null,
    alert: null,
    onAlertAction: fn(),
    onAlertDismiss: fn(),
  },
  decorators: (Story) => (
    <div className="bg-app p-4">
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    </div>
  ),
  // 입력 값을 상태로 붙여, 타이핑이 실제로 보이게 한다
  render: (args) => <Controlled {...args} />,
} satisfies Meta<typeof QuickInput>;
export default meta;
type Story = StoryObj<typeof meta>;

function Controlled(args: QuickInputProps) {
  const [content, setContent] = useState(args.content);
  const [timeText, setTimeText] = useState(args.timeText);
  return (
    <QuickInput
      {...args}
      content={content}
      onContentChange={(v) => {
        setContent(v);
        args.onContentChange(v);
      }}
      timeText={timeText}
      onTimeTextChange={(v) => {
        setTimeText(v);
        args.onTimeTextChange(v);
      }}
      onClearTime={() => {
        setTimeText("");
        args.onClearTime();
      }}
    />
  );
}

export const Empty: Story = {};

export const TypingContent: Story = {
  args: { content: "회의", results: RESULTS, activeIndex: 0 },
};

export const TimeTyped: Story = {
  args: {
    timeText: "10분 뒤",
    timeResolved: { kind: "alarm", text: "오후 3:01 · 1분 뒤" },
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByText("오후 3:01 · 1분 뒤")).toBeVisible();
  },
};

export const TimerResolved: Story = {
  args: { timeText: "25분 타이머", timeResolved: { kind: "timer", text: "25분 타이머" } },
};

export const RepeatResolved: Story = {
  args: {
    timeText: "매일 9시",
    timeResolved: { kind: "repeat", text: "매일 오전 9:00" },
  },
};

export const TimeUnparsed: Story = {
  args: { timeText: "나중에 어느 때", timeInvalid: true },
};

export const PresetsOpen: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("textbox", { name: "시간" }));
    await userEvent.click(c.getByRole("button", { name: "10분 뒤" }));
    await expect(args.onPreset).toHaveBeenCalledWith("min10");
  },
};

export const DateTimePicker: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("textbox", { name: "시간" }));
    await userEvent.click(c.getByRole("button", { name: "날짜·시각…" }));
    await userEvent.click(c.getByRole("button", { name: "이 시각으로" }));
    await expect(args.onPickDateTime).toHaveBeenCalledWith(expect.any(String), "09:00");
  },
};

export const Success: Story = {
  args: {
    success: { title: "알림을 만들었어요", detail: "「회의」 · 오후 3:01 · 1분 뒤" },
  },
};

export const SaveFailed: Story = {
  args: {
    content: "배포 메모",
    error: "저장하지 못했어요. 입력은 그대로 두었으니 다시 시도해 주세요",
  },
};

export const Notice: Story = {
  args: {
    timeText: "나중에",
    timeInvalid: true,
    notice: "시간을 알아듣지 못했어요. 예: 10분 뒤, 내일 9시 (시간을 지우면 메모로 저장해요)",
  },
};

export const Alert: Story = {
  args: {
    alert: [
      { id: "a1", label: "회의 자료 보내기", when: "오후 3:00", canOpen: true },
      { id: "a2", label: "물 마시기", when: "오전 9:00 · 매일", canOpen: false },
    ],
  },
};

export const Timers: Story = {
  args: {
    timers: [{ id: "t1", label: "차 식기 전에", left: "12:04" }],
    upcoming: [{ id: "u1", label: "회의", when: "오후 3:00", relative: "2시간 뒤" }],
  },
};

/** 키보드: 내용 입력 → Tab으로 시간 칸 → 시각 입력 → Esc는 칩을 먼저 접고, 한 번 더 누르면 닫힌다 */
export const Keyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const content = c.getByRole("combobox", { name: "내용" });
    await userEvent.click(content);
    await userEvent.keyboard("회의 준비");
    await expect(args.onContentChange).toHaveBeenLastCalledWith("회의 준비");
    // 내용 입력은 시각을 뽑지 않는다
    await expect(args.onTimeTextChange).not.toHaveBeenCalled();

    await userEvent.tab();
    const time = c.getByRole("textbox", { name: "시간" });
    await expect(time).toHaveFocus();
    await expect(c.getByRole("group", { name: "시간 빠른 선택" })).toBeInTheDocument();

    await userEvent.keyboard("10분 뒤");
    await expect(time).toHaveValue("10분 뒤");

    await userEvent.keyboard("{Escape}");
    await expect(c.queryByRole("group", { name: "시간 빠른 선택" })).not.toBeInTheDocument();
    await expect(args.onEscape).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await expect(args.onSubmit).toHaveBeenCalledWith("note");
  },
};
