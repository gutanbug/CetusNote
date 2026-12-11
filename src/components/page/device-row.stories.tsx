import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { DeviceRow } from "./device-row";

/** 설정 › 동기화 기기 목록의 한 행 — 다른 기기 · 이 기기 · 오래 쓰지 않음 · 제거 중 · 확인 창 (SY-DeviceRow) */
const meta = {
  title: "L5 페이지/SY-DeviceRow",
  component: DeviceRow,
  args: {
    name: "MacBook Air",
    current: false,
    lastSeenLabel: "Last seen 2026-12-08 09:12",
    inactive: false,
    onRemove: fn(),
  },
  parameters: { debug: { isolate: true } },
  decorators: [
    (Story) => (
      <ul className="grid w-160 bg-app">
        <Story />
      </ul>
    ),
  ],
} satisfies Meta<typeof DeviceRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OtherDevice: Story = {};
export const ThisDevice: Story = {
  args: { name: "iMac", current: true, lastSeenLabel: "Last seen 2026-12-11 08:40" },
};
export const NeverSeen: Story = {
  args: { name: "Galaxy Tab", lastSeenLabel: "No check-in yet" },
};
export const Inactive: Story = {
  args: { name: "Old Laptop", inactive: true, lastSeenLabel: "Last seen 2026-05-01 18:03" },
};
export const Removing: Story = {
  args: { removing: true },
};
/** 제거 버튼을 키보드(Enter)로 눌러 확인 창을 열고, Esc로 닫으면 제거는 호출되지 않는다 */
export const DialogOpenKeyboard: Story = {
  args: { onRemove: fn() },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const remove = canvas.getByRole("button", { name: "목록에서 제거" });
    remove.focus();
    await userEvent.keyboard("{Enter}");
    const dialog = within(document.body);
    expect(dialog.getByRole("dialog")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(args.onRemove).not.toHaveBeenCalled();
    await waitFor(() => expect(dialog.queryByRole("dialog")).toBeNull());
    // 닫으면 포커스가 「목록에서 제거」 버튼으로 돌아온다
    await waitFor(() => expect(document.activeElement).toBe(remove));
  },
};
