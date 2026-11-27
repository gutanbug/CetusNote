import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { popoverSurface } from "@/components/ui/styles";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ReminderPicker } from "./reminder-picker";

const ITEMS = [
  { id: "r1", label: "회의 자료 보내기", when: "오늘 15:00" },
  { id: "r2", label: "물 마시기", when: "매일 9:00" },
  { id: "r3", label: "차 식기 전에", when: "12분 남음" },
];

const PRESETS = [
  { id: "min10", label: "10분 뒤", when: "오늘 10:10" },
  { id: "hour1", label: "1시간 뒤", when: "오늘 11:00" },
  { id: "tonight6", label: "오늘 저녁 6시", when: "오늘 18:00" },
  { id: "tomorrow9", label: "내일 오전 9시", when: "내일 9:00" },
  { id: "monday9", label: "다음 주 월요일 9시", when: "12월 1일 9:00" },
];

/** 페이지·빠른 메모의 알림 고르기 패널. 내용 칸과 시간 칸이 따로 있다. 앱에서는 머리 종 버튼의 팝오버 안에 들어간다 */
const meta = {
  title: "L5 페이지/PG-ReminderPicker",
  component: ReminderPicker,
  parameters: { debug: { isolate: true } },
  args: {
    items: ITEMS,
    presets: PRESETS,
    timerMinutes: [25, 50],
    defaultContent: "회의 자료",
    today: new Date(2026, 10, 27, 10, 0),
    parse: (text: string) => {
      if (text.includes("9시")) return { label: "", when: "내일 9:00" };
      if (text.includes("분 뒤")) return { label: "", when: "오늘 10:10" };
      return null;
    },
    onSubmitTime: fn(() => true),
    onPreset: fn(),
    onTimer: fn(),
    onManual: fn(),
    onRemove: fn(),
  },
  decorators: (Story) => (
    <TooltipProvider>
      <div className={cn(popoverSurface, "p-0")}>
        <Story />
      </div>
    </TooltipProvider>
  ),
} satisfies Meta<typeof ReminderPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: { items: [], defaultContent: "" },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    // 시각이 해석되기 전에는 추가 버튼이 꺼져 있다
    await expect(c.getByRole("button", { name: "이 시각으로 추가" })).toBeDisabled();
  },
};

/** 시간 칸을 치면 해석 결과가 바로 보인다 */
export const TimeTyped: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("textbox", { name: "시간" }));
    await userEvent.keyboard("내일 9시");
    await expect(c.getByText("내일 9:00")).toBeVisible();
    await expect(c.getByRole("button", { name: "이 시각으로 추가" })).toBeEnabled();
  },
};

export const TimeUnparsed: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("textbox", { name: "시간" }));
    await userEvent.keyboard("나중에");
    await expect(c.getByText("알아듣지 못했어요")).toBeVisible();
    await expect(c.getByRole("button", { name: "이 시각으로 추가" })).toBeDisabled();
  },
};

/** 키보드: 내용은 기본값을 고쳐 쓰고, 시간 칸에 적어 Enter로 만든다. 프리셋·타이머·날짜·삭제 */
export const Keyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("textbox", { name: "시간" }));
    await userEvent.keyboard("내일 9시");
    await userEvent.keyboard("{Enter}");
    await expect(args.onSubmitTime).toHaveBeenCalledWith("내일 9시", "회의 자료");
    await expect(c.getByRole("textbox", { name: "시간" })).toHaveValue("");

    await userEvent.click(c.getByRole("button", { name: "25분" }));
    await expect(args.onTimer).toHaveBeenCalledWith(25, "회의 자료");

    await userEvent.click(c.getByRole("button", { name: "1시간 뒤" }));
    await expect(args.onPreset).toHaveBeenCalledWith("hour1", "회의 자료");

    await userEvent.click(c.getByRole("button", { name: "매주" }));
    await userEvent.click(c.getByRole("button", { name: "날짜·시각으로 추가" }));
    await expect(args.onManual).toHaveBeenCalledWith(
      expect.objectContaining({ repeat: "week", content: "회의 자료" }),
    );

    await userEvent.click(c.getByRole("button", { name: "물 마시기 알림 삭제" }));
    await expect(args.onRemove).toHaveBeenCalledWith("r2");
  },
};
